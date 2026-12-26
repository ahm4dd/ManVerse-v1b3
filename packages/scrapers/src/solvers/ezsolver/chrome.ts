// From EzSolver (MIT, (c) 2026 ismoiloff), TypeScript port.
/** Chrome discovery, launch and the few page operations the solver needs. */

import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { CdpConnection } from "./cdp.ts";

const CHROME_ARGS = [
  // Defaults that nodriver adds in the Python version
  "--no-first-run",
  "--no-service-autorun",
  "--no-default-browser-check",
  "--homepage=about:blank",
  "--no-pings",
  "--password-store=basic",
  "--disable-infobars",
  "--disable-session-crashed-bubble",
  "--disable-search-engine-choice-screen",
  // Performance and resource-saving flags
  "--disable-dev-shm-usage",
  "--disable-background-networking",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-breakpad",
  "--disable-component-update",
  "--disable-domain-reliability",
  "--disable-sync",
  "--disable-translate",
  "--mute-audio",
  "--disk-cache-size=33554432", // Cap disk cache to 32MB
  "--js-flags=--max-old-space-size=256", // Cap V8 heap to 256MB
];

export interface Display {
  name: string;
  stop(): void;
}

/** On Linux without a display, start a lightweight virtual one. */
export async function startXvfbIfNeeded(name = ":99"): Promise<Display | null> {
  if (process.platform !== "linux" || process.env.DISPLAY) return null;
  const child = spawn("Xvfb", [name, "-screen", "0", "1024x768x16"], { stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) => reject(new Error(`Could not start Xvfb: ${error.message}`)));
  });
  await sleep(500);
  process.env.DISPLAY = name; // inherited by Chrome
  return { name, stop: () => void child.kill() };
}

export class Page {
  private readonly cdp: CdpConnection;
  private readonly sessionId: string;

  constructor(cdp: CdpConnection, sessionId: string) {
    this.cdp = cdp;
    this.sessionId = sessionId;
  }

  private send<T>(method: string, params: object): Promise<T> {
    return this.cdp.send<T>(method, params, this.sessionId);
  }

  /** Navigate and return the frame id. HTTP error statuses do not throw; see `status`. */
  async goto(url: string, referrer?: string): Promise<string> {
    // Mark the old document so we can tell when the new one has replaced it.
    await this.evaluate("window.__ezStale = true");
    const nav = await this.send<{ frameId: string; loaderId?: string; errorText?: string }>(
      "Page.navigate",
      referrer ? { url, referrer, referrerPolicy: "unsafeUrl" } : { url },
    );
    if (nav.errorText && nav.errorText !== "net::ERR_HTTP_RESPONSE_CODE_FAILURE") {
      throw new Error(`Could not load ${url}: ${nav.errorText}`);
    }
    if (!nav.loaderId) return nav.frameId; // same-document navigation

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        const ready = await this.evaluate<boolean>(
          "!window.__ezStale && document.readyState !== 'loading' && !!document.body",
        );
        if (ready) break;
      } catch {
        // The execution context is replaced mid-navigation; poll again.
      }
      await sleep(100);
    }
    return nav.frameId;
  }

  async setCookies(url: string, cookies: { name: string; value: string }[]): Promise<void> {
    for (const { name, value } of cookies) {
      await this.send("Network.setCookie", { url, name, value });
    }
  }

  /** Bytes of the document now shown in the frame, such as an image opened directly. */
  async resourceContent(frameId: string, url: string): Promise<Buffer> {
    await this.send("Page.enable", {});
    try {
      const reply = await this.send<{ content: string; base64Encoded: boolean }>(
        "Page.getResourceContent",
        { frameId, url },
      );
      return Buffer.from(reply.content, reply.base64Encoded ? "base64" : "utf8");
    } catch {
      // Chrome does not keep "Cache-Control: no-store" responses, so read it once more.
      return this.download(frameId, url);
    }
  }

  private async download(frameId: string, url: string): Promise<Buffer> {
    const { resource } = await this.send<{
      resource: { success: boolean; stream?: string; httpStatusCode?: number };
    }>("Network.loadNetworkResource", {
      frameId,
      url,
      options: { disableCache: false, includeCredentials: true },
    });
    if (!resource.success || !resource.stream) {
      throw new Error(`Could not read ${url} (status ${resource.httpStatusCode})`);
    }
    const chunks: Buffer[] = [];
    try {
      for (;;) {
        const part = await this.send<{ data: string; base64Encoded?: boolean; eof: boolean }>("IO.read", {
          handle: resource.stream,
          size: 1 << 20,
        });
        chunks.push(Buffer.from(part.data, part.base64Encoded ? "base64" : "utf8"));
        if (part.eof) return Buffer.concat(chunks);
      }
    } finally {
      await this.send("IO.close", { handle: resource.stream });
    }
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const reply = await this.send<{
      result: { value?: T };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    }>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (reply.exceptionDetails) {
      const details = reply.exceptionDetails;
      throw new Error(details.exception?.description ?? details.text);
    }
    return reply.result.value as T;
  }

  async mouseMove(x: number, y: number, steps = 10): Promise<void> {
    for (let i = 0; i <= steps; i++) {
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: (x * i) / steps,
        y: (y * i) / steps,
      });
    }
  }

  async mouseClick(x: number, y: number): Promise<void> {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
    }
  }
}

export class Browser {
  private readonly child: ChildProcess;
  private readonly cdp: CdpConnection;
  readonly page: Page;

  private constructor(child: ChildProcess, cdp: CdpConnection, page: Page) {
    this.child = child;
    this.cdp = cdp;
    this.page = page;
  }

  static async launch(executablePath: string, userDataDir: string): Promise<Browser> {
    const args = [...CHROME_ARGS, `--user-data-dir=${userDataDir}`, "--remote-debugging-port=0"];
    if (process.platform === "linux" && process.geteuid?.() === 0) args.push("--no-sandbox");
    args.push("about:blank");

    const child = spawn(executablePath, args, { stdio: ["ignore", "ignore", "pipe"] });
    try {
      const cdp = await CdpConnection.connect(await devtoolsUrl(child));
      const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string }[] }>(
        "Target.getTargets",
      );
      const targetId =
        targetInfos.find((target) => target.type === "page")?.targetId ??
        (await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })).targetId;
      const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      return new Browser(child, cdp, new Page(cdp, sessionId));
    } catch (error) {
      child.kill("SIGKILL");
      throw error;
    }
  }

  /** Close Chrome and wait for it to exit so the profile lock is released. */
  async stop(): Promise<void> {
    const exited = new Promise<void>((resolve) => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) resolve();
      else this.child.once("exit", () => resolve());
    });
    const killer = setTimeout(() => this.child.kill("SIGKILL"), 3000);
    try {
      await this.cdp.send("Browser.close", {}, undefined, 2000);
    } catch {
      // Chrome is already gone or hung; kill it instead.
      this.child.kill("SIGKILL");
    }
    await exited;
    clearTimeout(killer);
    this.cdp.close();
  }
}

function devtoolsUrl(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => fail("Chrome did not open its debugging port in 30s"), 30_000);
    const fail = (message: string) => {
      clearTimeout(timer);
      reject(new Error(message));
    };
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/DevTools listening on (ws:\/\/\S+)\s/);
      if (!match) return;
      clearTimeout(timer);
      child.stderr!.off("data", onData);
      child.stderr!.resume(); // keep draining so Chrome never blocks on a full pipe
      resolve(match[1]!);
    };
    child.stderr!.on("data", onData);
    child.once("error", (error) => fail(`Could not start Chrome: ${error.message}`));
    child.once("exit", (code) =>
      fail(
        `Chrome exited (code ${code}) before it was ready. ` +
          "Is another Chrome already using the same profile directory?",
      ),
    );
  });
}

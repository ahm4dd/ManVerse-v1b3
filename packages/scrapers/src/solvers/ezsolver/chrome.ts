// From EzSolver (MIT, (c) 2026 ismoiloff), TypeScript port.
/** Chrome discovery, launch and the few page operations the solver needs. */

import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { terminateChildProcess, waitForDevToolsWsUrl } from "../../browser/pool.ts";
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
  "--disable-backgrounding-occluded-windows",
  "--mute-audio",
  "--disable-blink-features=AutomationControlled",
  "--disk-cache-size=33554432", // Cap disk cache to 32MB
  "--js-flags=--max-old-space-size=256", // Cap V8 heap to 256MB
];

export type EzSolverWindowMode = "offscreen" | "headless" | "visible";

export function sanitizeHeadlessUserAgent(userAgent: string): string {
  return userAgent.replace(/Headless(Chrome|Edg)\//gi, "$1/");
}

export function resolveEzSolverWindowMode(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  hasDisplay?: boolean,
): EzSolverWindowMode {
  if (env.MANVERSE_SOLVER_HEADLESS === "true") {
    return "headless";
  }
  if (env.MANVERSE_SOLVER_VISIBLE === "true" || env.MANVERSE_SOLVER_HEADLESS === "false") {
    return "visible";
  }
  if (platform === "linux") {
    const displayReady = hasDisplay ?? Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
    return displayReady ? "offscreen" : "headless";
  }
  return "offscreen";
}

export function isEzSolverHeadless(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  hasDisplay?: boolean,
): boolean {
  return resolveEzSolverWindowMode(env, platform, hasDisplay) === "headless";
}

export function buildEzSolverLaunchArgs(
  userDataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  mode?: EzSolverWindowMode,
): string[] {
  const effectiveMode = mode ?? resolveEzSolverWindowMode(env, platform);
  const args = [...CHROME_ARGS];

  if (effectiveMode === "headless") {
    args.push("--headless=new");
    const disableGpu =
      platform === "win32"
        ? env.PUPPETEER_DISABLE_GPU !== "false"
        : env.PUPPETEER_DISABLE_GPU === "true";
    if (disableGpu) {
      args.push("--disable-gpu");
    }
  } else if (effectiveMode === "offscreen") {
    args.push("--window-position=-24000,-24000", "--window-size=1280,800");
    if (env.PUPPETEER_DISABLE_GPU === "true") {
      args.push("--disable-gpu");
    }
  } else {
    args.push("--window-size=1280,800");
    if (env.PUPPETEER_DISABLE_GPU === "true") {
      args.push("--disable-gpu");
    }
  }

  args.push(`--user-data-dir=${userDataDir}`, "--remote-debugging-port=0");
  if (platform === "linux" && process.geteuid?.() === 0) {
    args.push("--no-sandbox");
  }
  args.push("about:blank");
  return args;
}

export interface Display {
  name: string;
  stop(): void;
}

/** On Linux, try launching an isolated Xvfb display so headful browsers stay completely off-screen. */
export async function startXvfbIfNeeded(startDisplay = 99): Promise<Display | null> {
  if (process.platform !== "linux") return null;

  for (let offset = 0; offset < 10; offset += 1) {
    const name = `:${startDisplay + offset}`;
    const child = spawn("Xvfb", [name, "-screen", "0", "1280x800x24"], { stdio: "ignore" });
    const status = await new Promise<"ok" | "retry" | "missing">((resolve) => {
      let settled = false;
      const done = (value: "ok" | "retry" | "missing") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      child.once("error", (err: NodeJS.ErrnoException) => {
        done(err.code === "ENOENT" ? "missing" : "retry");
      });
      child.once("exit", () => done("retry"));
      const timer = setTimeout(() => done("ok"), 350);
    });
    if (status === "ok") {
      return { name, stop: () => void child.kill() };
    }
    try {
      child.kill();
    } catch {
      // Ignore cleanup errors for Xvfb processes that already exited.
    }
    if (status === "missing") return null;
  }

  return null;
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

  static async launch(
    executablePath: string,
    userDataDir: string,
    options: { displayName?: string | null } = {},
  ): Promise<Browser> {
    const hasDisplay = Boolean(
      options.displayName || process.env.DISPLAY || process.env.WAYLAND_DISPLAY,
    );
    const mode = resolveEzSolverWindowMode(process.env, process.platform, hasDisplay);
    const args = buildEzSolverLaunchArgs(userDataDir, process.env, process.platform, mode);
    const spawnEnv = options.displayName
      ? { ...process.env, DISPLAY: options.displayName }
      : process.env;

    const child = spawn(executablePath, args, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
      env: spawnEnv,
    });
    try {
      const cdp = await CdpConnection.connect(await devtoolsUrl(child, userDataDir));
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
      // Best-effort stealth and off-screen placement so older CDP builds never fail launch.
      try {
        const version = await cdp.send<{ userAgent?: string }>("Browser.getVersion");
        if (version.userAgent && /Headless/i.test(version.userAgent)) {
          await cdp.send(
            "Emulation.setUserAgentOverride",
            {
              userAgent: sanitizeHeadlessUserAgent(version.userAgent),
              acceptLanguage: "en-US,en;q=0.9",
            },
            sessionId,
          );
        }
        await cdp.send(
          "Page.addScriptToEvaluateOnNewDocument",
          { source: "Object.defineProperty(navigator, 'webdriver', { get: () => undefined });" },
          sessionId,
        );
        if (mode === "offscreen" && !options.displayName) {
          const { windowId } = await cdp.send<{ windowId: number }>("Browser.getWindowForTarget", {
            targetId,
          });
          await cdp.send("Browser.setWindowBounds", {
            windowId,
            bounds: { left: -24000, top: -24000, width: 1280, height: 800 },
          });
        }
      } catch {
        // Older Chromium/Edge CDP builds may omit stealth/window-bounds commands; continue safely.
      }
      return new Browser(child, cdp, new Page(cdp, sessionId));
    } catch (error) {
      terminateChildProcess(child);
      throw error;
    }
  }

  /** Close Chrome and wait for it to exit so the profile lock is released. */
  async stop(): Promise<void> {
    const exited = new Promise<void>((resolve) => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) resolve();
      else this.child.once("exit", () => resolve());
    });
    const killer = setTimeout(() => terminateChildProcess(this.child), 3000);
    killer.unref?.();
    try {
      await this.cdp.send("Browser.close", {}, undefined, 2000);
    } catch {
      // Chrome is already gone or hung; kill it instead.
      terminateChildProcess(this.child);
    }
    await exited;
    clearTimeout(killer);
    this.cdp.close();
  }
}

function devtoolsUrl(child: ChildProcess, userDataDir: string): Promise<string> {
  return waitForDevToolsWsUrl(child, userDataDir, 30_000);
}

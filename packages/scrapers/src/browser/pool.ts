import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ProviderType } from '@manverse/core';
import puppeteer, {
  type Browser,
  type ConnectionTransport,
  type HTTPRequest,
  type Page,
} from 'puppeteer-core';
import type { ProviderHttpClient } from '../http/client.ts';
import type { StoredCookie } from '../http/cookie-jar.ts';
import { isChallengeText } from '../solvers/challenge.ts';
import { ScraperError } from '../types.ts';
import { discoverBrowserExecutable } from './discover.ts';

const DEFAULT_LAUNCH_TIMEOUT_MS = 30_000;
const DEFAULT_IDLE_SHUTDOWN_MS = 120_000;
const DEFAULT_PAGE_TIMEOUT_MS = 25_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
const DEFAULT_CLEARANCE_WAIT_MS = 15_000;
const DEVTOOLS_PORT_POLL_INTERVAL_MS = 100;
const BLOCKED_RESOURCE_TYPES = new Set(['image', 'stylesheet', 'font', 'media']);

const DEVTOOLS_LISTENING_RE = /DevTools listening on (ws:\/\/\S+)\s/;
const PROFILE_RM_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 200,
} as const;

export interface BrowserPoolOptions {
  executablePath?: string;
  headless?: boolean | 'shell';
  idleShutdownMs?: number;
  launchTimeoutMs?: number;
  disableGpu?: boolean;
}

export interface WithPageOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  blockResources?: boolean;
  allowImages?: boolean;
  userAgent?: string;
  referer?: string;
}

/**
 * Parse Chrome's `DevToolsActivePort` file (`<port>\n<wsPath>`) into a CDP WebSocket URL.
 */
export function parseDevToolsActivePort(content: string): string | null {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  const port = Number(lines[0]);
  const wsPath = lines[1];
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (!wsPath.startsWith('/')) return null;

  return `ws://127.0.0.1:${port}${wsPath}`;
}

/**
 * Read `<userDataDir>/DevToolsActivePort` if present and complete.
 */
export async function readDevToolsActivePort(userDataDir: string): Promise<string | null> {
  try {
    const content = await readFile(path.join(userDataDir, 'DevToolsActivePort'), 'utf8');
    return parseDevToolsActivePort(content);
  } catch {
    // DevToolsActivePort does not exist until Chrome finishes binding its port.
    return null;
  }
}

/**
 * Discover Chrome's CDP WebSocket URL from either stderr output or `<userDataDir>/DevToolsActivePort`.
 */
export function waitForDevToolsWsUrl(
  child: ChildProcess,
  userDataDir: string,
  timeoutMs = DEFAULT_LAUNCH_TIMEOUT_MS,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let output = '';
    let polling = false;

    const cleanup = (resolved: boolean) => {
      clearTimeout(timer);
      clearInterval(pollTimer);
      child.stderr?.off('data', onData);
      if (resolved) {
        // Keep draining stderr so Chrome never blocks on a full pipe buffer.
        child.stderr?.resume();
      }
      child.off('error', onError);
      child.off('exit', onExit);
    };

    const succeed = (wsUrl: string) => {
      if (settled) return;
      settled = true;
      cleanup(true);
      resolve(wsUrl);
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup(false);
      reject(new Error(message));
    };

    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(DEVTOOLS_LISTENING_RE);
      if (match?.[1]) {
        succeed(match[1]);
      }
    };

    const onError = (error: Error) => {
      fail(`Could not start browser: ${error.message}`);
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      fail(
        `Browser exited (code ${code ?? 'null'}, signal ${signal ?? 'null'}) before DevTools was ready`,
      );
    };

    const timer = setTimeout(() => {
      fail(`Browser did not open its debugging port within ${timeoutMs}ms`);
    }, timeoutMs);

    const pollTimer = setInterval(() => {
      if (settled || polling) return;
      polling = true;
      void readDevToolsActivePort(userDataDir)
        .then((wsUrl) => {
          if (wsUrl) succeed(wsUrl);
        })
        .finally(() => {
          polling = false;
        });
    }, DEVTOOLS_PORT_POLL_INTERVAL_MS);

    child.stderr?.on('data', onData);
    child.once('error', onError);
    child.once('exit', onExit);
  });
}

/**
 * Minimal `ConnectionTransport` backed by `globalThis.WebSocket`, avoiding
 * `@puppeteer/browsers` `readline` and `ws` shim issues in compiled Windows Bun binaries.
 */
class NativeWebSocketTransport implements ConnectionTransport {
  onmessage?: (message: string) => void;
  onclose?: () => void;
  private readonly ws: WebSocket;
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      if (this.onmessage) {
        const message = typeof event.data === 'string' ? event.data : String(event.data);
        this.onmessage.call(null, message);
      }
    });
    ws.addEventListener('close', () => {
      if (this.closed) return;
      this.closed = true;
      this.onclose?.call(null);
    });
    ws.addEventListener('error', () => {
      // Subsequent close event / connect timeout handles transport errors.
    });
  }

  static create(url: string, timeoutMs = DEFAULT_LAUNCH_TIMEOUT_MS): Promise<NativeWebSocketTransport> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onError);
        ws.removeEventListener('close', onEarlyClose);
      };

      const onOpen = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(new NativeWebSocketTransport(ws));
      };

      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          ws.close();
        } catch {
          // Ignore close errors on failed handshake.
        }
        reject(new Error(`WebSocket connection failed for ${url}`));
      };

      const onEarlyClose = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`WebSocket closed before opening for ${url}`));
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          ws.close();
        } catch {
          // Ignore close errors on connection timeout.
        }
        reject(new Error(`Timed out connecting to browser WebSocket within ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onError, { once: true });
      ws.addEventListener('close', onEarlyClose, { once: true });
    });
  }

  send(message: string): void {
    if (!this.closed) {
      this.ws.send(message);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // Ignore close errors on already-closed sockets.
    }
  }
}

function buildLaunchArgs(options: BrowserPoolOptions, userDataDir: string): string[] {
  const headless = options.headless ?? true;
  const args: string[] = [];

  if (headless === 'shell') {
    args.push('--headless=shell');
  } else if (headless !== false) {
    args.push('--headless=new');
  }

  args.push(
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--lang=en-US,en',
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-blink-features=AutomationControlled',
  );

  const disableGpu =
    options.disableGpu ??
    (process.platform === 'win32'
      ? process.env.PUPPETEER_DISABLE_GPU !== 'false'
      : process.env.PUPPETEER_DISABLE_GPU === 'true');
  if (disableGpu) {
    args.push('--disable-gpu');
  }

  args.push('about:blank');
  return args;
}

export function terminateChildProcess(proc: ChildProcess | null | undefined): void {
  if (!proc?.pid) return;
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5_000,
      });
    } else {
      proc.kill('SIGKILL');
    }
  } catch {
    // Process may have already exited.
  }
}

function terminateBrowserProcess(
  browser: Browser | null | undefined,
  proc?: ChildProcess | null,
): void {
  terminateChildProcess(proc ?? browser?.process());
}

async function cleanupUserDataDir(dir: string | null | undefined): Promise<void> {
  if (!dir) return;
  try {
    await rm(dir, PROFILE_RM_OPTIONS);
  } catch {
    // Best effort: OS may still hold a transient lock on shutdown.
  }
}

async function safeClosePage(page: Page): Promise<void> {
  if (page.isClosed()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      page.close(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, DEFAULT_CLOSE_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } catch {
    // Ignore close errors on already-detached pages.
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  message: string,
  onAbort?: () => void,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    onAbort?.();
    return Promise.reject(new ScraperError('ABORTED', message));
  }
  let abortListener: (() => void) | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      abortListener = () => {
        onAbort?.();
        reject(new ScraperError('ABORTED', message));
      };
      signal.addEventListener('abort', abortListener, { once: true });
    }),
  ]).finally(() => {
    if (abortListener) {
      signal.removeEventListener('abort', abortListener);
    }
  });
}

export class BrowserPool {
  private browser: Browser | null = null;
  private browserProcess: ChildProcess | null = null;
  private userDataDir: string | null = null;
  private browserInit: Promise<Browser> | null = null;
  private isShuttingDown = false;
  private activePageCount = 0;
  private activePages = new Set<Page>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private clearanceInFlight = new Map<ProviderType, Promise<void>>();
  private readonly options: BrowserPoolOptions;

  constructor(options: BrowserPoolOptions = {}) {
    this.options = options;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleShutdown(): void {
    this.clearIdleTimer();
    if (this.activePageCount > 0 || !this.browser) return;
    const idleMs = this.options.idleShutdownMs ?? DEFAULT_IDLE_SHUTDOWN_MS;
    if (idleMs <= 0) return;

    this.idleTimer = setTimeout(() => {
      if (this.activePageCount === 0 && this.browser) {
        void this.shutdown();
      }
    }, idleMs);
    this.idleTimer.unref?.();
  }

  isRunning(): boolean {
    return Boolean(this.browser?.connected);
  }

  private async launchBrowser(executablePath: string): Promise<Browser> {
    const launchTimeoutMs = this.options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
    const tempUserDataDir = await mkdtemp(path.join(os.tmpdir(), 'manverse-browser-'));
    const args = buildLaunchArgs(this.options, tempUserDataDir);

    let proc: ChildProcess | null = null;
    let transport: NativeWebSocketTransport | null = null;
    try {
      proc = spawn(executablePath, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      const wsUrl = await waitForDevToolsWsUrl(proc, tempUserDataDir, launchTimeoutMs);
      transport = await NativeWebSocketTransport.create(wsUrl, launchTimeoutMs);
      const connected = await puppeteer.connect({
        transport,
        defaultViewport: null,
      });

      this.browserProcess = proc;
      this.userDataDir = tempUserDataDir;
      return connected;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[BrowserPool] Failed to launch browser (${executablePath}): ${reason}`);
      transport?.close();
      terminateBrowserProcess(null, proc);
      await cleanupUserDataDir(tempUserDataDir);
      if (error instanceof ScraperError) throw error;
      throw new ScraperError('BROWSER_UNAVAILABLE', `Failed to launch browser: ${reason}`, {
        cause: error,
      });
    }
  }

  async getBrowser(signal?: AbortSignal): Promise<Browser> {
    if (this.isShuttingDown) {
      throw new ScraperError('BROWSER_UNAVAILABLE', 'BrowserPool is shutting down');
    }
    if (signal?.aborted) {
      throw new ScraperError('ABORTED', 'Request aborted before launching browser');
    }

    if (this.browser) {
      if (this.browser.connected) {
        return this.browser;
      }
      // Browser died externally; clear stale handles before relaunching.
      const staleProc = this.browserProcess;
      const staleDir = this.userDataDir;
      this.browser = null;
      this.browserProcess = null;
      this.userDataDir = null;
      terminateBrowserProcess(null, staleProc);
      void cleanupUserDataDir(staleDir);
    }

    if (this.browserInit) {
      return raceWithAbort(
        this.browserInit,
        signal,
        'Browser launch aborted by caller',
      );
    }

    const executablePath = this.options.executablePath ?? discoverBrowserExecutable();
    if (!executablePath) {
      throw new ScraperError(
        'BROWSER_UNAVAILABLE',
        'No system Chromium/Chrome/Edge executable found. Install Chrome or Edge, or set PUPPETEER_EXECUTABLE_PATH.',
      );
    }

    const launchPromise = this.launchBrowser(executablePath);
    this.browserInit = launchPromise;

    const launchedPromise = launchPromise.then(async (launched) => {
      if (this.isShuttingDown) {
        const proc = this.browserProcess;
        const dir = this.userDataDir;
        this.browserProcess = null;
        this.userDataDir = null;
        try {
          await launched.close();
        } catch {
          // Ignore close errors while aborting mid-launch during shutdown.
        }
        terminateBrowserProcess(launched, proc);
        await cleanupUserDataDir(dir);
        throw new ScraperError('BROWSER_UNAVAILABLE', 'BrowserPool shut down during launch');
      }

      launched.on('disconnected', () => {
        if (this.browser === launched) {
          const proc = this.browserProcess;
          const dir = this.userDataDir;
          this.browser = null;
          this.browserProcess = null;
          this.userDataDir = null;
          terminateBrowserProcess(launched, proc);
          void cleanupUserDataDir(dir);
        }
      });

      this.browser = launched;
      this.scheduleIdleShutdown();
      return launched;
    });

    // Ensure browserInit clears once launch settles regardless of caller aborts.
    this.browserInit = launchedPromise.finally(() => {
      if (this.browserInit === launchedPromise) {
        this.browserInit = null;
      }
    });

    return raceWithAbort(
      this.browserInit,
      signal,
      'Browser launch aborted by caller',
    );
  }

  async withPage<T>(
    options: WithPageOptions,
    handler: (page: Page) => Promise<T>,
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw new ScraperError('ABORTED', 'Request aborted before acquiring browser page');
    }

    this.clearIdleTimer();
    const browser = await this.getBrowser(options.signal);
    const pagePromise = browser.newPage();
    let page: Page;
    try {
      page = await raceWithAbort(
        pagePromise,
        options.signal,
        'Browser page acquisition aborted by caller',
        () => {
          void pagePromise.then((created) => safeClosePage(created)).catch(() => {});
        },
      );
    } catch (error) {
      this.scheduleIdleShutdown();
      throw error;
    }

    this.clearIdleTimer();
    this.activePageCount += 1;
    this.activePages.add(page);

    const timeoutMs = options.timeoutMs ?? DEFAULT_PAGE_TIMEOUT_MS;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let abortListener: (() => void) | undefined;
    let requestListener: ((request: HTTPRequest) => void) | undefined;

    const deadlinePromise = new Promise<never>((_, reject) => {
      deadlineTimer = setTimeout(() => {
        void safeClosePage(page);
        reject(new ScraperError('UPSTREAM_TIMEOUT', `Browser page timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      deadlineTimer.unref?.();

      if (options.signal) {
        abortListener = () => {
          void safeClosePage(page);
          reject(new ScraperError('ABORTED', 'Browser page aborted by caller'));
        };
        if (options.signal.aborted) {
          abortListener();
        } else {
          options.signal.addEventListener('abort', abortListener, { once: true });
        }
      }
    });

    const execute = async (): Promise<T> => {
      page.setDefaultNavigationTimeout(timeoutMs);
      page.setDefaultTimeout(timeoutMs);
      await page.setViewport({ width: 1366, height: 768 });

      if (options.userAgent) {
        await page.setUserAgent(options.userAgent);
      }
      const extraHeaders: Record<string, string> = {
        'Accept-Language': 'en-US,en;q=0.9',
      };
      if (options.referer) {
        extraHeaders.Referer = options.referer;
      }
      await page.setExtraHTTPHeaders(extraHeaders);

      if (options.blockResources) {
        await page.setRequestInterception(true);
        requestListener = (request: HTTPRequest) => {
          try {
            if (request.isInterceptResolutionHandled()) return;
            const type = request.resourceType();
            const shouldAbort =
              BLOCKED_RESOURCE_TYPES.has(type) && !(type === 'image' && options.allowImages);
            const action = shouldAbort ? request.abort() : request.continue();
            action.catch(() => {
              // Ignore late interception races after navigation/close.
            });
          } catch {
            // Ignore interception races after page close.
          }
        };
        page.on('request', requestListener);
      }

      return handler(page);
    };

    try {
      return await Promise.race([execute(), deadlinePromise]);
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (options.signal && abortListener) {
        options.signal.removeEventListener('abort', abortListener);
      }
      if (requestListener) {
        page.off('request', requestListener);
      }
      this.activePages.delete(page);
      this.activePageCount = Math.max(0, this.activePageCount - 1);
      await safeClosePage(page);
      this.scheduleIdleShutdown();
    }
  }

  /**
   * Single-flight Cloudflare clearance harvest per provider.
   * Waits for the challenge to clear naturally (NEVER calls page.reload()),
   * copies cookies + userAgent into the provider's HTTP client.
   */
  async harvestClearance(
    provider: ProviderType,
    url: string,
    httpClient: ProviderHttpClient,
    signal?: AbortSignal,
  ): Promise<void> {
    const existing = this.clearanceInFlight.get(provider);
    if (existing) {
      return existing;
    }

    const job = this.withPage(
      {
        signal,
        timeoutMs: DEFAULT_CLEARANCE_WAIT_MS + 10_000,
        blockResources: false,
        userAgent: httpClient.getUserAgent(),
        referer: httpClient.defaultReferer,
      },
      async (page) => {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: DEFAULT_CLEARANCE_WAIT_MS });

        const deadline = Date.now() + DEFAULT_CLEARANCE_WAIT_MS;
        while (Date.now() < deadline) {
          if (signal?.aborted) {
            throw new ScraperError('ABORTED', 'Cloudflare clearance aborted', { provider, url });
          }

          const isStillChallenge = await page
            .evaluate(() => {
              const title = document.title || '';
              const text = document.body?.innerText?.slice(0, 1500) || '';
              return `${title} ${text}`;
            })
            .then((snippet) => isChallengeText(snippet))
            .catch(() => true);

          if (!isStillChallenge) {
            break;
          }

          await new Promise((resolve) => setTimeout(resolve, 400));
        }

        const contextCookies = await page.browserContext().cookies();
        const stored: StoredCookie[] = contextCookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expiresAt: c.expires && c.expires > 0 ? c.expires * 1000 : undefined,
          secure: c.secure,
        }));
        httpClient.cookieJar.setCookies(stored);

        const ua = await page.evaluate(() => navigator.userAgent).catch(() => '');
        if (ua) {
          httpClient.setUserAgent(ua);
        }
      },
    ).finally(() => {
      this.clearanceInFlight.delete(provider);
    });

    this.clearanceInFlight.set(provider, job);
    return job;
  }

  async shutdown(): Promise<void> {
    this.isShuttingDown = true;
    this.clearIdleTimer();

    if (this.browserInit) {
      try {
        await this.browserInit;
      } catch {
        // Ignore launch failures during shutdown.
      }
    }

    const browser = this.browser;
    const proc = this.browserProcess;
    const dir = this.userDataDir;
    this.browser = null;
    this.browserProcess = null;
    this.userDataDir = null;

    if (!browser) {
      terminateBrowserProcess(null, proc);
      await cleanupUserDataDir(dir);
      this.isShuttingDown = false;
      return;
    }

    const pages = Array.from(this.activePages);
    this.activePages.clear();
    this.activePageCount = 0;
    await Promise.all(pages.map((page) => safeClosePage(page)));

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        browser.close(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DEFAULT_CLOSE_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } catch {
      // Fall through to process termination.
    } finally {
      if (timer) clearTimeout(timer);
      terminateBrowserProcess(browser, proc);
      await cleanupUserDataDir(dir);
      this.isShuttingDown = false;
    }
  }
}

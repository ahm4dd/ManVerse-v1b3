import { spawnSync } from 'node:child_process';
import type { ProviderType } from '@manverse/core';
import puppeteer, { type Browser, type HTTPRequest, type Page } from 'puppeteer-core';
import type { ProviderHttpClient } from '../http/client.ts';
import type { StoredCookie } from '../http/cookie-jar.ts';
import { ScraperError } from '../types.ts';
import { discoverBrowserExecutable } from './discover.ts';

const DEFAULT_LAUNCH_TIMEOUT_MS = 20_000;
const DEFAULT_IDLE_SHUTDOWN_MS = 120_000;
const DEFAULT_PAGE_TIMEOUT_MS = 25_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
const DEFAULT_CLEARANCE_WAIT_MS = 15_000;
const BLOCKED_RESOURCE_TYPES = new Set(['image', 'stylesheet', 'font', 'media']);

const CHALLENGE_MARKER =
  /just a moment|checking your browser|verify you are human|attention required/i;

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

function buildLaunchArgs(disableGpu?: boolean): string[] {
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--lang=en-US,en',
  ];
  if (disableGpu ?? process.env.PUPPETEER_DISABLE_GPU === 'true') {
    args.push('--disable-gpu');
  }
  return args;
}

function terminateBrowserProcess(browser: Browser): void {
  const proc = browser.process();
  if (!proc?.pid) return;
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

export class BrowserPool {
  private browser: Browser | null = null;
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

  async getBrowser(): Promise<Browser> {
    if (this.isShuttingDown) {
      throw new ScraperError('BROWSER_UNAVAILABLE', 'BrowserPool is shutting down');
    }

    if (this.browser) {
      if (this.browser.connected) {
        return this.browser;
      }
      // Browser died externally; clear stale reference before relaunching.
      this.browser = null;
    }

    if (this.browserInit) {
      return this.browserInit;
    }

    const executablePath = this.options.executablePath ?? discoverBrowserExecutable();
    if (!executablePath) {
      throw new ScraperError(
        'BROWSER_UNAVAILABLE',
        'No system Chromium/Chrome/Edge executable found. Install Chrome or Edge, or set PUPPETEER_EXECUTABLE_PATH.',
      );
    }

    const launchTimeoutMs = this.options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
    const launchPromise = puppeteer.launch({
      headless: this.options.headless ?? true,
      executablePath,
      timeout: launchTimeoutMs,
      args: buildLaunchArgs(this.options.disableGpu),
      // Puppeteer's handlers would exit the process before our own shutdown finished.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });

    this.browserInit = launchPromise;
    try {
      const launched = await launchPromise;
      if (this.isShuttingDown) {
        try {
          await launched.close();
        } catch {
          // Ignore close errors while aborting mid-launch during shutdown.
        }
        terminateBrowserProcess(launched);
        throw new ScraperError('BROWSER_UNAVAILABLE', 'BrowserPool shut down during launch');
      }

      launched.on('disconnected', () => {
        if (this.browser === launched) {
          this.browser = null;
        }
      });

      this.browser = launched;
      return launched;
    } finally {
      this.browserInit = null;
    }
  }

  async withPage<T>(
    options: WithPageOptions,
    handler: (page: Page) => Promise<T>,
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw new ScraperError('ABORTED', 'Request aborted before acquiring browser page');
    }

    this.clearIdleTimer();
    const browser = await this.getBrowser();
    const page = await browser.newPage();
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
            .then((snippet) => CHALLENGE_MARKER.test(snippet))
            .catch(() => false);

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
    this.browser = null;
    if (!browser) {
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
      if (browser.connected) {
        terminateBrowserProcess(browser);
      }
      this.isShuttingDown = false;
    }
  }
}

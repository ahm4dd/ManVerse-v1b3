import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ProviderType } from '@manverse/core';
import { discoverBrowserExecutable } from '../browser/discover.ts';
import { ScraperError } from '../types.ts';
import { isChallengeText } from './challenge.ts';
import {
  Browser,
  startXvfbIfNeeded,
  type Display,
  type Page,
} from './ezsolver/chrome.ts';
import { solveOnPage } from './ezsolver/solver.ts';
import { createQueue } from './queue.ts';
import type {
  PageRequest,
  PageSolver,
  ResourceRequest,
  SolvedPage,
  SolvedResource,
} from './types.ts';

const DEFAULT_WAIT_MS = 30_000;
const DEFAULT_IDLE_CLOSE_MS = 120_000;
const MAX_RESOURCE_BYTES = 32 * 1024 * 1024;
const PROFILE_RM_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 200,
} as const;

export interface EzSolverOptions {
  idleCloseMs?: number;
}

interface Settled {
  url: string;
  status: number;
  contentType: string;
  /** Chrome's own page for an error with an empty body. */
  browserError: boolean;
}

/**
 * EzSolver as a page solver: launches Chrome/Edge in real headful mode kept off-screen
 * (or inside a private Xvfb display on Linux, with headless fallback on displayless Linux)
 * and waits for any check to clear without popping open in front of the user.
 */
export class EzSolverPageSolver implements PageSolver {
  readonly id = 'ezsolver';
  private browser: Browser | null = null;
  private display: Display | null = null;
  private profile: string | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private activeOps = 0;
  private readonly idleCloseMs: number;
  private readonly queue = createQueue();

  constructor(options: EzSolverOptions = {}) {
    this.idleCloseMs = options.idleCloseMs ?? DEFAULT_IDLE_CLOSE_MS;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer();
    if (this.activeOps > 0 || (!this.browser && !this.display && !this.profile)) return;
    if (this.idleCloseMs <= 0) return;

    this.idleTimer = setTimeout(() => {
      if (this.activeOps === 0) {
        void this.close();
      }
    }, this.idleCloseMs);
    this.idleTimer.unref?.();
  }

  private async start(): Promise<Browser> {
    if (this.browser) return this.browser;
    const executable = discoverBrowserExecutable();
    if (!executable) {
      throw new ScraperError('BROWSER_UNAVAILABLE', 'No system Chromium/Chrome/Edge executable found');
    }
    if (
      process.platform === 'linux' &&
      process.env.MANVERSE_SOLVER_HEADLESS !== 'true' &&
      process.env.MANVERSE_SOLVER_VISIBLE !== 'true'
    ) {
      this.display ??= await startXvfbIfNeeded();
    }
    this.profile ??= await mkdtemp(path.join(tmpdir(), 'manverse-ezsolver-'));
    this.browser = await Browser.launch(executable, this.profile, {
      displayName: this.display?.name ?? null,
    });
    return this.browser;
  }

  fetchPage(provider: ProviderType, request: PageRequest): Promise<SolvedPage> {
    return this.run(provider, request, (page) => this.loadPage(provider, page, request));
  }

  fetchResource(provider: ProviderType, request: ResourceRequest): Promise<SolvedResource> {
    return this.run(provider, request, (page) => this.loadResource(provider, page, request));
  }

  /** The original EzSolver function: a token from a widget rendered on `siteurl`. */
  solveTurnstile(sitekey: string, siteurl: string, timeoutSeconds = 45): Promise<string> {
    return this.queue(async () => {
      this.clearIdleTimer();
      this.activeOps += 1;
      try {
        return await solveOnPage((await this.start()).page, sitekey, siteurl, timeoutSeconds);
      } finally {
        this.activeOps = Math.max(0, this.activeOps - 1);
        this.scheduleIdleClose();
      }
    });
  }

  private run<T>(
    provider: ProviderType,
    request: { url: string; signal?: AbortSignal },
    task: (page: Page) => Promise<T>,
  ): Promise<T> {
    return this.queue(async () => {
      this.clearIdleTimer();
      this.activeOps += 1;
      try {
        return await task((await this.start()).page);
      } catch (error) {
        if (error instanceof ScraperError) throw error;
        // The tab or browser may be broken, so start fresh next time.
        await this.stopBrowser();
        throw new ScraperError(
          'UPSTREAM_ERROR',
          `EzSolver failed: ${error instanceof Error ? error.message : String(error)}`,
          { provider, url: request.url, cause: error },
        );
      } finally {
        this.activeOps = Math.max(0, this.activeOps - 1);
        this.scheduleIdleClose();
      }
    }, request.signal);
  }

  /** Wait until the document has loaded and is not a check still running. */
  private async settle(
    provider: ProviderType,
    page: Page,
    url: string,
    timeoutMs: number,
  ): Promise<Settled> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const state = await page.evaluate<Settled & { text: string; ready: boolean }>(
          `({
            url: location.href,
            status: performance.getEntriesByType('navigation')[0]?.responseStatus || 200,
            contentType: document.contentType,
            browserError: location.protocol === 'chrome-error:',
            text: document.title + ' ' + (document.body?.innerText.slice(0, 1500) ?? ''),
            ready: document.readyState === 'complete',
          })`,
        );
        if (state.ready && !isChallengeText(state.text)) {
          return state.browserError ? { ...state, url } : state;
        }
      } catch {
        // A passing check reloads the page, which replaces the script context.
      }
      await sleep(100);
    }
    throw new ScraperError(
      'CLOUDFLARE_CHALLENGE',
      `The check did not clear by itself within ${timeoutMs}ms`,
      { provider, url },
    );
  }

  private async loadPage(provider: ProviderType, page: Page, request: PageRequest): Promise<SolvedPage> {
    const { url, method = 'GET', body, headers, cookies, timeoutMs = DEFAULT_WAIT_MS } = request;
    if (cookies) await page.setCookies(url, cookies);

    if (method === 'POST') {
      // Same-origin request from the site's own page, like its scripts would send it.
      const origin = await page.evaluate<string>('location.origin');
      if (origin !== new URL(url).origin) await page.goto(new URL(url).origin);
      const init = JSON.stringify({
        method,
        body,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
      });
      return page.evaluate<SolvedPage>(
        `fetch(${JSON.stringify(url)}, ${init}).then(async (r) => ({ url: r.url, status: r.status, html: await r.text() }))`,
      );
    }

    await page.goto(url);
    const settled = await this.settle(provider, page, url, timeoutMs);
    const html = settled.browserError
      ? ''
      : await page.evaluate<string>('document.documentElement.outerHTML');
    return { url: settled.url, status: settled.status, html };
  }

  private async loadResource(
    provider: ProviderType,
    page: Page,
    request: ResourceRequest,
  ): Promise<SolvedResource> {
    const { url, pageUrl, timeoutMs = DEFAULT_WAIT_MS } = request;
    const frameId = await page.goto(url, pageUrl);
    const settled = await this.settle(provider, page, url, timeoutMs);
    let body = Buffer.alloc(0);
    if (settled.status >= 200 && settled.status < 300) {
      body = await page.resourceContent(frameId, settled.url);
      if (body.length > MAX_RESOURCE_BYTES) {
        throw new ScraperError('UPSTREAM_ERROR', 'Resource is too large', { provider, url });
      }
    }
    return {
      url: settled.url,
      status: settled.status,
      contentType: settled.contentType,
      body: new Uint8Array(body),
    };
  }

  private async stopBrowser(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    await browser?.stop();
  }

  async close(): Promise<void> {
    this.clearIdleTimer();
    await this.stopBrowser();
    this.display?.stop();
    this.display = null;
    if (this.profile) {
      await rm(this.profile, PROFILE_RM_OPTIONS);
      this.profile = null;
    }
  }
}

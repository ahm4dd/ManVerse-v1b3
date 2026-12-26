import type { Manhwa, ManhwaChapter, ProviderType, SearchResult } from '@manverse/core';
import type { BrowserPool } from './browser/pool.ts';
import type { ProviderHttpClient } from './http/client.ts';
import type { PageSolver } from './solvers/types.ts';

export type ScraperErrorCode =
  | 'CLOUDFLARE_CHALLENGE'
  | 'RATE_LIMITED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'NOT_FOUND'
  | 'PARSE_ERROR'
  | 'INVALID_URL'
  | 'BROWSER_UNAVAILABLE'
  | 'ABORTED';

export interface ScraperErrorOptions {
  status?: number;
  retryAfterMs?: number;
  provider?: ProviderType;
  url?: string;
  cause?: unknown;
}

export class ScraperError extends Error {
  readonly code: ScraperErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly provider?: ProviderType;
  readonly url?: string;

  constructor(code: ScraperErrorCode, message: string, options: ScraperErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ScraperError';
    this.code = code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.provider = options.provider;
    this.url = options.url;
  }
}

export interface ScrapeContext {
  http: ProviderHttpClient;
  browser: BrowserPool;
  /** Optional plug-in for pages that challenge the HTTP client. */
  solver?: PageSolver;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface IProviderScraper {
  readonly provider: ProviderType;
  readonly baseUrl: string;
  readonly defaultReferer: string;
  search(ctx: ScrapeContext, term: string, page?: number): Promise<SearchResult>;
  getSeriesDetails(ctx: ScrapeContext, url: string): Promise<Manhwa>;
  getChapterPages(ctx: ScrapeContext, url: string): Promise<ManhwaChapter>;
}

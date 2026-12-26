import { isPrivateOrLoopbackHost, type ProviderType } from '@manverse/core';
import { ScraperError } from '../types.ts';
import { CookieJar } from './cookie-jar.ts';

export const DEFAULT_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_REDIRECTS = 5;

const CLOUDFLARE_BODY_PATTERN =
  /just a moment|checking your browser|cf-challenge|challenge-platform|attention required!?\s*\|\s*cloudflare|verify you are human/i;

export function isCloudflareChallenge(
  status: number,
  headers: Headers,
  bodySnippet: string,
): boolean {
  const mitigated = headers.get('cf-mitigated')?.toLowerCase();
  if (mitigated === 'challenge') return true;
  if (status === 403 || status === 503) {
    return CLOUDFLARE_BODY_PATTERN.test(bodySnippet);
  }
  return false;
}

export function combineAbortSignals(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onTimeout = () => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  };
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('Request aborted'));
  };

  const timer = setTimeout(onTimeout, Math.max(1, timeoutMs));
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number.parseInt(headerValue, 10);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const parsedDate = Date.parse(headerValue);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }
  return undefined;
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ProviderHttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  referer?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxRedirects?: number;
  allowHttp?: boolean;
  allowedHostCheck?: (url: string) => boolean;
}

export interface ProviderHttpClientConfig {
  provider?: ProviderType;
  defaultReferer?: string;
  userAgent?: string;
  fetchImpl?: FetchLike;
  allowHttp?: boolean;
  defaultAllowedHostCheck?: (url: string) => boolean;
}

export class ProviderHttpClient {
  readonly cookieJar = new CookieJar();
  readonly provider?: ProviderType;
  readonly defaultReferer?: string;
  private userAgent: string;
  private readonly fetchImpl: FetchLike;
  private readonly allowHttpDefault: boolean;
  private readonly defaultAllowedHostCheck?: (url: string) => boolean;

  constructor(config: ProviderHttpClientConfig = {}) {
    this.provider = config.provider;
    this.defaultReferer = config.defaultReferer;
    this.userAgent = config.userAgent ?? DEFAULT_CHROME_UA;
    this.fetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init));
    this.allowHttpDefault = config.allowHttp ?? false;
    this.defaultAllowedHostCheck = config.defaultAllowedHostCheck;
  }

  getUserAgent(): string {
    return this.userAgent;
  }

  setUserAgent(userAgent: string): void {
    const trimmed = userAgent.trim();
    if (trimmed) {
      this.userAgent = trimmed;
    }
  }

  private validateTargetUrl(
    rawUrl: string,
    allowHttp: boolean,
    allowedHostCheck?: (url: string) => boolean,
  ): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new ScraperError('INVALID_URL', `Invalid URL: ${rawUrl}`, {
        provider: this.provider,
        url: rawUrl,
      });
    }

    if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
      throw new ScraperError('INVALID_URL', `Disallowed URL protocol: ${parsed.protocol}`, {
        provider: this.provider,
        url: rawUrl,
      });
    }

    if (!allowHttp && isPrivateOrLoopbackHost(parsed.hostname)) {
      throw new ScraperError(
        'INVALID_URL',
        `Blocked private or loopback host: ${parsed.hostname}`,
        { provider: this.provider, url: rawUrl },
      );
    }

    const hostCheck = allowedHostCheck ?? this.defaultAllowedHostCheck;
    if (hostCheck && !hostCheck(parsed.toString())) {
      throw new ScraperError('INVALID_URL', `Host is not allowlisted: ${parsed.hostname}`, {
        provider: this.provider,
        url: rawUrl,
      });
    }

    return parsed;
  }

  private buildHeaders(targetUrl: string, opts: ProviderHttpOptions): Record<string, string> {
    const headers: Record<string, string> = {
      'User-Agent': this.userAgent,
      'Accept-Language': 'en-US,en;q=0.9',
      Accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Sec-CH-UA': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
      'Sec-CH-UA-Mobile': '?0',
      'Sec-CH-UA-Platform': '"Windows"',
      'Upgrade-Insecure-Requests': '1',
    };

    const referer = opts.referer ?? this.defaultReferer;
    if (referer) {
      headers.Referer = referer;
    }

    const cookieHeader = this.cookieJar.getCookieHeader(targetUrl);
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    if (opts.headers) {
      for (const [k, v] of Object.entries(opts.headers)) {
        headers[k] = v;
      }
    }

    return headers;
  }

  async fetchResponse(rawUrl: string, opts: ProviderHttpOptions = {}): Promise<Response> {
    const allowHttp = opts.allowHttp ?? this.allowHttpDefault;
    const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;

    let currentUrl = this.validateTargetUrl(rawUrl, allowHttp, opts.allowedHostCheck).toString();
    let method = (opts.method ?? 'GET').toUpperCase();
    let body = opts.body;

    const { signal, didTimeout, cleanup } = combineAbortSignals(timeoutMs, opts.signal);
    try {
      for (let hop = 0; hop <= maxRedirects; hop += 1) {
        let response: Response;
        try {
          response = await this.fetchImpl(currentUrl, {
            method,
            headers: this.buildHeaders(currentUrl, opts),
            body: method === 'GET' || method === 'HEAD' ? undefined : body,
            redirect: 'manual',
            signal,
          });
        } catch (error) {
          if (opts.signal?.aborted) {
            throw new ScraperError('ABORTED', 'Request aborted by caller', {
              provider: this.provider,
              url: currentUrl,
              cause: error,
            });
          }
          if (didTimeout()) {
            throw new ScraperError('UPSTREAM_TIMEOUT', `Request timed out after ${timeoutMs}ms`, {
              provider: this.provider,
              url: currentUrl,
              cause: error,
            });
          }
          throw new ScraperError(
            'UPSTREAM_ERROR',
            error instanceof Error ? error.message : 'Upstream fetch failed',
            { provider: this.provider, url: currentUrl, cause: error },
          );
        }

        this.cookieJar.setFromHeaders(currentUrl, response.headers);

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          if (!location) {
            return response;
          }
          if (hop >= maxRedirects) {
            throw new ScraperError('UPSTREAM_ERROR', `Exceeded max redirects (${maxRedirects})`, {
              provider: this.provider,
              url: currentUrl,
              status: response.status,
            });
          }
          const nextAbsolute = new URL(location, currentUrl).toString();
          currentUrl = this.validateTargetUrl(
            nextAbsolute,
            allowHttp,
            opts.allowedHostCheck,
          ).toString();
          if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
            method = 'GET';
            body = undefined;
          }
          continue;
        }

        if (response.status === 429) {
          throw new ScraperError('RATE_LIMITED', `Rate limited (HTTP 429)`, {
            provider: this.provider,
            url: currentUrl,
            status: 429,
            retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
          });
        }

        if (response.status === 404) {
          throw new ScraperError('NOT_FOUND', `Resource not found (HTTP 404)`, {
            provider: this.provider,
            url: currentUrl,
            status: 404,
          });
        }

        return response;
      }

      throw new ScraperError('UPSTREAM_ERROR', `Exceeded max redirects (${maxRedirects})`, {
        provider: this.provider,
        url: currentUrl,
      });
    } finally {
      cleanup();
    }
  }

  async fetchText(rawUrl: string, opts: ProviderHttpOptions = {}): Promise<string> {
    const response = await this.fetchResponse(rawUrl, opts);
    const text = await response.text();

    if (isCloudflareChallenge(response.status, response.headers, text.slice(0, 4096))) {
      throw new ScraperError(
        'CLOUDFLARE_CHALLENGE',
        `Cloudflare challenge encountered (HTTP ${response.status})`,
        { provider: this.provider, url: rawUrl, status: response.status },
      );
    }

    if (!response.ok) {
      throw new ScraperError(
        'UPSTREAM_ERROR',
        `Upstream returned HTTP ${response.status} ${response.statusText}`.trim(),
        { provider: this.provider, url: rawUrl, status: response.status },
      );
    }

    return text;
  }

  async fetchJson<T = unknown>(rawUrl: string, opts: ProviderHttpOptions = {}): Promise<T> {
    const text = await this.fetchText(rawUrl, {
      ...opts,
      headers: {
        Accept: 'application/json, text/plain, */*',
        ...(opts.headers ?? {}),
      },
    });

    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new ScraperError('PARSE_ERROR', `Failed to parse JSON response from ${rawUrl}`, {
        provider: this.provider,
        url: rawUrl,
        cause: error,
      });
    }
  }
}

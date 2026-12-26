import { isAllowedProviderUrl, type ProviderType } from '@manverse/core';
import { ScraperError, type ScrapeContext } from '../types.ts';
import { isChallengeText } from './challenge.ts';
import { statusError } from './status.ts';
import type { SiteCookie, SolvedPage } from './types.ts';

export interface ClearanceFetchOptions {
  method?: 'GET' | 'POST';
  body?: string;
  headers?: Record<string, string>;
  cookies?: SiteCookie[];
  referer: string;
}

/**
 * Fetch a provider page over HTTP. On a Cloudflare challenge, hand it to the
 * configured page solver, or else try the built-in browser clearance.
 */
export async function fetchTextWithClearance(
  ctx: ScrapeContext,
  provider: ProviderType,
  url: string,
  opts: ClearanceFetchOptions,
): Promise<string> {
  if (opts.cookies) {
    const domain = new URL(url).hostname;
    ctx.http.cookieJar.setCookies(opts.cookies.map((cookie) => ({ ...cookie, domain, path: '/' })));
  }

  const overHttp = () =>
    ctx.http.fetchText(url, { ...opts, signal: ctx.signal, timeoutMs: ctx.timeoutMs });

  try {
    return await overHttp();
  } catch (error) {
    if (!(error instanceof ScraperError) || error.code !== 'CLOUDFLARE_CHALLENGE') throw error;

    if (!ctx.solver) {
      await ctx.browser.harvestClearance(provider, url, ctx.http, ctx.signal);
      return overHttp();
    }

    // The solver is a browser: never send it anywhere but the provider's own hosts.
    if (!isAllowedProviderUrl(url, provider)) {
      throw new ScraperError('INVALID_URL', 'URL is not on an allowed provider host', { provider, url });
    }
    let page: SolvedPage;
    try {
      page = await ctx.solver.fetchPage(provider, {
        url,
        method: opts.method,
        body: opts.body,
        headers: opts.headers,
        cookies: opts.cookies,
        signal: ctx.signal,
      });
    } catch (solverError) {
      if (solverError instanceof ScraperError && solverError.code === 'BROWSER_UNAVAILABLE') {
        await ctx.browser.harvestClearance(provider, url, ctx.http, ctx.signal);
        return overHttp();
      }
      throw solverError;
    }
    if (!isAllowedProviderUrl(page.url, provider)) {
      throw new ScraperError('INVALID_URL', 'Page redirected to a host that is not allowed', {
        provider,
        url: page.url,
      });
    }
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(page.html)?.[1] ?? '';
    if (isChallengeText(title)) {
      throw new ScraperError('CLOUDFLARE_CHALLENGE', `${ctx.solver.id} returned the challenge page`, {
        provider,
        url,
      });
    }
    if (page.status >= 400) throw statusError(provider, page.status, url);
    return page.html;
  }
}

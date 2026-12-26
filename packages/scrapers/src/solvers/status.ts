import type { ProviderType } from '@manverse/core';
import { ScraperError } from '../types.ts';

/** The error for a provider response that is not a success. */
export function statusError(provider: ProviderType, status: number, url: string): ScraperError {
  const options = { provider, url, status };
  if (status === 404 || status === 410) {
    return new ScraperError('NOT_FOUND', `Resource not found (HTTP ${status})`, options);
  }
  if (status === 429) {
    return new ScraperError('RATE_LIMITED', `${provider} is rate limiting requests (HTTP 429)`, options);
  }
  // 520-527 are Cloudflare's codes for "the site's own server did not answer".
  const message =
    status >= 520 && status <= 527
      ? `${provider}'s server is not responding (HTTP ${status})`
      : `${provider} returned HTTP ${status}`;
  return new ScraperError('UPSTREAM_ERROR', message, options);
}

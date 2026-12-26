import { anilistConfig } from '../config/anilist.config.ts';
import { AniListAuthError, AniListError, AniListRateLimitError } from '../types.ts';

export interface RetryOptions {
  maxAttempts?: number;
  initialDelay?: number;
  maxDelay?: number;
  backoffMultiplier?: number;
}

/**
 * Retry transient failures with exponential backoff.
 * Skips auth errors and non-429 4xx client errors; honors Retry-After on 429s.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options?: RetryOptions,
): Promise<T> {
  const config = {
    ...anilistConfig.retry,
    ...options,
  };

  let lastError: Error | undefined;

  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      if (error instanceof AniListAuthError || lastError.name === 'AniListAuthError') {
        throw error;
      }

      if (
        error instanceof AniListError &&
        typeof error.statusCode === 'number' &&
        error.statusCode >= 400 &&
        error.statusCode < 500 &&
        error.statusCode !== 429
      ) {
        throw error;
      }

      if (attempt >= config.maxAttempts) {
        break;
      }

      let delay = Math.min(
        config.initialDelay * Math.pow(config.backoffMultiplier, attempt - 1),
        config.maxDelay,
      );

      if (error instanceof AniListRateLimitError && error.retryAfter && error.retryAfter > 0) {
        const ceiling = Math.max(config.maxDelay, 60_000);
        delay = Math.min(Math.max(config.initialDelay, error.retryAfter * 1000), ceiling);
      }

      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

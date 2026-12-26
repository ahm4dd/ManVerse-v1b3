import { AniListError } from '@manverse/anilist';
import { ScraperError } from '@manverse/scrapers';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError } from 'zod';
import type { HonoEnv } from '../types/api.ts';
import { jsonError } from '../utils/response.ts';
import { ValidationError } from '../utils/validation.ts';

function scraperCodeToStatus(error: ScraperError): number {
  if (error.status && error.status >= 400 && error.status < 600) {
    return error.status;
  }
  switch (error.code) {
    case 'INVALID_URL':
      return 400;
    case 'NOT_FOUND':
      return 404;
    case 'RATE_LIMITED':
      return 429;
    case 'UPSTREAM_TIMEOUT':
      return 504;
    case 'CLOUDFLARE_CHALLENGE':
    case 'BROWSER_UNAVAILABLE':
      return 503;
    case 'ABORTED':
      return 499;
    default:
      return 502;
  }
}

export function handleError(err: Error, c: Context<HonoEnv>) {
  if (err instanceof ValidationError) {
    return jsonError(
      c,
      {
        code: 'VALIDATION_ERROR',
        message: err.message,
        details: err.issues,
      },
      400,
    );
  }

  if (err instanceof ZodError) {
    return jsonError(
      c,
      {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: err.issues,
      },
      400,
    );
  }

  if (err instanceof HTTPException) {
    const status = err.status as ContentfulStatusCode;
    return jsonError(
      c,
      {
        code: status === 400 ? 'VALIDATION_ERROR' : `HTTP_${status}`,
        message: err.message || 'Request failed',
      },
      status,
    );
  }

  if (err instanceof SyntaxError && /json/i.test(err.message)) {
    return jsonError(
      c,
      {
        code: 'VALIDATION_ERROR',
        message: 'Invalid JSON body',
      },
      400,
    );
  }

  if (err instanceof ScraperError) {
    const status = scraperCodeToStatus(err);
    if (status === 429 || status === 503) {
      const retrySec = err.retryAfterMs ? Math.max(1, Math.ceil(err.retryAfterMs / 1000)) : 5;
      c.header('Retry-After', String(retrySec));
    }
    return jsonError(
      c,
      {
        code: err.code,
        message: err.message,
      },
      status as ContentfulStatusCode,
    );
  }

  if (err instanceof AniListError) {
    const status = (err.statusCode ?? 500) as ContentfulStatusCode;
    return jsonError(
      c,
      {
        code: err.code ?? 'ANILIST_ERROR',
        message: err.message || 'AniList request failed',
      },
      status,
    );
  }

  const requestId = c.get('requestId');
  console.error('[api:error]', {
    requestId,
    method: c.req.method,
    path: c.req.path,
    name: err.name,
    message: err.message,
    stack: err.stack,
  });

  // Never leak raw internal error messages on unexpected 500 responses.
  return jsonError(
    c,
    {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    },
    500,
  );
}

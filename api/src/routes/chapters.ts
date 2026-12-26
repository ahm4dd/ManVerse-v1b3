import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  ProviderMetadata,
  Providers,
  detectProviderFromUrl,
  isAllowedImageUrl,
  isAllowedProviderUrl,
  type ProviderType,
} from '@manverse/core';
import { ScraperError } from '@manverse/scrapers';
import { openApiHook } from '../openapi/hook.ts';
import { ApiErrorSchema, ApiSuccessUnknownSchema } from '../openapi/schemas.ts';
import { scraperLogger } from '../services/scraper-logger.ts';
import { ScraperService } from '../services/scraper-service.ts';
import type { HonoEnv } from '../types/api.ts';
import { jsonError, jsonSuccess } from '../utils/response.ts';
import { booleanQuerySchema } from '../utils/validation.ts';

const chapters = new OpenAPIHono<HonoEnv>({ defaultHook: openApiHook });
const scraper = new ScraperService();

const errorResponse = {
  description: 'Error',
  content: {
    'application/json': {
      schema: ApiErrorSchema,
    },
  },
};

const querySchema = z.object({
  provider: z.string().optional(),
  url: z.string().optional(),
  refresh: booleanQuerySchema.optional(),
});

const imageSchema = z.object({
  url: z.string().url(),
  referer: z.string().url().optional(),
});

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  try {
    return Buffer.from(`${normalized}${padding}`, 'base64').toString('utf-8');
  } catch {
    return '';
  }
}

function normalizeProvider(raw?: string, fallbackUrl?: string): ProviderType {
  if (raw) {
    const normalized = raw.toLowerCase();
    if (normalized.includes('mangafire')) return Providers.MangaFire;
    if (normalized.includes('mangagg')) return Providers.MangaGG;
    if (normalized.includes('toonily')) return Providers.Toonily;
    if (normalized.includes('asura')) return Providers.AsuraScans;
  }
  if (fallbackUrl) {
    const detected = detectProviderFromUrl(fallbackUrl);
    if (detected) return detected;
  }
  return Providers.AsuraScans;
}

const imageRoute = createRoute({
  method: 'get',
  path: '/image',
  tags: ['chapters'],
  request: {
    query: imageSchema,
  },
  responses: {
    200: {
      description: 'Streamed raster image content',
      content: {
        'image/*': {
          schema: z.string(),
        },
      },
    },
    default: errorResponse,
  },
});

const chapterRoute = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['chapters'],
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
    query: querySchema,
  },
  responses: {
    200: {
      description: 'Chapter pages',
      content: {
        'application/json': {
          schema: ApiSuccessUnknownSchema,
        },
      },
    },
    default: errorResponse,
  },
});

function recordScraperLog(
  requestId: string | undefined,
  provider: ProviderType,
  operation: 'chapter' | 'image',
  startedAtPerf: number,
  error?: unknown,
): void {
  const durationMs = Math.max(0, performance.now() - startedAtPerf);
  const ok = !error;
  if (operation === 'image' && ok && durationMs < 3000) {
    return;
  }
  const err = error as (Error & { code?: string; status?: number }) | undefined;
  const errorCode = err?.code || (err?.status ? `HTTP_${err.status}` : undefined);
  scraperLogger.record({
    requestId,
    provider,
    operation,
    ok,
    durationMs,
    errorCode,
    message: err?.message,
  });
}

chapters.openapi(imageRoute, async (c) => {
  const { url, referer } = c.req.valid('query');
  if (!isAllowedImageUrl(url)) {
    return jsonError(
      c,
      { code: 'INVALID_HOST', message: 'Image URL protocol or host is not allowed' },
      400,
    );
  }

  const provider = detectProviderFromUrl(url) ?? Providers.AsuraScans;
  const appliedReferer =
    referer && isAllowedProviderUrl(referer) ? referer : ProviderMetadata[provider].referer;
  const startedAtPerf = performance.now();

  try {
    const result = await scraper.fetchImageStream(url, provider, appliedReferer, {
      signal: c.req.raw.signal,
    });
    recordScraperLog(c.get('requestId'), provider, 'image', startedAtPerf);

    const headers = new Headers();
    headers.set('Content-Type', result.contentType);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    if (result.contentLength) {
      headers.set('Content-Length', result.contentLength);
    }

    return new Response(result.stream, { status: 200, headers });
  } catch (error) {
    recordScraperLog(c.get('requestId'), provider, 'image', startedAtPerf, error);
    const status =
      error instanceof ScraperError
        ? error.code === 'INVALID_URL'
          ? 400
          : error.code === 'UPSTREAM_TIMEOUT'
            ? 504
            : error.code === 'RATE_LIMITED'
              ? 429
              : 502
        : 502;
    return jsonError(
      c,
      {
        code: error instanceof ScraperError ? error.code : 'IMAGE_FETCH_FAILED',
        message: error instanceof Error ? error.message : 'Failed to fetch image',
      },
      status,
    );
  }
});

chapters.openapi(chapterRoute, async (c) => {
  const { id } = c.req.valid('param');
  const { provider, url, refresh } = c.req.valid('query');
  const targetUrl = (url?.trim() || decodeBase64Url(id).trim());

  if (!targetUrl) {
    return jsonError(c, { code: 'INVALID_URL', message: 'Missing chapter URL' }, 400);
  }

  const resolvedProvider = normalizeProvider(provider, targetUrl);
  if (!isAllowedProviderUrl(targetUrl, resolvedProvider)) {
    return jsonError(
      c,
      { code: 'INVALID_URL', message: 'Chapter URL protocol or host is not allowed' },
      400,
    );
  }

  const startedAtPerf = performance.now();
  try {
    const pages = await scraper.getChapterImages(targetUrl, resolvedProvider, {
      refresh: refresh === true,
      signal: c.req.raw.signal,
    });
    recordScraperLog(c.get('requestId'), resolvedProvider, 'chapter', startedAtPerf);
    return jsonSuccess(c, pages);
  } catch (error) {
    recordScraperLog(c.get('requestId'), resolvedProvider, 'chapter', startedAtPerf, error);
    throw error;
  }
});

export default chapters;

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { assertPathInsideDir } from '@manverse/core/paths';
import { Scalar } from '@scalar/hono-api-reference';
import { compress } from 'hono/compress';
import { randomUUID } from 'node:crypto';
import { existsSync, type Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync, gzipSync } from 'node:zlib';
import { corsMiddleware } from './middleware/cors.ts';
import { handleError } from './middleware/error.ts';
import { openApiHook } from './openapi/hook.ts';
import { createApiSuccessSchema } from './openapi/schemas.ts';
import anilistRoutes from './routes/anilist.ts';
import authRoutes from './routes/auth.ts';
import chaptersRoutes from './routes/chapters.ts';
import downloadsRoutes from './routes/downloads.ts';
import libraryRoutes from './routes/library.ts';
import mangaRoutes from './routes/manga.ts';
import notificationsRoutes from './routes/notifications.ts';
import perfRoutes from './routes/perf.ts';
import scraperRoutes from './routes/scraper.ts';
import syncRoutes from './routes/sync.ts';
import { perfMonitor } from './services/perf-monitor.ts';
import type { HonoEnv } from './types/api.ts';
import { jsonError, jsonSuccess } from './utils/response.ts';

export interface CreateAppOptions {
  serveUiDir?: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

const isLikelyDynamicSegment = (segment: string) => {
  if (!segment) return false;
  if (/^\d+$/.test(segment)) return true;
  if (/^[0-9a-fA-F-]{16,}$/.test(segment)) return true;
  if (/^[A-Za-z0-9_-]{24,}$/.test(segment)) return true;
  return false;
};

const normalizePerfPath = (rawPath: string) =>
  rawPath
    .split('/')
    .map((segment) => (isLikelyDynamicSegment(segment) ? ':id' : segment))
    .join('/');

function stripWin32VerbatimPrefix(raw: string): string {
  return raw.replace(/^\\\\\?\\(?!UNC\\)/i, '');
}

function resolveUiDir(options?: CreateAppOptions): string | null {
  if (options?.serveUiDir && options.serveUiDir.trim().length > 0) {
    return path.resolve(stripWin32VerbatimPrefix(options.serveUiDir.trim()));
  }
  const rawEnv = process.env.MANVERSE_UI_DIR?.trim();
  const raw = rawEnv ? stripWin32VerbatimPrefix(rawEnv) : '';
  if (process.env.MANVERSE_SERVE_UI === 'true' && raw) {
    const moduleDir = import.meta.dirname ?? process.cwd();
    const candidates = [path.resolve(raw)];
    if (!path.isAbsolute(raw)) {
      candidates.push(
        path.resolve(moduleDir, '../..', raw),
        path.resolve(process.cwd(), '..', raw),
      );
    }
    return candidates.find((dir) => existsSync(path.join(dir, 'index.html'))) ?? candidates[0];
  }
  return null;
}

function shouldExposeDocs(): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.ENABLE_API_DOCS === 'true';
}

async function statRegularFile(filePath: string): Promise<Stats | null> {
  try {
    const info = await stat(filePath);
    return info.isFile() ? info : null;
  } catch {
    // Missing or unreadable files are treated as non-existent.
    return null;
  }
}

function isBinaryMediaResponse(contentType: string | null): boolean {
  if (!contentType) return false;
  const normalized = contentType.split(';')[0].trim().toLowerCase();
  if (normalized === 'application/pdf') return true;
  return normalized.startsWith('image/') && normalized !== 'image/svg+xml';
}

function matchesIfNoneMatch(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const strongEtag = etag.replace(/^W\//, '');
  return headerValue
    .split(',')
    .map((part) => part.trim())
    .some((tag) => tag === '*' || tag === etag || tag === strongEtag || `W/${tag}` === etag);
}

const COMPRESS_THRESHOLD_BYTES = 1024;
const COMPRESSIBLE_CONTENT_TYPE_RE =
  /^\s*(?:text\/[a-z0-9.+-]+|application\/(?:javascript|x-javascript|json|manifest\+json|xml)|image\/svg\+xml)(?:\s*;|$)/i;
const NO_TRANSFORM_RE = /(?:^|,)\s*no-transform\s*(?:,|$)/i;

function supportsCompressionStream(): boolean {
  if (typeof globalThis.CompressionStream !== 'function') return false;
  try {
    new globalThis.CompressionStream('gzip');
    return true;
  } catch {
    return false;
  }
}

const compressMiddleware = compress();
const noopNext = async () => {};

async function compressResponseFallback(res: Response, acceptEncoding: string | undefined): Promise<Response> {
  if (
    !res.body ||
    res.headers.has('Content-Encoding') ||
    res.headers.has('Transfer-Encoding')
  ) {
    return res;
  }
  const cacheControl = res.headers.get('Cache-Control');
  if (cacheControl && NO_TRANSFORM_RE.test(cacheControl)) {
    return res;
  }
  const contentType = res.headers.get('Content-Type');
  if (!contentType || !COMPRESSIBLE_CONTENT_TYPE_RE.test(contentType)) {
    return res;
  }
  const declaredLength = res.headers.get('Content-Length');
  if (declaredLength && Number(declaredLength) < COMPRESS_THRESHOLD_BYTES) {
    return res;
  }
  const encoding = acceptEncoding?.includes('gzip')
    ? 'gzip'
    : acceptEncoding?.includes('deflate')
      ? 'deflate'
      : null;
  if (!encoding) return res;

  const raw = Buffer.from(await res.arrayBuffer());
  if (raw.byteLength < COMPRESS_THRESHOLD_BYTES) {
    return new Response(raw, {
      status: res.status,
      statusText: res.statusText,
      headers: new Headers(res.headers),
    });
  }
  const compressed = encoding === 'gzip' ? gzipSync(raw) : deflateSync(raw);
  const headers = new Headers(res.headers);
  headers.delete('Content-Length');
  headers.set('Content-Encoding', encoding);
  return new Response(compressed, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export function createApp(options?: CreateAppOptions): OpenAPIHono<HonoEnv> {
  const app = new OpenAPIHono<HonoEnv>({ defaultHook: openApiHook });
  const port = Number(process.env.PORT || 3001);

  app.use('*', async (c, next) => {
    c.set('requestId', randomUUID());
    await next();
  });

  app.use('*', corsMiddleware);

  app.use('*', async (c, next) => {
    if (c.req.path === '/api/chapters/image') {
      await next();
      return;
    }
    await next();
    if (!c.res || c.req.method === 'HEAD' || isBinaryMediaResponse(c.res.headers.get('Content-Type'))) {
      return;
    }
    if (supportsCompressionStream()) {
      await compressMiddleware(c, noopNext);
      return;
    }
    c.res = await compressResponseFallback(c.res, c.req.header('Accept-Encoding'));
  });

  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/perf')) {
      await next();
      return;
    }

    const startedAt = performance.now();
    let thrownError: unknown;
    try {
      await next();
    } catch (error) {
      thrownError = error;
      throw error;
    } finally {
      const statusCode = c.res?.status ?? (thrownError ? 500 : 200);
      const ok = !thrownError && statusCode < 500;
      const message = thrownError instanceof Error ? thrownError.message : undefined;
      perfMonitor.record({
        category: 'http',
        name: 'http.request',
        method: c.req.method,
        path: normalizePerfPath(c.req.path),
        requestId: c.get('requestId'),
        statusCode,
        ok,
        durationMs: performance.now() - startedAt,
        message,
      });
    }
  });

  const healthRoute = createRoute({
    method: 'get',
    path: '/health',
    tags: ['health'],
    responses: {
      200: {
        description: 'Service status',
        content: {
          'application/json': {
            schema: createApiSuccessSchema(
              z.object({
                status: z.string(),
              }),
            ),
          },
        },
      },
    },
  });

  app.openapi(healthRoute, (c) => jsonSuccess(c, { status: 'ok' }));

  if (shouldExposeDocs()) {
    app.openAPIRegistry.registerComponent('securitySchemes', 'BearerAuth', {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });

    app.get(
      '/api/docs',
      Scalar({
        pageTitle: 'ManVerse API',
        theme: 'deepSpace',
        url: '/api/openapi.json',
      }),
    );

    app.doc('/api/openapi.json', {
      openapi: '3.0.0',
      info: {
        title: 'ManVerse API',
        version: '2.1.3',
      },
      servers: [
        {
          url: `http://localhost:${port}`,
        },
      ],
    });
  }

  app.route('/api/auth', authRoutes);
  app.route('/api/manga', mangaRoutes);
  app.route('/api/library', libraryRoutes);
  app.route('/api/chapters', chaptersRoutes);
  app.route('/api/downloads', downloadsRoutes);
  app.route('/api/sync', syncRoutes);
  app.route('/api/anilist', anilistRoutes);
  app.route('/api/notifications', notificationsRoutes);
  app.route('/api/scraper', scraperRoutes);
  app.route('/api/perf', perfRoutes);

  const uiDir = resolveUiDir(options);
  if (uiDir) {
    app.get('*', async (c) => {
      if (c.req.path === '/api' || c.req.path.startsWith('/api/')) {
        return jsonError(c, { code: 'NOT_FOUND', message: 'Route not found' }, 404);
      }

      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(c.req.path);
      } catch {
        return jsonError(c, { code: 'BAD_REQUEST', message: 'Malformed URL path' }, 400);
      }

      if (decodedPath.includes('\0')) {
        return jsonError(c, { code: 'BAD_REQUEST', message: 'Invalid URL path' }, 400);
      }

      const relPath = decodedPath.replace(/^\/+/, '');
      let candidatePath: string | null = null;
      let candidateStat: Stats | null = null;

      if (relPath) {
        try {
          const resolved = assertPathInsideDir(uiDir, path.join(uiDir, relPath));
          const info = await statRegularFile(resolved);
          if (info) {
            candidatePath = resolved;
            candidateStat = info;
          }
        } catch {
          return jsonError(c, { code: 'FORBIDDEN', message: 'Path traversal denied' }, 403);
        }
      }

      let isIndexFallback = false;
      if (!candidatePath) {
        const indexPath = path.join(uiDir, 'index.html');
        const info = await statRegularFile(indexPath);
        if (info) {
          candidatePath = indexPath;
          candidateStat = info;
          isIndexFallback = true;
        }
      }

      if (!candidatePath || !candidateStat) {
        return jsonError(c, { code: 'NOT_FOUND', message: 'Static asset not found' }, 404);
      }

      const ext = path.extname(candidatePath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
      const isImmutableAsset = !isIndexFallback && decodedPath.startsWith('/assets/');
      const etag = `W/"${candidateStat.size}-${Math.trunc(candidateStat.mtimeMs)}"`;

      const headers = new Headers();
      headers.set('Content-Type', contentType);
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('ETag', etag);
      headers.set(
        'Cache-Control',
        isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
      );

      if (matchesIfNoneMatch(c.req.header('If-None-Match'), etag)) {
        return new Response(null, { status: 304, headers });
      }

      const body = await readFile(candidatePath);
      return new Response(body, { status: 200, headers });
    });
  }

  app.onError(handleError);

  return app;
}

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import {
  assertPathInsideDir,
  formatChapterFileNumber,
  sanitizeDisplayPathSegment,
} from '@manverse/core/paths';
import { getAuthSession, getProviderMangaById } from '@manverse/database';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { requireAuth } from '../middleware/auth.ts';
import { openApiHook } from '../openapi/hook.ts';
import {
  ApiErrorSchema,
  DownloadJobResponseSchema,
  DownloadQueueResponseSchema,
  createApiSuccessSchema,
} from '../openapi/schemas.ts';
import { DownloadService } from '../services/download-service.ts';
import type { HonoEnv } from '../types/api.ts';
import { getJwtSecret, verifySessionJwt } from '../utils/jwt.ts';
import { jsonError, jsonSuccess } from '../utils/response.ts';
import { resolveUserKey } from '../utils/user-key.ts';
import { positiveIntParamSchema, providerEnumSchema } from '../utils/validation.ts';

const downloads = new OpenAPIHono<HonoEnv>({ defaultHook: openApiHook });
const downloadService = DownloadService.getInstance();

const TICKET_TTL_MS = 60_000;
const MAX_DOWNLOAD_TICKETS = 2000;

interface DownloadTicketEntry {
  allowedIds: Set<string>;
  userId: string;
  expiresAt: number;
}

const downloadTickets = new Map<string, DownloadTicketEntry>();

function hashTicket(rawTicket: string): string {
  return createHash('sha256').update(rawTicket).digest('hex');
}

function pruneExpiredTickets(now = Date.now()): void {
  for (const [key, entry] of downloadTickets.entries()) {
    if (entry.expiresAt <= now) {
      downloadTickets.delete(key);
    }
  }
}

function mintDownloadTicket(
  allowedIds: string[],
  userId: string,
): { ticket: string; expiresAt: number } {
  const now = Date.now();
  pruneExpiredTickets(now);
  while (downloadTickets.size >= MAX_DOWNLOAD_TICKETS) {
    const oldestKey = downloadTickets.keys().next().value;
    if (!oldestKey) break;
    downloadTickets.delete(oldestKey);
  }

  const ticket = randomBytes(32).toString('base64url');
  const expiresAt = now + TICKET_TTL_MS;
  downloadTickets.set(hashTicket(ticket), {
    allowedIds: new Set(allowedIds),
    userId,
    expiresAt,
  });
  return { ticket, expiresAt };
}

function verifyDownloadTicket(rawTicket: string, requestedId: string): DownloadTicketEntry | null {
  const key = hashTicket(rawTicket);
  const entry = downloadTickets.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    downloadTickets.delete(key);
    return null;
  }
  if (!entry.allowedIds.has(requestedId)) {
    return null;
  }
  return entry;
}

function isInternalDesktopCaller(headerValue: string | undefined): boolean {
  const expected = process.env.MANVERSE_INTERNAL_TOKEN?.trim();
  const provided = headerValue?.trim();
  if (!expected || !provided) return false;
  const bufA = Buffer.from(expected, 'utf8');
  const bufB = Buffer.from(provided, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function resolveBearerUserKey(authHeader: string | undefined): Promise<string | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  const payload = await verifySessionJwt(token);
  const session = getAuthSession(payload.sid, getJwtSecret());
  if (!session) {
    throw new Error('Session expired or revoked');
  }
  return resolveUserKey({
    id: session.anilistUserId,
    username: payload.username,
    isGuest: session.isGuest,
    guestId: payload.guestId,
    sid: session.id,
  });
}

async function authenticateDownloadAccess(
  authHeader: string | undefined,
  ticketQuery: string | undefined,
  requestedId: string,
): Promise<{ userKey: string; viaTicket?: string } | { status: 401; code: string; message: string }> {
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const userKey = await resolveBearerUserKey(authHeader);
      if (userKey) {
        return { userKey };
      }
    } catch {
      return { status: 401, code: 'INVALID_TOKEN', message: 'Token verification failed' };
    }
  }

  const trimmedTicket = ticketQuery?.trim();
  if (trimmedTicket) {
    const entry = verifyDownloadTicket(trimmedTicket, requestedId);
    if (!entry) {
      return { status: 401, code: 'INVALID_TICKET', message: 'Download ticket is invalid or expired' };
    }
    return { userKey: entry.userId, viaTicket: trimmedTicket };
  }

  return { status: 401, code: 'AUTH_REQUIRED', message: 'Authorization or download ticket required' };
}

function buildContentDisposition(
  disposition: 'inline' | 'attachment',
  seriesTitle: string | undefined,
  chapterNumber: string | undefined,
  fallbackFilePath: string,
): string {
  const displayName =
    seriesTitle && chapterNumber
      ? `${sanitizeDisplayPathSegment(seriesTitle, 100)} - Chapter ${formatChapterFileNumber(chapterNumber)}.pdf`
      : path.basename(fallbackFilePath) || 'chapter.pdf';

  const asciiFallback = displayName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\r\n\\/;]/g, '_');
  const rfc5987 = encodeURIComponent(displayName).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${rfc5987}`;
}

function sniffImageContentType(filePath: string): string {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    if (bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      bytesRead >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      return 'image/png';
    }
    if (
      bytesRead >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP'
    ) {
      return 'image/webp';
    }
    if (bytesRead >= 4 && buf.toString('ascii', 0, 3) === 'GIF') {
      return 'image/gif';
    }
  } finally {
    fs.closeSync(fd);
  }

  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

function isImageFilename(name: string): boolean {
  return /\.(jpe?g|png|webp|gif)$/i.test(name);
}

async function listSortedPageFiles(pagesDir: string): Promise<string[]> {
  if (!fs.existsSync(pagesDir)) return [];
  const entries = await readdir(pagesDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && isImageFilename(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function countSortedPageFilesSync(pagesDir: string | null): number {
  if (!pagesDir || !fs.existsSync(pagesDir)) return 0;
  try {
    const safePages = assertPathInsideDir(downloadService.getDownloadsRoot(), pagesDir);
    const entries = fs.readdirSync(safePages, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile() && isImageFilename(entry.name)).length;
  } catch {
    return 0;
  }
}

function parseChapterTitleMap(chaptersJson: string | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!chaptersJson) return map;
  try {
    const parsed = JSON.parse(chaptersJson);
    if (!Array.isArray(parsed)) return map;
    for (const item of parsed) {
      const num = item?.chapterNumber ?? item?.number;
      const title = item?.chapterTitle ?? item?.title;
      if (typeof num === 'string' && typeof title === 'string' && title.trim()) {
        map.set(num, title.trim());
      }
    }
  } catch {
    // Ignore malformed chapters JSON.
  }
  return map;
}

function resolveDownloadTarget(id: string, userKey: string) {
  const job = downloadService.getJob(id, userKey);
  let record = job?.downloadId
    ? downloadService.getDownloadedChapterById(job.downloadId)
    : /^\d+$/.test(id)
      ? downloadService.getDownloadedChapterById(Number(id))
      : null;

  if (record && record.user_id !== userKey) {
    record = null;
  }

  return { job, record };
}

const errorResponse = {
  description: 'Error',
  content: {
    'application/json': {
      schema: ApiErrorSchema,
    },
  },
};

const LibraryResponseSchema = createApiSuccessSchema(
  z.object({
    items: z.array(
      z.object({
        providerMangaId: z.number(),
        provider: z.string(),
        providerSeriesId: z.string(),
        title: z.string(),
        image: z.string().nullable(),
        anilistId: z.number().nullable(),
        chapterCount: z.number(),
        totalSizeBytes: z.number(),
        latestDownloadedAt: z.number().nullable(),
        hasCover: z.boolean(),
      }),
    ),
  }),
);

const SeriesDetailsResponseSchema = createApiSuccessSchema(
  z.object({
    providerMangaId: z.number(),
    provider: z.string(),
    providerSeriesId: z.string(),
    title: z.string(),
    image: z.string().nullable(),
    hasCover: z.boolean(),
    chapters: z.array(
      z.object({
        id: z.number(),
        providerMangaId: z.number(),
        chapterNumber: z.string(),
        chapterTitle: z.string().nullable(),
        fileName: z.string(),
        relativePath: z.string(),
        fileSizeBytes: z.number(),
        totalPages: z.number(),
        downloadedAt: z.number(),
        hasLocalPages: z.boolean(),
        filePath: z.string().optional(),
      }),
    ),
  }),
);

const TicketResponseSchema = createApiSuccessSchema(
  z.object({
    ticket: z.string(),
    expiresAt: z.number(),
  }),
);

const LocalPagesResponseSchema = createApiSuccessSchema(
  z.object({
    downloadId: z.number(),
    chapterNumber: z.string(),
    chapterTitle: z.string().nullable(),
    pages: z.array(
      z.object({
        pageNumber: z.number(),
        url: z.string(),
      }),
    ),
  }),
);

const DeleteChapterResponseSchema = createApiSuccessSchema(
  z.object({
    deleted: z.boolean(),
    id: z.number(),
  }),
);

const DeleteSeriesResponseSchema = createApiSuccessSchema(
  z.object({
    deleted: z.boolean(),
    deletedChapters: z.number(),
  }),
);

const queueSchema = z.object({
  provider: providerEnumSchema.optional(),
  providerSeriesId: z.string().min(1).max(500),
  chapterId: z.string().max(1000).optional(),
  chapterUrl: z.string().url().max(1000).optional(),
  chapterNumber: z.string().min(1).max(64),
  chapterTitle: z.string().max(300).optional(),
  seriesTitle: z.string().max(300).optional(),
  seriesImage: z.string().max(1000).optional(),
  seriesStatus: z.string().max(64).optional(),
  seriesRating: z.string().max(32).optional(),
  seriesChapters: z.string().max(64).optional(),
  force: z.boolean().optional(),
  seriesBudgetMb: z.number().min(10).max(100_000).optional(),
});

const queueRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  request: {
    body: {
      content: {
        'application/json': {
          schema: queueSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Download queued',
      content: {
        'application/json': {
          schema: DownloadJobResponseSchema,
        },
      },
    },
    default: errorResponse,
  },
});

downloads.openapi(queueRoute, async (c) => {
  const body = c.req.valid('json');
  const userKey = resolveUserKey(c.get('auth'));

  try {
    const job = await downloadService.enqueue({
      ...body,
      userId: userKey,
    });
    return jsonSuccess(c, job);
  } catch (error) {
    return jsonError(
      c,
      {
        code: 'DOWNLOAD_QUEUE_FAILED',
        message: error instanceof Error ? error.message : 'Failed to queue download',
      },
      400,
    );
  }
});

const listRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  responses: {
    200: {
      description: 'Download jobs list',
      content: {
        'application/json': {
          schema: DownloadQueueResponseSchema,
        },
      },
    },
    default: errorResponse,
  },
});

downloads.openapi(listRoute, (c) => {
  const userKey = resolveUserKey(c.get('auth'));
  const jobs = downloadService.listJobs(userKey);
  return jsonSuccess(c, { jobs });
});

const offlineLibraryRoute = createRoute({
  method: 'get',
  path: '/library',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  responses: {
    200: {
      description: 'Offline library summary',
      content: {
        'application/json': {
          schema: LibraryResponseSchema,
        },
      },
    },
    default: errorResponse,
  },
});

downloads.openapi(offlineLibraryRoute, (c) => {
  const userKey = resolveUserKey(c.get('auth'));
  const items = downloadService.listDownloadedSeries(userKey);
  return jsonSuccess(c, { items });
});

const offlineChaptersRoute = createRoute({
  method: 'get',
  path: '/series/{providerMangaId}',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({
      providerMangaId: positiveIntParamSchema,
    }),
  },
  responses: {
    200: {
      description: 'Downloaded chapters for series',
      content: {
        'application/json': {
          schema: SeriesDetailsResponseSchema,
        },
      },
    },
    404: errorResponse,
    default: errorResponse,
  },
});

downloads.openapi(offlineChaptersRoute, (c) => {
  const { providerMangaId } = c.req.valid('param');
  const userKey = resolveUserKey(c.get('auth'));
  const providerManga = getProviderMangaById(providerMangaId);
  if (!providerManga) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Series not found' }, 404);
  }

  const downloadsRoot = downloadService.getDownloadsRoot();
  const titleMap = parseChapterTitleMap(providerManga.chapters);
  const includeHostPath = isInternalDesktopCaller(c.req.header('x-manverse-token'));
  const records = downloadService.listDownloadedChapters(providerMangaId, userKey);

  const chapters = records.map((chapter) => {
    const safeFilePath = assertPathInsideDir(downloadsRoot, chapter.file_path);
    const relativePath = path.relative(downloadsRoot, safeFilePath).split(path.sep).join('/');
    const totalPages = countSortedPageFilesSync(chapter.pages_dir);
    return {
      id: chapter.id,
      providerMangaId: chapter.provider_manga_id,
      chapterNumber: chapter.chapter_number,
      chapterTitle: titleMap.get(chapter.chapter_number) ?? null,
      fileName: path.basename(safeFilePath),
      relativePath,
      fileSizeBytes: chapter.file_size ?? 0,
      totalPages,
      downloadedAt: chapter.downloaded_at,
      hasLocalPages: totalPages > 0,
      ...(includeHostPath ? { filePath: safeFilePath } : {}),
    };
  });

  const coverPath = downloadService.getSeriesCoverPath(providerMangaId, userKey);

  return jsonSuccess(c, {
    providerMangaId: providerManga.id,
    provider: providerManga.provider,
    providerSeriesId: providerManga.provider_id,
    title: providerManga.title,
    image: providerManga.image ?? null,
    hasCover: Boolean(coverPath),
    chapters,
  });
});

const seriesCoverRoute = createRoute({
  method: 'get',
  path: '/series/{providerMangaId}/cover',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({
      providerMangaId: positiveIntParamSchema,
    }),
  },
  responses: {
    200: {
      description: 'Series cover image',
      content: { 'image/*': { schema: z.string() } },
    },
    404: errorResponse,
    default: errorResponse,
  },
});

downloads.openapi(seriesCoverRoute, (c) => {
  const { providerMangaId } = c.req.valid('param');
  const userKey = resolveUserKey(c.get('auth'));
  const coverPath = downloadService.getSeriesCoverPath(providerMangaId, userKey);

  if (!coverPath) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Series cover not found' }, 404);
  }

  let safeCoverPath: string;
  try {
    safeCoverPath = assertPathInsideDir(downloadService.getDownloadsRoot(), coverPath);
  } catch {
    return jsonError(c, { code: 'FORBIDDEN', message: 'Access denied' }, 403);
  }

  const stat = fs.statSync(safeCoverPath);
  const headers = new Headers();
  headers.set('Content-Type', sniffImageContentType(safeCoverPath));
  headers.set('Content-Length', String(stat.size));
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', 'private, max-age=3600');

  const stream = Readable.toWeb(fs.createReadStream(safeCoverPath)) as ReadableStream<Uint8Array>;
  return new Response(stream, { status: 200, headers });
});

const deleteSeriesRoute = createRoute({
  method: 'delete',
  path: '/series/{providerMangaId}',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({
      providerMangaId: positiveIntParamSchema,
    }),
  },
  responses: {
    200: {
      description: 'Series downloads deleted',
      content: {
        'application/json': {
          schema: DeleteSeriesResponseSchema,
        },
      },
    },
    404: errorResponse,
    default: errorResponse,
  },
});

downloads.openapi(deleteSeriesRoute, async (c) => {
  const { providerMangaId } = c.req.valid('param');
  const userKey = resolveUserKey(c.get('auth'));
  const deletedChapters = await downloadService.deleteSeries(providerMangaId, userKey);
  if (deletedChapters === 0) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'No downloaded chapters found for series' }, 404);
  }
  return jsonSuccess(c, { deleted: true, deletedChapters });
});

const deleteChapterRoute = createRoute({
  method: 'delete',
  path: '/chapters/{id}',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({
      id: positiveIntParamSchema,
    }),
  },
  responses: {
    200: {
      description: 'Downloaded chapter deleted',
      content: {
        'application/json': {
          schema: DeleteChapterResponseSchema,
        },
      },
    },
    404: errorResponse,
    default: errorResponse,
  },
});

downloads.openapi(deleteChapterRoute, async (c) => {
  const { id } = c.req.valid('param');
  const userKey = resolveUserKey(c.get('auth'));
  const deleted = await downloadService.deleteChapter(id, userKey);
  if (!deleted) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Downloaded chapter not found' }, 404);
  }
  return jsonSuccess(c, { deleted: true, id: deleted.id });
});

const ticketRoute = createRoute({
  method: 'post',
  path: '/{id}/ticket',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({ id: z.string().min(1) }),
  },
  responses: {
    200: {
      description: 'Short-lived download access ticket',
      content: {
        'application/json': {
          schema: TicketResponseSchema,
        },
      },
    },
    404: errorResponse,
    default: errorResponse,
  },
});

downloads.openapi(ticketRoute, (c) => {
  const { id } = c.req.valid('param');
  const userKey = resolveUserKey(c.get('auth'));
  const { job, record } = resolveDownloadTarget(id, userKey);
  const rawPath = job?.filePath ?? record?.file_path;

  if (!rawPath || !fs.existsSync(rawPath)) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Download file not found' }, 404);
  }

  const allowedIds = [id];
  if (record?.id !== undefined) {
    allowedIds.push(String(record.id));
  }
  if (job?.id) {
    allowedIds.push(job.id);
  }

  const { ticket, expiresAt } = mintDownloadTicket(allowedIds, userKey);
  return jsonSuccess(c, { ticket, expiresAt });
});

const fileRoute = createRoute({
  method: 'get',
  path: '/{id}/file',
  tags: ['downloads'],
  request: {
    params: z.object({ id: z.string().min(1) }),
    query: z.object({
      ticket: z.string().optional(),
      download: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: 'Download PDF file',
      content: { 'application/pdf': { schema: z.string() } },
    },
    206: {
      description: 'Partial PDF file content',
      content: { 'application/pdf': { schema: z.string() } },
    },
    401: errorResponse,
    404: errorResponse,
    default: errorResponse,
  },
});

downloads.openapi(fileRoute, async (c) => {
  const { id } = c.req.valid('param');
  const { ticket, download } = c.req.valid('query');
  const authResult = await authenticateDownloadAccess(c.req.header('Authorization'), ticket, id);
  if ('status' in authResult) {
    return jsonError(c, { code: authResult.code, message: authResult.message }, authResult.status);
  }

  const userKey = authResult.userKey;
  const { job, record } = resolveDownloadTarget(id, userKey);
  const rawPath = job?.filePath ?? record?.file_path;
  if (!rawPath || !fs.existsSync(rawPath)) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Download file not found' }, 404);
  }

  let filePath: string;
  try {
    filePath = assertPathInsideDir(downloadService.getDownloadsRoot(), rawPath);
  } catch {
    return jsonError(c, { code: 'FORBIDDEN', message: 'Access denied' }, 403);
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Download file not found' }, 404);
  }
  if (!stat.isFile()) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Download file not found' }, 404);
  }

  const totalSize = stat.size;
  const providerManga = record?.provider_manga_id
    ? getProviderMangaById(record.provider_manga_id)
    : null;
  const seriesTitle = providerManga?.title ?? job?.seriesTitle;
  const chapterNumber = record?.chapter_number ?? job?.chapterNumber;
  const isAttachment = download === '1' || download === 'true';

  const headers = new Headers();
  headers.set('Content-Type', 'application/pdf');
  headers.set(
    'Content-Disposition',
    buildContentDisposition(
      isAttachment ? 'attachment' : 'inline',
      seriesTitle,
      chapterNumber,
      filePath,
    ),
  );
  headers.set('Accept-Ranges', 'bytes');
  headers.set('X-Content-Type-Options', 'nosniff');

  const rangeHeader = c.req.header('range');
  if (rangeHeader) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (!match[1] && !match[2]) || totalSize === 0) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` },
      });
    }

    let start: number;
    let end: number;
    if (!match[1] && match[2]) {
      const suffixLength = Number.parseInt(match[2], 10);
      if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${totalSize}` },
        });
      }
      start = Math.max(0, totalSize - suffixLength);
      end = totalSize - 1;
    } else {
      start = Number.parseInt(match[1], 10);
      end = match[2] ? Math.min(totalSize - 1, Number.parseInt(match[2], 10)) : totalSize - 1;
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start > end ||
      start >= totalSize
    ) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` },
      });
    }

    headers.set('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    headers.set('Content-Length', String(end - start + 1));
    const stream = Readable.toWeb(
      fs.createReadStream(filePath, { start, end }),
    ) as ReadableStream<Uint8Array>;
    return new Response(stream, { status: 206, headers });
  }

  headers.set('Content-Length', String(totalSize));
  const stream = Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream<Uint8Array>;
  return new Response(stream, { status: 200, headers });
});

const pagesRoute = createRoute({
  method: 'get',
  path: '/{id}/pages',
  tags: ['downloads'],
  request: {
    params: z.object({ id: z.string().min(1) }),
    query: z.object({ ticket: z.string().optional() }),
  },
  responses: {
    200: {
      description: 'Local page list for offline reading',
      content: {
        'application/json': {
          schema: LocalPagesResponseSchema,
        },
      },
    },
    401: errorResponse,
    404: errorResponse,
    default: errorResponse,
  },
});

downloads.openapi(pagesRoute, async (c) => {
  const { id } = c.req.valid('param');
  const { ticket } = c.req.valid('query');
  const authResult = await authenticateDownloadAccess(c.req.header('Authorization'), ticket, id);
  if ('status' in authResult) {
    return jsonError(c, { code: authResult.code, message: authResult.message }, authResult.status);
  }

  const userKey = authResult.userKey;
  const { job, record } = resolveDownloadTarget(id, userKey);
  if (!record) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Downloaded chapter not found' }, 404);
  }

  const providerManga = getProviderMangaById(record.provider_manga_id);
  const titleMap = parseChapterTitleMap(providerManga?.chapters);
  const chapterTitle = titleMap.get(record.chapter_number) ?? job?.chapterTitle ?? null;

  if (!record.pages_dir) {
    return jsonSuccess(c, {
      downloadId: record.id,
      chapterNumber: record.chapter_number,
      chapterTitle,
      pages: [],
    });
  }

  let safePagesDir: string;
  try {
    safePagesDir = assertPathInsideDir(downloadService.getDownloadsRoot(), record.pages_dir);
  } catch {
    return jsonError(c, { code: 'FORBIDDEN', message: 'Access denied' }, 403);
  }

  const files = await listSortedPageFiles(safePagesDir);
  const pageTicket =
    authResult.viaTicket ??
    mintDownloadTicket(
      [id, String(record.id), ...(job?.id ? [job.id] : [])],
      userKey,
    ).ticket;

  const pages = files.map((_file, index) => ({
    pageNumber: index + 1,
    url: `/api/downloads/${record.id}/pages/${index}?ticket=${encodeURIComponent(pageTicket)}`,
  }));

  return jsonSuccess(c, {
    downloadId: record.id,
    chapterNumber: record.chapter_number,
    chapterTitle,
    pages,
  });
});

const pageImageRoute = createRoute({
  method: 'get',
  path: '/{id}/pages/{pageIndex}',
  tags: ['downloads'],
  request: {
    params: z.object({
      id: z.string().min(1),
      pageIndex: z.string().regex(/^\d+$/, 'Page index must be a non-negative integer'),
    }),
    query: z.object({ ticket: z.string().optional() }),
  },
  responses: {
    200: {
      description: 'Local page image stream',
      content: { 'image/*': { schema: z.string() } },
    },
    401: errorResponse,
    404: errorResponse,
    default: errorResponse,
  },
});

downloads.openapi(pageImageRoute, async (c) => {
  const { id, pageIndex } = c.req.valid('param');
  const { ticket } = c.req.valid('query');
  const authResult = await authenticateDownloadAccess(c.req.header('Authorization'), ticket, id);
  if ('status' in authResult) {
    return jsonError(c, { code: authResult.code, message: authResult.message }, authResult.status);
  }

  const userKey = authResult.userKey;
  const { record } = resolveDownloadTarget(id, userKey);
  if (!record?.pages_dir) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Local pages not available' }, 404);
  }

  let safePagesDir: string;
  try {
    safePagesDir = assertPathInsideDir(downloadService.getDownloadsRoot(), record.pages_dir);
  } catch {
    return jsonError(c, { code: 'FORBIDDEN', message: 'Access denied' }, 403);
  }

  const files = await listSortedPageFiles(safePagesDir);
  const idx = Number.parseInt(pageIndex, 10);
  const targetFile = files[idx];
  if (!targetFile) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Page not found' }, 404);
  }

  let safePagePath: string;
  try {
    safePagePath = assertPathInsideDir(
      downloadService.getDownloadsRoot(),
      path.join(safePagesDir, targetFile),
    );
  } catch {
    return jsonError(c, { code: 'FORBIDDEN', message: 'Access denied' }, 403);
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(safePagePath);
  } catch {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Page file not found' }, 404);
  }
  if (!stat.isFile()) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Page file not found' }, 404);
  }

  const headers = new Headers();
  headers.set('Content-Type', sniffImageContentType(safePagePath));
  headers.set('Content-Length', String(stat.size));
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', 'private, max-age=3600');

  const stream = Readable.toWeb(fs.createReadStream(safePagePath)) as ReadableStream<Uint8Array>;
  return new Response(stream, { status: 200, headers });
});

const cancelRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({ id: z.string().min(1) }),
  },
  responses: {
    200: {
      description: 'Download canceled',
      content: {
        'application/json': {
          schema: DownloadJobResponseSchema,
        },
      },
    },
    default: errorResponse,
  },
});

downloads.openapi(cancelRoute, (c) => {
  const { id } = c.req.valid('param');
  const userKey = resolveUserKey(c.get('auth'));
  const job = downloadService.cancel(id, userKey);
  if (!job) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Download job not found' }, 404);
  }
  return jsonSuccess(c, job);
});

const statusRoute = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['downloads'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({ id: z.string().min(1) }),
  },
  responses: {
    200: {
      description: 'Download status',
      content: {
        'application/json': {
          schema: DownloadJobResponseSchema,
        },
      },
    },
    default: errorResponse,
  },
});

downloads.openapi(statusRoute, (c) => {
  const { id } = c.req.valid('param');
  const userKey = resolveUserKey(c.get('auth'));
  const job = downloadService.getJob(id, userKey);
  if (!job) {
    return jsonError(c, { code: 'NOT_FOUND', message: 'Download job not found' }, 404);
  }
  return jsonSuccess(c, job);
});

export default downloads;

import { Providers } from '@manverse/core';
import {
  closeDatabase,
  setActiveMapping,
  upsertAnilistManga,
  upsertProviderManga,
} from '@manverse/database';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, unlink } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createTinyPng(width = 2, height = 2): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rawRows = Buffer.alloc((width * 3 + 1) * height, 128);
  for (let y = 0; y < height; y += 1) {
    rawRows[y * (width * 3 + 1)] = 0;
  }
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(rawRows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const TINY_PNG = createTinyPng(2, 2);
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx4BBQUFBwYHDggIDh4UERQeHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHv/AABEIAAIABAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APc6AP8A/9k=',
  'base64',
);
const TINY_WEBP = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');

let tempDir = '';
let downloadsRoot = '';
let server: http.Server;
let httpBaseUrl = '';
let flakyCount = 0;
let slowGate: (() => void) | null = null;
let originalFetch: typeof globalThis.fetch;

let app: ReturnType<(typeof import('./index.ts'))['createApp']>;
let DownloadService: (typeof import('./services/download-service.ts'))['DownloadService'];
let ScraperService: (typeof import('./services/scraper-service.ts'))['ScraperService'];

async function readJson<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function createGuestToken(): Promise<string> {
  const res = await app.request('/api/auth/guest', { method: 'POST' });
  assert.equal(res.status, 200);
  return (await readJson<{ data: { token: string } }>(res)).data.token;
}

async function waitForJobTerminal(
  jobId: string,
  token: string,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await app.request(`/api/downloads/${jobId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const body = await readJson<{ data: Record<string, unknown> }>(res);
    const status = body.data.status;
    if (status === 'completed' || status === 'failed' || status === 'canceled') {
      return body.data;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for download job ${jobId}`);
}

describe('Workstream 2 Download Pipeline E2E', () => {
  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'manverse-ws2-e2e-'));
    downloadsRoot = path.join(tempDir, 'downloads');

    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'test-jwt-secret-ws2-must-be-at-least-32-chars';
    process.env.MANVERSE_DB_PATH = path.join(tempDir, 'data.db');
    process.env.MANVERSE_CONFIG_DIR = path.join(tempDir, 'config');
    process.env.MANVERSE_LOG_DIR = path.join(tempDir, 'logs');
    process.env.MANVERSE_DOWNLOAD_PATH = downloadsRoot;
    process.env.DOWNLOAD_JOB_INTERVAL_MS = '0';
    process.env.MANVERSE_SOLVER = 'none';

    server = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/comics/solo-leveling') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <html>
            <head>
              <script type="application/ld+json">${JSON.stringify({
                '@context': 'https://schema.org',
                '@type': 'ComicSeries',
                name: 'Solo Leveling',
                description: 'Arise',
                image: 'https://gg.asuracomic.net/img/cover.jpg',
                genre: ['Action'],
              })}</script>
            </head>
            <body>
              <h1>Solo Leveling</h1>
              <a href="/comics/solo-leveling/chapter/1"><span>Chapter 1</span><span>Today</span></a>
              <a href="/comics/solo-leveling/chapter/2"><span>Chapter 2</span><span>Today</span></a>
            </body>
          </html>
        `);
        return;
      }

      if (reqUrl.pathname === '/comics/solo-leveling/chapter/1') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <html><body>
            <main>
              <img alt="Page 1" src="https://gg.asuracomic.net/chapters/page-1.png" />
              <img alt="Page 2" src="https://gg.asuracomic.net/chapters/page-2.jpg" />
              <img alt="Page 3" src="https://gg.asuracomic.net/chapters/page-3.webp" />
              <img alt="Page 4" src="https://gg.asuracomic.net/chapters/flaky.png" />
            </main>
          </body></html>
        `);
        return;
      }

      if (reqUrl.pathname === '/comics/solo-leveling/chapter/2') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <html><body>
            <main>
              <img alt="Page 1" src="https://gg.asuracomic.net/chapters/page-1.png" />
            </main>
          </body></html>
        `);
        return;
      }

      if (reqUrl.pathname === '/comics/solo-leveling/chapter/slow') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <html><body>
            <main>
              <img alt="Page 1" src="https://gg.asuracomic.net/chapters/slow.png" />
            </main>
          </body></html>
        `);
        return;
      }

      if (reqUrl.pathname === '/chapters/page-1.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(TINY_PNG);
        return;
      }

      if (reqUrl.pathname === '/chapters/page-2.jpg' || reqUrl.pathname === '/img/cover.jpg') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(TINY_JPEG);
        return;
      }

      if (reqUrl.pathname === '/chapters/page-3.webp') {
        res.writeHead(200, { 'Content-Type': 'image/webp' });
        res.end(TINY_WEBP);
        return;
      }

      if (reqUrl.pathname === '/chapters/flaky.png') {
        flakyCount += 1;
        if (flakyCount === 1) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('transient failure');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(TINY_PNG);
        return;
      }

      if (reqUrl.pathname === '/chapters/slow.png') {
        await new Promise<void>((resolve) => {
          slowGate = resolve;
          req.on('close', resolve);
        });
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(TINY_PNG);
        }
        return;
      }

      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    httpBaseUrl = `http://127.0.0.1:${addr.port}`;

    originalFetch = globalThis.fetch;
    globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(rawUrl);
      if (parsed.hostname === 'asuracomic.net' || parsed.hostname === 'gg.asuracomic.net') {
        return originalFetch(`${httpBaseUrl}${parsed.pathname}${parsed.search}`, init);
      }
      return originalFetch(input, init);
    };

    const indexMod = await import('./index.ts');
    const downloadMod = await import('./services/download-service.ts');
    const scraperMod = await import('./services/scraper-service.ts');

    app = indexMod.createApp();
    DownloadService = downloadMod.DownloadService;
    ScraperService = scraperMod.ScraperService;
  });

  after(async () => {
    slowGate?.();
    DownloadService?.getInstance().shutdown();
    await ScraperService?.shutdown();
    closeDatabase();
    if (originalFetch) {
      globalThis.fetch = originalFetch;
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('returns providerMangaId and providerId from GET /api/manga/:id/chapters on live and DB fallback', async () => {
    ScraperService.clearCache();
    upsertAnilistManga({ id: 50001, title_romaji: 'Solo Leveling' });
    const seriesUrl = 'https://asuracomic.net/comics/solo-leveling';

    const liveRes = await app.request(
      `/api/manga/50001/chapters?provider=AsuraScans&providerId=${encodeURIComponent(seriesUrl)}&refresh=true`,
    );
    assert.equal(liveRes.status, 200);
    const liveBody = await readJson<{
      data: { providerMangaId: number | null; providerId: string; chapters: unknown[] };
    }>(liveRes);
    assert.equal(typeof liveBody.data.providerMangaId, 'number');
    assert.equal(liveBody.data.providerId, seriesUrl);
    assert.equal(liveBody.data.chapters.length, 2);

    // Link AniList mapping so library items also expose anilistId.
    setActiveMapping(50001, Providers.AsuraScans, liveBody.data.providerMangaId as number, 'manual');

    // Force upstream failure -> non-empty DB fallback also returns providerMangaId & providerId.
    const savedFetch = globalThis.fetch;
    try {
      ScraperService.clearCache();
      globalThis.fetch = async () => new Response('upstream down', { status: 502 });
      const fallbackRes = await app.request(
        `/api/manga/50001/chapters?provider=AsuraScans&providerId=${encodeURIComponent(seriesUrl)}`,
      );
      assert.equal(fallbackRes.status, 200);
      const fallbackBody = await readJson<{
        data: { providerMangaId: number | null; providerId: string; chapters: unknown[] };
      }>(fallbackRes);
      assert.equal(fallbackBody.data.providerMangaId, liveBody.data.providerMangaId);
      assert.equal(fallbackBody.data.providerId, seriesUrl);
    } finally {
      globalThis.fetch = savedFetch;
      ScraperService.clearCache();
    }
  });

  it('rejects loopback SSRF URLs even when local test server is running', async () => {
    await assert.rejects(
      () =>
        new ScraperService().fetchImageBytes(
          `${httpBaseUrl}/img/page-1.png`,
          Providers.AsuraScans,
        ),
      { code: 'INVALID_URL' },
    );
  });

  it('runs complete download lifecycle, Range/suffix/ticket/pages/cover/isolation/deletion/reconciliation', async () => {
    flakyCount = 0;
    const tokenA = await createGuestToken();
    const tokenB = await createGuestToken();
    const seriesUrl = 'https://asuracomic.net/comics/solo-leveling';

    const pm = upsertProviderManga({
      provider: Providers.AsuraScans,
      provider_id: seriesUrl,
      title: 'Solo Leveling',
      image: 'https://gg.asuracomic.net/img/cover.jpg',
      chapters: [
        {
          chapterNumber: '1',
          chapterTitle: 'I Alone Level Up',
          chapterUrl: `${seriesUrl}/chapter/1`,
        },
        {
          chapterNumber: '2',
          chapterTitle: 'Second Awakening',
          chapterUrl: `${seriesUrl}/chapter/2`,
        },
      ],
    });

    // 1) Queue download with proxied seriesImage wrapper.
    const queueRes = await app.request('/api/downloads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        provider: Providers.AsuraScans,
        providerSeriesId: seriesUrl,
        chapterUrl: `${seriesUrl}/chapter/1`,
        chapterNumber: '1',
        chapterTitle: 'I Alone Level Up',
        seriesTitle: 'Solo Leveling',
        seriesImage: `/api/chapters/image?url=${encodeURIComponent('https://gg.asuracomic.net/img/cover.jpg')}`,
      }),
    });
    assert.equal(queueRes.status, 200);
    const queued = await readJson<{ data: { id: string } }>(queueRes);
    const completed = await waitForJobTerminal(queued.data.id, tokenA);
    assert.equal(completed.status, 'completed', `Job failed: ${completed.error}`);
    assert.equal(flakyCount, 2, 'Expected 500 -> 200 retry on flaky page');

    const downloadId = completed.downloadId as number;
    assert.equal(typeof downloadId, 'number');

    // 2) Verify clean disk layout: <downloadsRoot>/Solo Leveling/Chapter 001.pdf + cover.jpg + .pages/ch-001/
    const expectedSeriesDir = path.join(downloadsRoot, 'Solo Leveling');
    const expectedPdfPath = path.join(expectedSeriesDir, 'Chapter 001.pdf');
    const expectedCoverPath = path.join(expectedSeriesDir, 'cover.jpg');
    const expectedPagesDir = path.join(expectedSeriesDir, '.pages', 'ch-001');

    assert.equal(existsSync(expectedPdfPath), true);
    assert.equal(existsSync(expectedCoverPath), true);
    const pdfBytes = await readFile(expectedPdfPath);
    assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.equal(pdfBytes.includes(Buffer.from('%%EOF')), true);

    const pageEntries = (await readdir(expectedPagesDir)).sort();
    assert.deepEqual(pageEntries, ['001.png', '002.jpg', '003.webp', '004.png']);

    // 3) Verify /api/downloads/library and /api/downloads/series/:providerMangaId (no leaked host path).
    const libRes = await app.request('/api/downloads/library', {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(libRes.status, 200);
    const libBody = await readJson<{ data: { items: Array<Record<string, unknown>> } }>(libRes);
    assert.equal(libBody.data.items.length, 1);
    assert.equal(libBody.data.items[0].providerMangaId, pm.id);
    assert.equal(libBody.data.items[0].anilistId, 50001);
    assert.equal(libBody.data.items[0].chapterCount, 1);
    assert.equal(libBody.data.items[0].hasCover, true);

    const seriesRes = await app.request(`/api/downloads/series/${pm.id}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(seriesRes.status, 200);
    const seriesBody = await readJson<{
      data: {
        hasCover: boolean;
        chapters: Array<Record<string, unknown>>;
      };
    }>(seriesRes);
    assert.equal(seriesBody.data.hasCover, true);
    assert.equal(seriesBody.data.chapters.length, 1);
    const ch = seriesBody.data.chapters[0];
    assert.equal(ch.fileName, 'Chapter 001.pdf');
    assert.equal(ch.relativePath, 'Solo Leveling/Chapter 001.pdf');
    assert.equal(ch.totalPages, 4);
    assert.equal(ch.hasLocalPages, true);
    assert.equal('filePath' in ch, false, 'Must not leak host absolute path to LAN/web callers');

    // 4) Cover endpoint.
    const coverRes = await app.request(`/api/downloads/series/${pm.id}/cover`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(coverRes.status, 200);
    assert.equal(coverRes.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.deepEqual(Buffer.from(await coverRes.arrayBuffer()), TINY_JPEG);

    // 5) Ticket minting + file streaming + Range + suffix Range + 416 + attachment filename.
    const ticketRes = await app.request(`/api/downloads/${downloadId}/ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(ticketRes.status, 200);
    const { ticket } = (await readJson<{ data: { ticket: string; expiresAt: number } }>(ticketRes))
      .data;
    assert.ok(ticket.length >= 32);

    const fileRes = await app.request(
      `/api/downloads/${downloadId}/file?ticket=${encodeURIComponent(ticket)}&download=1`,
    );
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('Content-Type'), 'application/pdf');
    assert.equal(fileRes.headers.get('Accept-Ranges'), 'bytes');
    assert.equal(fileRes.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(
      fileRes.headers.get('Content-Disposition') ?? '',
      /^attachment; filename="Solo Leveling - Chapter 001\.pdf"; filename\*=UTF-8''Solo%20Leveling%20-%20Chapter%20001\.pdf$/,
    );
    assert.deepEqual(Buffer.from(await fileRes.arrayBuffer()), pdfBytes);

    // Range: bytes=0-63
    const rangeStartRes = await app.request(
      `/api/downloads/${downloadId}/file?ticket=${encodeURIComponent(ticket)}`,
      { headers: { Range: 'bytes=0-63' } },
    );
    assert.equal(rangeStartRes.status, 206);
    assert.equal(rangeStartRes.headers.get('Content-Range'), `bytes 0-63/${pdfBytes.length}`);
    assert.deepEqual(
      Buffer.from(await rangeStartRes.arrayBuffer()),
      pdfBytes.subarray(0, 64),
    );

    // Suffix Range: bytes=-64
    const rangeSuffixRes = await app.request(
      `/api/downloads/${downloadId}/file?ticket=${encodeURIComponent(ticket)}`,
      { headers: { Range: 'bytes=-64' } },
    );
    assert.equal(rangeSuffixRes.status, 206);
    assert.equal(
      rangeSuffixRes.headers.get('Content-Range'),
      `bytes ${pdfBytes.length - 64}-${pdfBytes.length - 1}/${pdfBytes.length}`,
    );
    assert.deepEqual(
      Buffer.from(await rangeSuffixRes.arrayBuffer()),
      pdfBytes.subarray(pdfBytes.length - 64),
    );

    // Invalid Range -> 416
    const badRangeRes = await app.request(
      `/api/downloads/${downloadId}/file?ticket=${encodeURIComponent(ticket)}`,
      { headers: { Range: `bytes=${pdfBytes.length + 100}-` } },
    );
    assert.equal(badRangeRes.status, 416);

    const zeroSuffixRes = await app.request(
      `/api/downloads/${downloadId}/file?ticket=${encodeURIComponent(ticket)}`,
      { headers: { Range: 'bytes=-0' } },
    );
    assert.equal(zeroSuffixRes.status, 416);

    // 6) Local pages listing & page 0 streaming (ticket remains reusable within TTL).
    const pagesRes = await app.request(
      `/api/downloads/${downloadId}/pages?ticket=${encodeURIComponent(ticket)}`,
    );
    assert.equal(pagesRes.status, 200);
    const pagesBody = await readJson<{
      data: {
        downloadId: number;
        chapterNumber: string;
        chapterTitle: string | null;
        pages: Array<{ pageNumber: number; url: string }>;
      };
    }>(pagesRes);
    assert.equal(pagesBody.data.downloadId, downloadId);
    assert.equal(pagesBody.data.chapterNumber, '1');
    assert.equal(pagesBody.data.chapterTitle, 'I Alone Level Up');
    assert.equal(pagesBody.data.pages.length, 4);

    const page0Res = await app.request(pagesBody.data.pages[0].url);
    assert.equal(page0Res.status, 200);
    assert.equal(page0Res.headers.get('Content-Type'), 'image/png');
    assert.equal(page0Res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.deepEqual(Buffer.from(await page0Res.arrayBuffer()), TINY_PNG);

    // 7) Multi-user isolation: User B cannot view library, mint ticket, read file/pages, or delete.
    const libB = await app.request('/api/downloads/library', {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal((await readJson<{ data: { items: unknown[] } }>(libB)).data.items.length, 0);
    assert.equal(
      (
        await app.request(`/api/downloads/${downloadId}/ticket`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await app.request(`/api/downloads/${downloadId}/file`, {
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await app.request(`/api/downloads/chapters/${downloadId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${tokenB}` },
        })
      ).status,
      404,
    );

    // 8) Cancel mid-download cleanly.
    const slowQueueRes = await app.request('/api/downloads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        provider: Providers.AsuraScans,
        providerSeriesId: seriesUrl,
        chapterUrl: `${seriesUrl}/chapter/slow`,
        chapterNumber: '99',
        seriesTitle: 'Solo Leveling',
      }),
    });
    const slowJobId = (await readJson<{ data: { id: string } }>(slowQueueRes)).data.id;
    await new Promise((r) => setTimeout(r, 40));
    const cancelRes = await app.request(`/api/downloads/${slowJobId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(cancelRes.status, 200);
    slowGate?.();
    const canceledJob = await waitForJobTerminal(slowJobId, tokenA);
    assert.equal(canceledJob.status, 'canceled');
    assert.equal(existsSync(path.join(expectedSeriesDir, 'Chapter 099.pdf')), false);

    // 9) Delete chapter -> removes PDF, .pages/ch-001, and empty series dir.
    const delChRes = await app.request(`/api/downloads/chapters/${downloadId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delChRes.status, 200);
    assert.deepEqual(
      (await readJson<{ data: { deleted: boolean; id: number } }>(delChRes)).data,
      { deleted: true, id: downloadId },
    );
    assert.equal(existsSync(expectedPdfPath), false);
    assert.equal(existsSync(expectedPagesDir), false);
    assert.equal(existsSync(expectedSeriesDir), false);

    // 10) Re-download chapter 2, verify stale file reconciliation & DELETE /series/:id.
    const ch2Queue = await app.request('/api/downloads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        provider: Providers.AsuraScans,
        providerSeriesId: seriesUrl,
        chapterUrl: `${seriesUrl}/chapter/2`,
        chapterNumber: '2',
        seriesTitle: 'Solo Leveling',
      }),
    });
    const ch2JobId = (await readJson<{ data: { id: string } }>(ch2Queue)).data.id;
    const ch2Done = await waitForJobTerminal(ch2JobId, tokenA);
    assert.equal(ch2Done.status, 'completed');
    const ch2Pdf = path.join(expectedSeriesDir, 'Chapter 002.pdf');
    assert.equal(existsSync(ch2Pdf), true);

    // Delete file externally -> library reconciles dead DB row automatically.
    await unlink(ch2Pdf);
    const reconciledLib = await app.request('/api/downloads/library', {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(
      (await readJson<{ data: { items: unknown[] } }>(reconciledLib)).data.items.length,
      0,
    );

    // Download chapter 2 again and delete via DELETE /api/downloads/series/:providerMangaId.
    const ch2Again = await app.request('/api/downloads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        provider: Providers.AsuraScans,
        providerSeriesId: seriesUrl,
        chapterUrl: `${seriesUrl}/chapter/2`,
        chapterNumber: '2',
        seriesTitle: 'Solo Leveling',
      }),
    });
    const ch2AgainDone = await waitForJobTerminal(
      (await readJson<{ data: { id: string } }>(ch2Again)).data.id,
      tokenA,
    );
    assert.equal(ch2AgainDone.status, 'completed');

    const delSeriesRes = await app.request(`/api/downloads/series/${pm.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delSeriesRes.status, 200);
    assert.deepEqual(
      (await readJson<{ data: { deleted: boolean; deletedChapters: number } }>(delSeriesRes)).data,
      { deleted: true, deletedChapters: 1 },
    );
    assert.equal(existsSync(expectedSeriesDir), false);
  });
});

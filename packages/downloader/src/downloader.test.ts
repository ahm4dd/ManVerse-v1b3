import assert from 'node:assert/strict';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { IPDFGenerator } from '@manverse/core';
import { FileSystemDownloader } from './downloader.ts';
import { PDFDownloader } from './pdf-downloader.ts';

let server: http.Server;
let baseUrl = '';
let flakyHits = 0;

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

before(async () => {
  server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/ok.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(TINY_PNG);
      return;
    }
    if (reqUrl.pathname === '/flaky.png') {
      flakyHits += 1;
      if (flakyHits === 1) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('temporary error');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(TINY_PNG);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address && typeof address === 'object') {
    baseUrl = `http://127.0.0.1:${address.port}`;
  }
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('FileSystemDownloader', () => {
  it('downloads images, retries transient 500s, and parses extension from pathname not query string', async () => {
    flakyHits = 0;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mv-dl-test-'));
    try {
      const downloader = new FileSystemDownloader();
      const result = await downloader.downloadChapter(
        [
          { page: 1, img: `${baseUrl}/ok.png?sig=abc.xyz`, headerForImage: baseUrl },
          { page: 2, img: `${baseUrl}/flaky.png`, headerForImage: baseUrl },
        ],
        { path: dir, retries: 2, timeoutMs: 5_000 },
      );

      assert.equal(result.success, true);
      assert.equal(result.files.length, 2);
      assert.equal(path.basename(result.files[0]), '0001.png');
      assert.equal(path.basename(result.files[1]), '0002.png');
      assert.equal(flakyHits, 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('aborts promptly when signal is cancelled', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mv-dl-abort-'));
    try {
      const controller = new AbortController();
      controller.abort();
      const downloader = new FileSystemDownloader();
      const result = await downloader.downloadChapter(
        [{ page: 1, img: `${baseUrl}/ok.png`, headerForImage: baseUrl }],
        { path: dir, signal: controller.signal },
      );
      assert.equal(result.success, false);
      assert.equal(result.files.length, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('PDFDownloader', () => {
  it('writes atomically when options.path ends with .pdf (EISDIR regression) and cleans temp dir', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mv-pdf-dl-test-'));
    const targetPdf = path.join(dir, 'chapter-1.pdf');
    let capturedTempImageDir = '';

    const fakePdfGen: IPDFGenerator = {
      async generate(imagePaths, outputPath) {
        capturedTempImageDir = path.dirname(imagePaths[0]);
        await writeFile(outputPath, `%PDF-1.4\n${imagePaths.length} pages`);
      },
    };

    try {
      const pdfDownloader = new PDFDownloader(new FileSystemDownloader(), fakePdfGen);
      const result = await pdfDownloader.downloadChapter(
        [{ page: 1, img: `${baseUrl}/ok.png`, headerForImage: baseUrl }],
        { path: targetPdf, force: true },
      );

      assert.equal(result.success, true);
      assert.equal(result.pdfPath, targetPdf);
      const content = await readFile(targetPdf, 'utf8');
      assert.match(content, /^%PDF-1\.4/);

      // Ensure temp dir was cleaned up.
      await assert.rejects(() => access(capturedTempImageDir));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('FileSystemDownloader fetchImage', () => {
  it('uses the supplied image source instead of HTTP', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'manverse-dl-source-'));
    const asked: Array<{ url: string; referer?: string }> = [];
    try {
      const result = await new FileSystemDownloader().downloadChapter(
        [{ page: 1, img: 'https://images.invalid/a.png', headerForImage: 'https://site.invalid/' }],
        {
          path: dir,
          fetchImage: async (url, { referer }) => {
            asked.push({ url, referer });
            return TINY_PNG;
          },
        },
      );
      assert.equal(result.success, true);
      assert.deepEqual(await readFile(result.files[0]), TINY_PNG);
      assert.deepEqual(asked, [{ url: 'https://images.invalid/a.png', referer: 'https://site.invalid/' }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects empty chapter lists immediately', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'manverse-dl-empty-'));
    try {
      const result = await new FileSystemDownloader().downloadChapter([], { path: dir });
      assert.equal(result.success, false);
      assert.equal(result.files.length, 0);
      assert.ok(result.errors.length > 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not retry INVALID_URL or 4xx ScraperErrors', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'manverse-dl-noretry-'));
    let attempts = 0;
    try {
      const result = await new FileSystemDownloader().downloadChapter(
        [{ page: 1, img: 'https://images.invalid/a.png', headerForImage: 'https://site.invalid/' }],
        {
          path: dir,
          retries: 3,
          fetchImage: async () => {
            attempts += 1;
            const err = new Error('Blocked URL') as Error & { code?: string; status?: number };
            err.code = 'INVALID_URL';
            throw err;
          },
        },
      );
      assert.equal(result.success, false);
      assert.equal(attempts, 1);

      attempts = 0;
      const statusResult = await new FileSystemDownloader().downloadChapter(
        [{ page: 1, img: 'https://images.invalid/b.png', headerForImage: 'https://site.invalid/' }],
        {
          path: dir,
          retries: 3,
          fetchImage: async () => {
            attempts += 1;
            const err = new Error('Image upstream returned HTTP 403') as Error & {
              code?: string;
              status?: number;
            };
            err.code = 'UPSTREAM_ERROR';
            err.status = 403;
            throw err;
          },
        },
      );
      assert.equal(statusResult.success, false);
      assert.equal(attempts, 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('preserves ordered page files atomically in keepPagesDir', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'manverse-dl-keeppages-'));
    const pagesDir = path.join(dir, '.pages', 'ch-001');
    try {
      const result = await new FileSystemDownloader().downloadChapter(
        [
          { page: 1, img: `${baseUrl}/ok.png`, headerForImage: baseUrl },
          { page: 2, img: `${baseUrl}/ok.png`, headerForImage: baseUrl },
        ],
        { path: path.join(dir, 'tmp-dl'), keepPagesDir: pagesDir },
      );
      assert.equal(result.success, true);
      const entries = (await readdir(pagesDir)).sort();
      assert.deepEqual(entries, ['001.png', '002.png']);
      assert.deepEqual(await readFile(path.join(pagesDir, '001.png')), TINY_PNG);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

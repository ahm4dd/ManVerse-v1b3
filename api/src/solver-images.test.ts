import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const IMAGE = 'https://data.tnlycdn.com/a.webp';
let tempDir: string;
let ScraperService: (typeof import('./services/scraper-service.ts'))['ScraperService'];
let upstream: () => Response;
let solved: { url: string; status: number; contentType: string; body: Uint8Array<ArrayBuffer> };
const asked: Array<{ url: string; pageUrl?: string }> = [];

const challenged = () =>
  new Response('<title>Just a moment...</title>', {
    status: 403,
    headers: { 'cf-mitigated': 'challenge' },
  });

before(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'manverse-solver-test-'));
  process.env.MANVERSE_DB_PATH = path.join(tempDir, 'data.db');
  process.env.MANVERSE_SOLVER = 'flaresolverr';
  ({ ScraperService } = await import('./services/scraper-service.ts'));
  const internals = ScraperService as unknown as { pageSolver: object };
  internals.pageSolver = {
    id: 'fake',
    fetchResource: async (_provider: string, request: { url: string; pageUrl?: string }) => {
      asked.push(request);
      return solved;
    },
    close: async () => {},
  };
  const client = ScraperService.getHttpClient('Toonily') as unknown as {
    fetchImpl: () => Promise<Response>;
  };
  client.fetchImpl = async () => upstream();
});

after(async () => {
  await ScraperService.shutdown();
  await rm(tempDir, { recursive: true, force: true });
});

const fetchImage = () =>
  new ScraperService().fetchImageBytes(IMAGE, 'Toonily', 'https://toonily.com/serie/a/chapter-1/');

test('a challenged image is fetched by the solver with the chapter as its page', async () => {
  upstream = challenged;
  solved = { url: IMAGE, status: 200, contentType: 'image/webp', body: new Uint8Array([7, 8]) };
  assert.deepEqual([...(await fetchImage())], [7, 8]);
  assert.equal(asked[0].pageUrl, 'https://toonily.com/serie/a/chapter-1/');
});

test('an image that passes over HTTP never reaches the solver', async () => {
  asked.length = 0;
  upstream = () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } });
  assert.deepEqual([...(await fetchImage())], [1]);
  assert.equal(asked.length, 0);
});

test('solver images keep the host, status and content type checks', async () => {
  upstream = challenged;
  const ok = { url: IMAGE, status: 200, contentType: 'image/webp', body: new Uint8Array([1]) };

  solved = { ...ok, url: 'https://eviltnlycdn.com/a.webp' };
  await assert.rejects(fetchImage(), { code: 'INVALID_URL' });
  solved = { ...ok, status: 521, body: new Uint8Array() };
  await assert.rejects(fetchImage(), { message: /server is not responding \(HTTP 521\)/ });
  solved = { ...ok, contentType: 'text/html' };
  await assert.rejects(fetchImage(), { message: /non-raster/ });
});

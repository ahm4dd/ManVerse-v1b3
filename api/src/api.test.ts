import { Providers } from '@manverse/core';
import {
  closeDatabase,
  createAuthSession,
  getDatabase,
  getProviderMangaByProviderId,
  getScraperCacheEntry,
  setScraperCacheEntry,
  upsertAnilistManga,
  upsertProviderManga,
} from '@manverse/database';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { sign } from 'hono/jwt';

let tempDir: string;
let tempUiDir: string;
let app: ReturnType<(typeof import('./index.ts'))['createApp']>;
let createApp: (typeof import('./index.ts'))['createApp'];
let LruCache: (typeof import('./utils/cache.ts'))['LruCache'];
let scraperQueue: (typeof import('./services/scraper-queue.ts'))['scraperQueue'];
let ScraperService: (typeof import('./services/scraper-service.ts'))['ScraperService'];
let DownloadService: (typeof import('./services/download-service.ts'))['DownloadService'];
let signSessionJwt: (typeof import('./utils/jwt.ts'))['signSessionJwt'];
let AniListService: (typeof import('./services/anilist-service.ts'))['AniListService'];
let LibraryService: (typeof import('./services/library-service.ts'))['LibraryService'];
let scraperLogger: (typeof import('./services/scraper-logger.ts'))['scraperLogger'];

const TEST_JWT_SECRET = 'test-jwt-secret-phase3-must-be-long-enough';
const TEST_INTERNAL_TOKEN = 'test-internal-admin-token-12345';

async function readJson<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

describe('ManVerse API Phase 3 suite', () => {
  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'manverse-api-test-'));
    tempUiDir = path.join(tempDir, 'ui');
    await mkdir(path.join(tempUiDir, 'assets'), { recursive: true });
    await writeFile(path.join(tempUiDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>', 'utf8');
    await writeFile(path.join(tempUiDir, 'assets', 'app.js'), 'console.log("ok");', 'utf8');
    await writeFile(path.join(tempDir, 'secret.txt'), 'TOP_SECRET', 'utf8');

    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.MANVERSE_DB_PATH = path.join(tempDir, 'data.db');
    process.env.MANVERSE_CONFIG_DIR = path.join(tempDir, 'config');
    process.env.MANVERSE_LOG_DIR = path.join(tempDir, 'logs');
    process.env.MANVERSE_DOWNLOAD_PATH = path.join(tempDir, 'downloads');
    delete process.env.MANVERSE_INTERNAL_TOKEN;
    delete process.env.MANVERSE_SETTINGS_TOKEN;

    const indexMod = await import('./index.ts');
    const cacheMod = await import('./utils/cache.ts');
    const queueMod = await import('./services/scraper-queue.ts');
    const scraperMod = await import('./services/scraper-service.ts');
    const downloadMod = await import('./services/download-service.ts');
    const jwtMod = await import('./utils/jwt.ts');
    const anilistMod = await import('./services/anilist-service.ts');
    const libraryMod = await import('./services/library-service.ts');
    const loggerMod = await import('./services/scraper-logger.ts');

    createApp = indexMod.createApp;
    LruCache = cacheMod.LruCache;
    scraperQueue = queueMod.scraperQueue;
    ScraperService = scraperMod.ScraperService;
    DownloadService = downloadMod.DownloadService;
    signSessionJwt = jwtMod.signSessionJwt;
    AniListService = anilistMod.AniListService;
    LibraryService = libraryMod.LibraryService;
    scraperLogger = loggerMod.scraperLogger;
    app = createApp();
  });

  after(async () => {
    DownloadService.getInstance().shutdown();
    await ScraperService.shutdown();
    closeDatabase();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  describe('ScraperQueue & LruCache concurrency', () => {
    it('drains healthy task after aborted task ahead of it at limit=1', async () => {
      const prevLimits = scraperQueue.getLimits();
      scraperQueue.updateLimits({
        enabled: true,
        globalLimit: 1,
        providerLimits: { [Providers.AsuraScans]: 1 },
      });

      try {
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });

        const firstTask = scraperQueue.enqueue(
          Providers.AsuraScans,
          'details',
          async () => {
            await firstGate;
            return 'first';
          },
          undefined,
          'http',
        );

        const abortCtrl = new AbortController();
        const abortedTask = scraperQueue.enqueue(
          Providers.AsuraScans,
          'details',
          async () => 'should-not-run',
          abortCtrl.signal,
          'http',
        );
        // Immediately abort while queued ahead of the healthy task.
        abortCtrl.abort();

        const healthyTask = scraperQueue.enqueue(
          Providers.AsuraScans,
          'details',
          async () => 'healthy-done',
          undefined,
          'http',
        );

        // Also enqueue an already-aborted task before releasing.
        const preAborted = new AbortController();
        preAborted.abort();
        await assert.rejects(
          () =>
            scraperQueue.enqueue(
              Providers.AsuraScans,
              'details',
              async () => 'never',
              preAborted.signal,
              'http',
            ),
          /aborted/i,
        );

        releaseFirst();

        assert.equal(await firstTask, 'first');
        await assert.rejects(() => abortedTask, /aborted/i);
        assert.equal(await healthyTask, 'healthy-done');
      } finally {
        scraperQueue.updateLimits(prevLimits);
      }
    });

    it('isolates caller aborts in ref-counted coalesced LruCache.getOrLoad', async () => {
      const cache = new LruCache({ maxEntries: 10 });
      let loadCount = 0;
      let finishLoad!: (val: string) => void;

      const loader = () => {
        loadCount += 1;
        return new Promise<string>((resolve) => {
          finishLoad = resolve;
        });
      };

      const ctrlA = new AbortController();
      const ctrlB = new AbortController();

      const promiseA = cache.getOrLoad('shared-key', 5_000, loader, { signal: ctrlA.signal });
      const promiseB = cache.getOrLoad('shared-key', 5_000, loader, { signal: ctrlB.signal });

      await Promise.resolve();
      assert.equal(loadCount, 1);

      ctrlA.abort();
      await assert.rejects(() => promiseA, /abort/i);

      finishLoad('shared-result');
      assert.equal(await promiseB, 'shared-result');
      assert.equal(loadCount, 1);

      // Cached value should now be served without re-running loader.
      const cached = await cache.getOrLoad('shared-key', 5_000, loader);
      assert.equal(cached, 'shared-result');
      assert.equal(loadCount, 1);

      // forceRefresh bypasses cache.
      let refreshCount = 0;
      const refreshed = await cache.getOrLoad(
        'shared-key',
        5_000,
        async () => {
          refreshCount += 1;
          return 'fresh-result';
        },
        { forceRefresh: true },
      );
      assert.equal(refreshed, 'fresh-result');
      assert.equal(refreshCount, 1);
      assert.equal(cache.get('shared-key'), 'fresh-result');
    });

    it('does not cache invalid results when validate returns false', async () => {
      const cache = new LruCache({ maxEntries: 10 });
      let calls = 0;

      const res1 = await cache.getOrLoad(
        'invalid-key',
        5_000,
        async () => {
          calls += 1;
          return { items: [] as string[] };
        },
        { validate: (val) => val.items.length > 0 },
      );
      assert.deepEqual(res1, { items: [] });
      assert.equal(cache.get('invalid-key'), null);

      const res2 = await cache.getOrLoad(
        'invalid-key',
        5_000,
        async () => {
          calls += 1;
          return { items: ['ok'] };
        },
        { validate: (val) => val.items.length > 0 },
      );
      assert.deepEqual(res2, { items: ['ok'] });
      assert.equal(calls, 2);
      assert.deepEqual(cache.get('invalid-key'), { items: ['ok'] });
    });
  });

  describe('Validation & query parsing', () => {
    it('parses ?refresh=false strictly and rejects invalid booleans with 400 VALIDATION_ERROR', async () => {
      const { booleanQuerySchema } = await import('./utils/validation.ts');
      assert.equal(booleanQuerySchema.parse('false'), false);
      assert.equal(booleanQuerySchema.parse('0'), false);
      assert.equal(booleanQuerySchema.parse('true'), true);
      assert.equal(booleanQuerySchema.parse('1'), true);
      assert.throws(() => booleanQuerySchema.parse('maybe'));

      const badRes = await app.request(
        '/api/manga/provider?provider=AsuraScans&id=solo-leveling&refresh=maybe',
      );
      assert.equal(badRes.status, 400);
      const badBody = await readJson<{ success: boolean; error: { code: string } }>(badRes);
      assert.equal(badBody.success, false);
      assert.equal(badBody.error.code, 'VALIDATION_ERROR');
    });

    it('returns 400 VALIDATION_ERROR on malformed JSON body', async () => {
      const res = await app.request('/api/auth/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad',
      });
      assert.equal(res.status, 400);
      const body = await readJson<{ success: boolean; error: { code: string } }>(res);
      assert.equal(body.success, false);
      assert.equal(body.error.code, 'VALIDATION_ERROR');
    });

    it('accepts partial POST /api/scraper/limits under Zod v4', async () => {
      const prev = scraperQueue.getLimits();
      try {
        const res = await app.request('/api/scraper/limits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ globalLimit: 6 }),
        });
        assert.equal(res.status, 200);
        const body = await readJson<{
          success: boolean;
          data: { limits: { globalLimit: number } };
        }>(res);
        assert.equal(body.success, true);
        assert.equal(body.data.limits.globalLimit, 6);
      } finally {
        scraperQueue.updateLimits(prev);
      }
    });
  });

  describe('SSRF, MIME allowlist & path traversal defenses', () => {
    it('rejects disallowed hosts, schemes, and loopback URLs on /api/chapters/image', async () => {
      for (const badUrl of [
        'https://evilmfcdn.cc/x.jpg',
        'file:///etc/passwd',
        'https://127.0.0.1/x.jpg',
      ]) {
        const res = await app.request(
          `/api/chapters/image?url=${encodeURIComponent(badUrl)}`,
        );
        assert.equal(res.status, 400, `Expected 400 for ${badUrl}`);
      }
    });

    it('rejects non-raster Content-Type (image/svg+xml and text/html) from upstream', async () => {
      const originalFetch = globalThis.fetch;
      try {
        for (const contentType of ['image/svg+xml', 'text/html; charset=utf-8']) {
          globalThis.fetch = async () =>
            new Response('<svg></svg>', {
              status: 200,
              headers: { 'Content-Type': contentType },
            });

          const res = await app.request(
            `/api/chapters/image?url=${encodeURIComponent('https://asuracomic.net/test.svg')}`,
          );
          assert.equal(res.status, 502, `Expected 502 for Content-Type ${contentType}`);
        }
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('rejects disallowed provider URL on /api/manga/provider', async () => {
      const res = await app.request(
        `/api/manga/provider?provider=AsuraScans&id=${encodeURIComponent('https://evil.com/series/x')}`,
      );
      assert.equal(res.status, 400);
      const body = await readJson<{ success: boolean; error: { code: string } }>(res);
      assert.equal(body.success, false);
      assert.equal(body.error.code, 'INVALID_URL');
    });

    it('rejects path traversal provider on POST /api/downloads', async () => {
      const guestRes = await app.request('/api/auth/guest', { method: 'POST' });
      const { data } = await readJson<{ data: { token: string } }>(guestRes);

      const res = await app.request('/api/downloads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${data.token}`,
        },
        body: JSON.stringify({
          provider: '../../../tmp',
          providerSeriesId: 'series-1',
          chapterNumber: '1',
        }),
      });
      assert.equal(res.status, 400);
    });
  });

  describe('Auth, sessions, admin gating & CORS', () => {
    it('issues unique guest tokens and isolates guest libraries', async () => {
      const g1 = await app.request('/api/auth/guest', { method: 'POST' });
      const g2 = await app.request('/api/auth/guest', { method: 'POST' });
      assert.equal(g1.status, 200);
      assert.equal(g2.status, 200);

      const tokenA = (await readJson<{ data: { token: string } }>(g1)).data.token;
      const tokenB = (await readJson<{ data: { token: string } }>(g2)).data.token;
      assert.notEqual(tokenA, tokenB);

      upsertAnilistManga({ id: 999999, title_romaji: 'Guest Isolation Test Series' });

      const addRes = await app.request('/api/library', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          mediaId: 999999,
          status: 'CURRENT',
          progress: 3,
        }),
      });
      assert.equal(addRes.status, 201);

      const listA = await app.request('/api/library', {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      const listB = await app.request('/api/library', {
        headers: { Authorization: `Bearer ${tokenB}` },
      });

      const bodyA = await readJson<{ data: { lists?: Array<{ entries: Array<{ mediaId: number }> }> } }>(
        listA,
      );
      const bodyB = await readJson<{ data: { lists?: Array<{ entries: Array<{ mediaId: number }> }> } }>(
        listB,
      );

      const idsA = (bodyA.data.lists ?? []).flatMap((l) => l.entries.map((e) => e.mediaId));
      const idsB = (bodyB.data.lists ?? []).flatMap((l) => l.entries.map((e) => e.mediaId));
      assert.ok(idsA.includes(999999));
      assert.ok(!idsB.includes(999999));
    });

    it('gives a guest their library back after their session has ended', async () => {
      const post = (body?: unknown) =>
        app.request('/api/auth/guest', {
          method: 'POST',
          ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
        });
      const tokenOf = async (res: Response) => (await readJson<{ data: { token: string } }>(res)).data.token;
      const guestIdOf = (token: string) =>
        JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as {
          guestId: string;
          exp: number;
          iat: number;
        };
      const libraryOf = async (token: string) => {
        const res = await app.request('/api/library', { headers: { Authorization: `Bearer ${token}` } });
        if (res.status !== 200) return res.status;
        const body = await readJson<{ data: { lists: Array<{ entries: Array<{ mediaId: number }> }> } }>(res);
        return body.data.lists.flatMap((list) => list.entries.map((entry) => entry.mediaId));
      };

      const first = await tokenOf(await post());
      upsertAnilistManga({ id: 999998, title_romaji: 'Kept Series', title_english: 'Kept Series' });
      await app.request('/api/library/999998', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${first}` },
        body: JSON.stringify({ progress: 4 }),
      });
      await app.request('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${first}` } });
      assert.equal(await libraryOf(first), 401);

      // Long past its expiry, with a valid signature.
      const claims = guestIdOf(first);
      const expired = await sign({ ...claims, iat: 1000, exp: 2000 }, TEST_JWT_SECRET, 'HS256');
      const renewed = await tokenOf(await post({ token: expired }));
      assert.equal(guestIdOf(renewed).guestId, claims.guestId);
      assert.deepEqual(await libraryOf(renewed), [999998]);

      // Claiming to be that guest without the server's signature gets nothing.
      const forged = await sign({ ...claims }, 'some-other-secret-that-is-long-enough', 'HS256');
      assert.equal((await post({ token: forged })).status, 401);
      // Neither does an account token.
      const account = await sign({ ...claims, isGuest: false, id: 7 }, TEST_JWT_SECRET, 'HS256');
      assert.equal((await post({ token: account })).status, 401);
    });

    it('enforces auth on /api/auth/me, omits anilistToken, and revokes on logout', async () => {
      const unauth = await app.request('/api/auth/me');
      assert.equal(unauth.status, 401);

      const guest = await app.request('/api/auth/guest', { method: 'POST' });
      const { token } = (await readJson<{ data: { token: string } }>(guest)).data;

      const me = await app.request('/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(me.status, 200);
      const meBody = await readJson<{ success: boolean; data: Record<string, unknown> }>(me);
      assert.equal(meBody.success, true);
      assert.equal('anilistToken' in meBody.data, false);

      const logout = await app.request('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(logout.status, 200);

      const afterLogout = await app.request('/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(afterLogout.status, 401);
    });

    it('rejects forged or wrong-secret JWT on POST /api/auth/recover', async () => {
      const forgedPayload = Buffer.from(
        JSON.stringify({ id: 1, username: 'admin', isGuest: false, sid: 'fake', jti: 'fake', exp: 9999999999 }),
      ).toString('base64url');
      const unsignedToken = `eyJhbGciOiJub25lIn0.${forgedPayload}.`;

      const res1 = await app.request('/api/auth/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: unsignedToken }),
      });
      assert.equal(res1.status, 401);

      const wrongSecretJwt = await sign(
        { id: 1, username: 'admin', isGuest: false, sid: 'fake', jti: 'fake', exp: Math.floor(Date.now() / 1000) + 3600 },
        'completely-wrong-secret',
        'HS256',
      );
      const res2 = await app.request('/api/auth/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: wrongSecretJwt }),
      });
      assert.equal(res2.status, 401);
    });

    it('ignores spoofed X-Forwarded-Host on POST /api/auth/anilist/login', async () => {
      const prevClientId = process.env.ANILIST_CLIENT_ID;
      const prevClientSecret = process.env.ANILIST_CLIENT_SECRET;
      const prevRedirectUri = process.env.ANILIST_REDIRECT_URI;
      const prevTrustProxy = process.env.TRUST_PROXY;

      process.env.ANILIST_CLIENT_ID = '12345';
      process.env.ANILIST_CLIENT_SECRET = 'secret-value';
      delete process.env.ANILIST_REDIRECT_URI;
      delete process.env.TRUST_PROXY;

      try {
        const res = await app.request('http://localhost:3001/api/auth/anilist/login', {
          method: 'POST',
          headers: {
            'X-Forwarded-Host': 'evil.com',
            'X-Forwarded-Proto': 'https',
          },
        });
        assert.equal(res.status, 200);
        const body = await readJson<{ data: { authUrl: string } }>(res);
        const authUrl = new URL(body.data.authUrl);
        const redirectUri = authUrl.searchParams.get('redirect_uri') ?? '';
        assert.ok(!redirectUri.includes('evil.com'), `Spoofed host leaked: ${redirectUri}`);
        assert.ok(redirectUri.startsWith('http://localhost:3001/'));
      } finally {
        if (prevClientId === undefined) delete process.env.ANILIST_CLIENT_ID;
        else process.env.ANILIST_CLIENT_ID = prevClientId;
        if (prevClientSecret === undefined) delete process.env.ANILIST_CLIENT_SECRET;
        else process.env.ANILIST_CLIENT_SECRET = prevClientSecret;
        if (prevRedirectUri === undefined) delete process.env.ANILIST_REDIRECT_URI;
        else process.env.ANILIST_REDIRECT_URI = prevRedirectUri;
        if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrustProxy;
      }
    });

    it('returns the desktop sign-in window to tauri:// with a page, not an HTTP redirect', async () => {
      const previous = process.env.CORS_ORIGIN;
      try {
        process.env.CORS_ORIGIN = 'tauri://localhost';
        const page = await app.request('/api/auth/anilist/callback');
        assert.equal(page.status, 200);
        assert.equal(page.headers.get('location'), null);
        assert.match(await page.text(), /url=tauri:\/\/localhost\/\?error=MISSING_CODE"/);

        process.env.CORS_ORIGIN = 'http://localhost:3000';
        const redirect = await app.request('/api/auth/anilist/callback');
        assert.equal(redirect.status, 302);
      } finally {
        if (previous === undefined) delete process.env.CORS_ORIGIN;
        else process.env.CORS_ORIGIN = previous;
      }
    });

    it('keeps a browser sign-in on a plain page and hands its outcome only to the ticket holder', async () => {
      const previous = process.env.ANILIST_CLIENT_ID;
      try {
        process.env.ANILIST_CLIENT_ID = '12345';
        process.env.ANILIST_CLIENT_SECRET = 'test-secret';
        const login = await app.request('/api/auth/anilist/login?handoff=1', { method: 'POST' });
        const { authUrl, ticket } = (await login.json()).data;
        const state = new URL(authUrl).searchParams.get('state') ?? '';
        assert.ok(!authUrl.includes(ticket), 'the ticket must never reach the browser');

        const poll = async (value: string) =>
          (
            await (
              await app.request('/api/auth/anilist/poll', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ticket: value }),
              })
            ).json()
          ).data;
        assert.deepEqual(await poll(ticket), { status: 'pending' });

        const page = await app.request(
          `/api/auth/anilist/callback?state=${encodeURIComponent(state)}`,
        );
        assert.equal(page.status, 200);
        assert.equal(page.headers.get('location'), null);
        assert.match(await page.text(), /Sign-in did not finish/);

        assert.deepEqual(await poll('0'.repeat(64)), { status: 'expired' });
        assert.deepEqual(await poll(ticket), { status: 'done', error: 'MISSING_CODE' });
        assert.deepEqual(await poll(ticket), { status: 'expired' });
      } finally {
        if (previous === undefined) delete process.env.ANILIST_CLIENT_ID;
        else process.env.ANILIST_CLIENT_ID = previous;
        delete process.env.ANILIST_CLIENT_SECRET;
      }
    });

    it('gates admin routes with X-ManVerse-Token when MANVERSE_INTERNAL_TOKEN is set', async () => {
      process.env.MANVERSE_INTERNAL_TOKEN = TEST_INTERNAL_TOKEN;
      try {
        for (const [method, url, body] of [
          ['POST', '/api/scraper/cache/clear', JSON.stringify({})],
          ['GET', '/api/perf/summary', undefined],
        ] as const) {
          const headers: Record<string, string> = body
            ? { 'Content-Type': 'application/json' }
            : {};

          const missing = await app.request(url, { method, headers, body });
          assert.equal(missing.status, 401, `Expected 401 without token on ${url}`);

          const wrong = await app.request(url, {
            method,
            headers: { ...headers, 'X-ManVerse-Token': 'wrong-token' },
            body,
          });
          assert.equal(wrong.status, 401, `Expected 401 with wrong token on ${url}`);

          const valid = await app.request(url, {
            method,
            headers: { ...headers, 'X-ManVerse-Token': TEST_INTERNAL_TOKEN },
            body,
          });
          assert.equal(valid.status, 200, `Expected 200 with valid token on ${url}`);
        }
      } finally {
        delete process.env.MANVERSE_INTERNAL_TOKEN;
      }
    });

    it('restricts CORS to allowlisted origins and allows tauri://localhost', async () => {
      const evilRes = await app.request('/health', {
        headers: { Origin: 'https://evil.example' },
      });
      const evilAllowOrigin = evilRes.headers.get('Access-Control-Allow-Origin');
      assert.notEqual(evilAllowOrigin, '*');
      assert.notEqual(evilAllowOrigin, 'https://evil.example');

      const tauriRes = await app.request('/health', {
        headers: { Origin: 'tauri://localhost' },
      });
      assert.equal(tauriRes.headers.get('Access-Control-Allow-Origin'), 'tauri://localhost');
    });

    it('allows LAN, Tailscale, .local, and localhost CORS origins when MANVERSE_LAN_ENABLED=true', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevLan = process.env.MANVERSE_LAN_ENABLED;
      const prevCors = process.env.CORS_ORIGIN;
      const prevFrontend = process.env.FRONTEND_URL;

      process.env.NODE_ENV = 'production';
      process.env.MANVERSE_LAN_ENABLED = 'true';
      delete process.env.CORS_ORIGIN;
      delete process.env.FRONTEND_URL;

      try {
        for (const allowedOrigin of [
          'http://192.168.1.50:3001',
          'http://100.80.1.2:3001',
          'http://my-pc.local:3001',
          'http://[fd00::1]:3001',
          'http://localhost:3001',
        ]) {
          const res = await app.request('/health', {
            headers: { Origin: allowedOrigin },
          });
          assert.equal(
            res.headers.get('Access-Control-Allow-Origin'),
            allowedOrigin,
            `Expected ${allowedOrigin} to be allowed`,
          );
        }

        const evilRes = await app.request('/health', {
          headers: { Origin: 'https://evil.example' },
        });
        assert.equal(evilRes.headers.get('Access-Control-Allow-Origin'), null);
      } finally {
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevLan === undefined) delete process.env.MANVERSE_LAN_ENABLED;
        else process.env.MANVERSE_LAN_ENABLED = prevLan;
        if (prevCors === undefined) delete process.env.CORS_ORIGIN;
        else process.env.CORS_ORIGIN = prevCors;
        if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
        else process.env.FRONTEND_URL = prevFrontend;
      }
    });

    it('allows exact ALLOWED_HOSTS origins and forwarded hosts when TRUST_PROXY=true', async () => {
      const prevTrustProxy = process.env.TRUST_PROXY;
      const prevAllowedHosts = process.env.ALLOWED_HOSTS;
      const prevNodeEnv = process.env.NODE_ENV;
      const prevClientId = process.env.ANILIST_CLIENT_ID;
      const prevClientSecret = process.env.ANILIST_CLIENT_SECRET;
      const prevRedirectUri = process.env.ANILIST_REDIRECT_URI;

      process.env.NODE_ENV = 'production';
      process.env.TRUST_PROXY = 'true';
      process.env.ALLOWED_HOSTS = 'manverse.example.com,[fd00::1]';
      process.env.ANILIST_CLIENT_ID = '12345';
      process.env.ANILIST_CLIENT_SECRET = 'secret-value';
      delete process.env.ANILIST_REDIRECT_URI;

      try {
        for (const allowedOrigin of [
          'https://manverse.example.com',
          'http://[fd00::1]:3001',
        ]) {
          const res = await app.request('/health', {
            headers: { Origin: allowedOrigin },
          });
          assert.equal(
            res.headers.get('Access-Control-Allow-Origin'),
            allowedOrigin,
            `Expected ${allowedOrigin} to be allowed`,
          );
        }

        const suffixBypass = await app.request('/health', {
          headers: { Origin: 'https://evil-manverse.example.com' },
        });
        assert.equal(suffixBypass.headers.get('Access-Control-Allow-Origin'), null);

        const ipv6Login = await app.request('http://localhost:3001/api/auth/anilist/login', {
          method: 'POST',
          headers: {
            'X-Forwarded-Host': '[fd00::1]:3001',
            'X-Forwarded-Proto': 'http',
          },
        });
        assert.equal(ipv6Login.status, 200);
        const ipv6Body = await readJson<{ data: { authUrl: string } }>(ipv6Login);
        const ipv6RedirectUri =
          new URL(ipv6Body.data.authUrl).searchParams.get('redirect_uri') ?? '';
        assert.equal(ipv6RedirectUri, 'http://[fd00::1]:3001/api/auth/anilist/callback');

        const portLogin = await app.request('http://localhost:3001/api/auth/anilist/login', {
          method: 'POST',
          headers: {
            'X-Forwarded-Host': 'manverse.example.com:8443',
            'X-Forwarded-Proto': 'https',
          },
        });
        assert.equal(portLogin.status, 200);
        const portBody = await readJson<{ data: { authUrl: string } }>(portLogin);
        const portRedirectUri =
          new URL(portBody.data.authUrl).searchParams.get('redirect_uri') ?? '';
        assert.equal(
          portRedirectUri,
          'https://manverse.example.com:8443/api/auth/anilist/callback',
        );

        const spoofedLogin = await app.request('http://localhost:3001/api/auth/anilist/login', {
          method: 'POST',
          headers: {
            'X-Forwarded-Host': 'evil-manverse.example.com',
            'X-Forwarded-Proto': 'https',
          },
        });
        assert.equal(spoofedLogin.status, 200);
        const spoofedBody = await readJson<{ data: { authUrl: string } }>(spoofedLogin);
        const spoofedRedirectUri =
          new URL(spoofedBody.data.authUrl).searchParams.get('redirect_uri') ?? '';
        assert.ok(spoofedRedirectUri.startsWith('http://localhost:3001/'));
      } finally {
        if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrustProxy;
        if (prevAllowedHosts === undefined) delete process.env.ALLOWED_HOSTS;
        else process.env.ALLOWED_HOSTS = prevAllowedHosts;
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevClientId === undefined) delete process.env.ANILIST_CLIENT_ID;
        else process.env.ANILIST_CLIENT_ID = prevClientId;
        if (prevClientSecret === undefined) delete process.env.ANILIST_CLIENT_SECRET;
        else process.env.ANILIST_CLIENT_SECRET = prevClientSecret;
        if (prevRedirectUri === undefined) delete process.env.ANILIST_REDIRECT_URI;
        else process.env.ANILIST_REDIRECT_URI = prevRedirectUri;
      }
    });

    it('keeps same-origin port on single-port OAuth when MANVERSE_SERVE_UI=true', async () => {
      const prevServeUi = process.env.MANVERSE_SERVE_UI;
      const prevFrontend = process.env.FRONTEND_URL;
      const prevCors = process.env.CORS_ORIGIN;
      const prevLan = process.env.MANVERSE_LAN_ENABLED;
      const prevClientId = process.env.ANILIST_CLIENT_ID;
      const prevClientSecret = process.env.ANILIST_CLIENT_SECRET;

      process.env.MANVERSE_SERVE_UI = 'true';
      process.env.CORS_ORIGIN = 'tauri://localhost';
      process.env.MANVERSE_LAN_ENABLED = 'true';
      process.env.ANILIST_CLIENT_ID = '12345';
      process.env.ANILIST_CLIENT_SECRET = 'secret-value';
      delete process.env.FRONTEND_URL;

      try {
        const lanCallback = await app.request(
          'http://192.168.1.50:3001/api/auth/anilist/callback',
        );
        assert.equal(lanCallback.status, 302);
        assert.equal(
          lanCallback.headers.get('location'),
          'http://192.168.1.50:3001/?error=MISSING_CODE',
        );

        const localCallback = await app.request('http://localhost:3001/api/auth/anilist/callback');
        assert.equal(localCallback.status, 302);
        assert.equal(
          localCallback.headers.get('location'),
          'http://localhost:3001/?error=MISSING_CODE',
        );

        const decodeStateReturnTo = (authUrl: string): string | undefined => {
          const state = new URL(authUrl).searchParams.get('state') ?? '';
          const [payload] = state.split('.');
          return (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
            returnTo?: string;
          }).returnTo;
        };

        const sameOriginLogin = await app.request(
          `http://192.168.1.50:3001/api/auth/anilist/login?returnTo=${encodeURIComponent('http://192.168.1.50:3001')}`,
          { method: 'POST' },
        );
        assert.equal(sameOriginLogin.status, 200);
        const sameOriginBody = await readJson<{ data: { authUrl: string } }>(sameOriginLogin);
        assert.equal(
          decodeStateReturnTo(sameOriginBody.data.authUrl),
          'http://192.168.1.50:3001',
        );

        const tailscaleLogin = await app.request(
          `http://192.168.1.50:3001/api/auth/anilist/login?returnTo=${encodeURIComponent('http://100.80.1.2:3001')}`,
          { method: 'POST' },
        );
        assert.equal(tailscaleLogin.status, 200);
        const tailscaleBody = await readJson<{ data: { authUrl: string } }>(tailscaleLogin);
        assert.equal(decodeStateReturnTo(tailscaleBody.data.authUrl), 'http://100.80.1.2:3001');

        const evilLogin = await app.request(
          `http://192.168.1.50:3001/api/auth/anilist/login?returnTo=${encodeURIComponent('https://evil.example')}`,
          { method: 'POST' },
        );
        assert.equal(evilLogin.status, 200);
        const evilBody = await readJson<{ data: { authUrl: string } }>(evilLogin);
        assert.equal(decodeStateReturnTo(evilBody.data.authUrl), 'http://192.168.1.50:3001');
      } finally {
        if (prevServeUi === undefined) delete process.env.MANVERSE_SERVE_UI;
        else process.env.MANVERSE_SERVE_UI = prevServeUi;
        if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
        else process.env.FRONTEND_URL = prevFrontend;
        if (prevCors === undefined) delete process.env.CORS_ORIGIN;
        else process.env.CORS_ORIGIN = prevCors;
        if (prevLan === undefined) delete process.env.MANVERSE_LAN_ENABLED;
        else process.env.MANVERSE_LAN_ENABLED = prevLan;
        if (prevClientId === undefined) delete process.env.ANILIST_CLIENT_ID;
        else process.env.ANILIST_CLIENT_ID = prevClientId;
        if (prevClientSecret === undefined) delete process.env.ANILIST_CLIENT_SECRET;
        else process.env.ANILIST_CLIENT_SECRET = prevClientSecret;
      }
    });

    it('respects configured ANILIST_REDIRECT_URI even on 127.0.0.1 loopback login with a 127.0.0.1 candidate', async () => {
      const prevClientId = process.env.ANILIST_CLIENT_ID;
      const prevClientSecret = process.env.ANILIST_CLIENT_SECRET;
      const prevRedirectUri = process.env.ANILIST_REDIRECT_URI;

      process.env.ANILIST_CLIENT_ID = '12345';
      process.env.ANILIST_CLIENT_SECRET = 'secret-value';
      process.env.ANILIST_REDIRECT_URI = 'http://192.168.1.50:3001/api/auth/anilist/callback';

      try {
        const res = await app.request(
          `http://127.0.0.1:3001/api/auth/anilist/login?redirectUri=${encodeURIComponent('http://127.0.0.1:3001/api/auth/anilist/callback')}`,
          { method: 'POST' },
        );
        assert.equal(res.status, 200);
        const body = await readJson<{ data: { authUrl: string } }>(res);
        const redirectUri = new URL(body.data.authUrl).searchParams.get('redirect_uri');
        assert.equal(redirectUri, 'http://192.168.1.50:3001/api/auth/anilist/callback');
      } finally {
        if (prevClientId === undefined) delete process.env.ANILIST_CLIENT_ID;
        else process.env.ANILIST_CLIENT_ID = prevClientId;
        if (prevClientSecret === undefined) delete process.env.ANILIST_CLIENT_SECRET;
        else process.env.ANILIST_CLIENT_SECRET = prevClientSecret;
        if (prevRedirectUri === undefined) delete process.env.ANILIST_REDIRECT_URI;
        else process.env.ANILIST_REDIRECT_URI = prevRedirectUri;
      }
    });

    it('pairs another device via full code and shortCode with isolated sessions, single-use, cancel/logout, and throttling', async () => {
      const decodeSid = (jwt: string): string =>
        (JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8')) as { sid: string })
          .sid;

      const createHostJwt = async (userIdNum: number, username: string) => {
        const session = createAuthSession({
          userId: `anilist:${userIdNum}`,
          anilistUserId: userIdNum,
          anilistToken: `anilist-secret-${userIdNum}`,
          isGuest: false,
          ttlSeconds: 3600,
          encryptionSecret: TEST_JWT_SECRET,
        });
        const jwt = await signSessionJwt({
          sid: session.id,
          sub: session.user_id,
          id: userIdNum,
          username,
          isGuest: false,
        });
        return { session, jwt };
      };

      // Guests cannot start pairing.
      const guestRes = await app.request('/api/auth/guest', { method: 'POST' });
      const guestJwt = (await readJson<{ data: { token: string } }>(guestRes)).data.token;
      const guestPairRes = await app.request('/api/auth/pair/start', {
        method: 'POST',
        headers: { Authorization: `Bearer ${guestJwt}` },
      });
      assert.equal(guestPairRes.status, 403);

      // Internal token gating when MANVERSE_INTERNAL_TOKEN is set.
      const hostA = await createHostJwt(4242, 'PairHostA');
      process.env.MANVERSE_INTERNAL_TOKEN = TEST_INTERNAL_TOKEN;
      try {
        const missingInternal = await app.request('/api/auth/pair/start', {
          method: 'POST',
          headers: { Authorization: `Bearer ${hostA.jwt}` },
        });
        assert.equal(missingInternal.status, 401);

        const wrongInternal = await app.request('/api/auth/pair/start', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hostA.jwt}`,
            'X-ManVerse-Token': 'wrong-internal-token',
          },
        });
        assert.equal(wrongInternal.status, 401);

        const validInternal = await app.request('/api/auth/pair/start', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hostA.jwt}`,
            'X-ManVerse-Token': TEST_INTERNAL_TOKEN,
          },
        });
        assert.equal(validInternal.status, 200);
        assert.equal(validInternal.headers.get('Cache-Control'), 'no-store');
      } finally {
        delete process.env.MANVERSE_INTERNAL_TOKEN;
      }

      // Full code claim -> isolated session, distinct sid, single-use replay rejected.
      const start1 = await app.request('/api/auth/pair/start', {
        method: 'POST',
        headers: { Authorization: `Bearer ${hostA.jwt}` },
      });
      assert.equal(start1.status, 200);
      assert.equal(start1.headers.get('Cache-Control'), 'no-store');
      const pair1 = (
        await readJson<{
          data: { code: string; shortCode: string; expiresAt: number; expiresInSeconds: number };
        }>(start1)
      ).data;
      assert.match(pair1.shortCode, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
      assert.ok(pair1.code.length >= 32);

      const claim1 = await app.request('/api/auth/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pair1.code }),
      });
      assert.equal(claim1.status, 200);
      assert.equal(claim1.headers.get('Cache-Control'), 'no-store');
      const phoneJwt1 = (await readJson<{ data: { token: string } }>(claim1)).data.token;
      assert.notEqual(decodeSid(phoneJwt1), hostA.session.id);

      const phoneMe = await app.request('/api/auth/me', {
        headers: { Authorization: `Bearer ${phoneJwt1}` },
      });
      assert.equal(phoneMe.status, 200);
      const phoneMeBody = await readJson<{ data: Record<string, unknown> }>(phoneMe);
      assert.equal(phoneMeBody.data.id, 4242);
      assert.equal(phoneMeBody.data.username, 'PairHostA');
      assert.equal(phoneMeBody.data.isGuest, false);
      assert.equal('anilistToken' in phoneMeBody.data, false);

      // Logging out the phone does NOT log out the host.
      const phoneLogout = await app.request('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${phoneJwt1}` },
      });
      assert.equal(phoneLogout.status, 200);
      assert.equal(
        (await app.request('/api/auth/me', { headers: { Authorization: `Bearer ${phoneJwt1}` } }))
          .status,
        401,
      );
      assert.equal(
        (await app.request('/api/auth/me', { headers: { Authorization: `Bearer ${hostA.jwt}` } }))
          .status,
        200,
      );

      // Single-use replay (both full code and shortCode) returns 401.
      const replayFull = await app.request('/api/auth/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pair1.code }),
      });
      assert.equal(replayFull.status, 401);
      const replayShort = await app.request('/api/auth/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pair1.shortCode }),
      });
      assert.equal(replayShort.status, 401);

      // ShortCode claim (hyphenated and normalized lowercase without hyphen).
      const start2 = await app.request('/api/auth/pair/start', {
        method: 'POST',
        headers: { Authorization: `Bearer ${hostA.jwt}` },
      });
      const pair2 = (await readJson<{ data: { code: string; shortCode: string } }>(start2)).data;
      const claim2 = await app.request('/api/auth/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pair2.shortCode }),
      });
      assert.equal(claim2.status, 200);
      const phoneJwt2 = (await readJson<{ data: { token: string } }>(claim2)).data.token;
      assert.equal(
        (await app.request('/api/auth/me', { headers: { Authorization: `Bearer ${phoneJwt2}` } }))
          .status,
        200,
      );

      // Cancel revokes pending codes.
      const start3 = await app.request('/api/auth/pair/start', {
        method: 'POST',
        headers: { Authorization: `Bearer ${hostA.jwt}` },
      });
      const pair3 = (await readJson<{ data: { code: string; shortCode: string } }>(start3)).data;
      const cancelRes = await app.request('/api/auth/pair/cancel', {
        method: 'POST',
        headers: { Authorization: `Bearer ${hostA.jwt}` },
      });
      assert.equal(cancelRes.status, 200);
      const cancelledClaim = await app.request('/api/auth/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pair3.code }),
      });
      assert.equal(cancelledClaim.status, 401);

      // Host logout invalidates pending pairing codes.
      const hostB = await createHostJwt(5252, 'PairHostB');
      const start4 = await app.request('/api/auth/pair/start', {
        method: 'POST',
        headers: { Authorization: `Bearer ${hostB.jwt}` },
      });
      const pair4 = (await readJson<{ data: { code: string; shortCode: string } }>(start4)).data;
      await app.request('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${hostB.jwt}` },
      });
      const afterHostLogout = await app.request('/api/auth/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pair4.shortCode }),
      });
      assert.equal(afterHostLogout.status, 401);

      // Rate limit after 5 failed guesses + global short-code invalidation after 5 consecutive bad short-code guesses.
      const prevTrustProxy = process.env.TRUST_PROXY;
      process.env.TRUST_PROXY = 'true';
      try {
        const start5 = await app.request('/api/auth/pair/start', {
          method: 'POST',
          headers: { Authorization: `Bearer ${hostA.jwt}` },
        });
        const pair5 = (await readJson<{ data: { code: string; shortCode: string } }>(start5)).data;

        for (let i = 0; i < 5; i += 1) {
          const badGuess = await app.request('/api/auth/pair/claim', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Forwarded-For': '198.51.100.10',
            },
            body: JSON.stringify({ code: `0000-000${i}` }),
          });
          assert.equal(badGuess.status, 401);
        }

        // 6th attempt from the same IP is rate-limited (429).
        const throttled = await app.request('/api/auth/pair/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.10',
          },
          body: JSON.stringify({ code: pair5.code }),
        });
        assert.equal(throttled.status, 429);
        const throttledBody = await readJson<{ error: { code: string } }>(throttled);
        assert.equal(throttledBody.error.code, 'RATE_LIMITED');

        // Active shortCode was invalidated globally after 5 consecutive bad short-code guesses,
        // even from another IP, while its full cryptographic code remains valid.
        const invalidatedShort = await app.request('/api/auth/pair/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.11',
          },
          body: JSON.stringify({ code: pair5.shortCode }),
        });
        assert.equal(invalidatedShort.status, 401);

        const validFull = await app.request('/api/auth/pair/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.12',
          },
          body: JSON.stringify({ code: pair5.code }),
        });
        assert.equal(validFull.status, 200);
      } finally {
        if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrustProxy;
      }
    });

    it('invalidates user-scoped media details cache immediately on library progress/status save', async () => {
      const originalFetch = globalThis.fetch;
      const anilist = new AniListService();
      const library = new LibraryService(anilist);
      let currentProgress = 3;
      let currentStatus: 'CURRENT' | 'COMPLETED' = 'CURRENT';
      let mediaFetchCount = 0;

      globalThis.fetch = async (_input, init) => {
        const rawBody = typeof init?.body === 'string' ? init.body : '';
        if (rawBody.includes('SaveMediaListEntry')) {
          const parsed = JSON.parse(rawBody) as {
            variables?: { progress?: number; status?: 'CURRENT' | 'COMPLETED' };
          };
          if (parsed.variables?.progress !== undefined) {
            currentProgress = parsed.variables.progress;
          }
          if (parsed.variables?.status !== undefined) {
            currentStatus = parsed.variables.status;
          }
          return new Response(
            JSON.stringify({
              data: {
                SaveMediaListEntry: {
                  id: 5001,
                  mediaId: 77701,
                  status: currentStatus,
                  progress: currentProgress,
                  progressVolumes: null,
                  repeat: 0,
                  priority: null,
                  score: null,
                  notes: null,
                  startedAt: { year: null, month: null, day: null },
                  completedAt: { year: null, month: null, day: null },
                  updatedAt: Math.floor(Date.now() / 1000),
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (rawBody.includes('MediaListCollection')) {
          return new Response(
            JSON.stringify({
              data: {
                MediaListCollection: {
                  lists: [],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        mediaFetchCount += 1;
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                id: 77701,
                title: { romaji: 'Cache Test Series', english: null, native: null },
                description: null,
                coverImage: {},
                status: 'RELEASING',
                format: 'MANGA',
                chapters: null,
                volumes: null,
                genres: ['Action'],
                averageScore: 80,
                popularity: 100,
                favourites: 10,
                siteUrl: 'https://anilist.co/manga/77701',
                mediaListEntry: {
                  id: 5001,
                  status: currentStatus,
                  progress: currentProgress,
                  score: null,
                  notes: null,
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      try {
        const accessToken = 'cache-test-anilist-token';
        const auth = {
          id: 888,
          anilistToken: accessToken,
          isGuest: false,
          sid: 'cache-test-sid',
        };

        // Establish an existing library entry so subsequent save() skips sync.refresh().
        await library.update('anilist:888', 77701, { progress: 3, status: 'CURRENT' }, auth);
        mediaFetchCount = 0;

        const first = await anilist.getMangaDetailsForUser(accessToken, 77701);
        assert.equal(first.mediaListEntry?.progress, 3);
        assert.equal(mediaFetchCount, 1);

        // Warm cache hit does not re-fetch.
        const second = await anilist.getMangaDetailsForUser(accessToken, 77701);
        assert.equal(second.mediaListEntry?.progress, 3);
        assert.equal(mediaFetchCount, 1);

        // Updating progress via LibraryService.update -> save() invalidates media:77701 cache immediately.
        await library.update('anilist:888', 77701, { progress: 9, status: 'COMPLETED' }, auth);

        const afterUpdate = await anilist.getMangaDetailsForUser(accessToken, 77701);
        assert.equal(afterUpdate.mediaListEntry?.progress, 9);
        assert.equal(afterUpdate.mediaListEntry?.status, 'COMPLETED');
        assert.equal(mediaFetchCount, 2);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('redacts pair and pairCode secrets in scraperLogger messages', () => {
      const event = scraperLogger.record({
        provider: Providers.AsuraScans,
        operation: 'details',
        ok: false,
        durationMs: 12,
        message:
          'GET /?pair=super-secret-pair-token&pairCode=ABCD-EFGH failed {"pairCode":"WXYZ-1234"}',
      });
      assert.ok(event.message);
      assert.equal(event.message.includes('super-secret-pair-token'), false);
      assert.equal(event.message.includes('ABCD-EFGH'), false);
      assert.equal(event.message.includes('WXYZ-1234'), false);
      assert.ok(event.message.includes('pair=REDACTED'));
      assert.ok(event.message.includes('pairCode=REDACTED'));
      assert.ok(event.message.includes('"pairCode":"REDACTED"'));
    });
  });

  describe('Health & static UI serving', () => {
    it('returns standard envelope on GET /health', async () => {
      const res = await app.request('/health');
      assert.equal(res.status, 200);
      const body = await readJson<{
        success: boolean;
        data: { status: string };
        meta: { requestId: string; timestamp: number };
      }>(res);
      assert.equal(body.success, true);
      assert.equal(body.data.status, 'ok');
      assert.equal(typeof body.meta.requestId, 'string');
      assert.equal(typeof body.meta.timestamp, 'number');
    });

    it('serves SPA assets safely, blocks traversal, and keeps /api/* 404 JSON', async () => {
      const uiApp = createApp({ serveUiDir: tempUiDir });

      const spaRes = await uiApp.request('/library');
      assert.equal(spaRes.status, 200);
      assert.match(spaRes.headers.get('Content-Type') ?? '', /text\/html/);
      assert.match(await spaRes.text(), /SPA/);

      const assetRes = await uiApp.request('/assets/app.js');
      assert.equal(assetRes.status, 200);
      assert.match(assetRes.headers.get('Content-Type') ?? '', /text\/javascript/);
      assert.match(assetRes.headers.get('Cache-Control') ?? '', /immutable/);

      const traversalRes = await uiApp.request('/..%2fsecret.txt');
      assert.equal(traversalRes.status, 403);
      assert.ok(!(await traversalRes.text()).includes('TOP_SECRET'));

      const normalizedRes = await uiApp.request('/%2e%2e/secret.txt');
      assert.ok(!(await normalizedRes.text()).includes('TOP_SECRET'));

      const apiNotFound = await uiApp.request('/api/does-not-exist');
      assert.equal(apiNotFound.status, 404);
      const body = await readJson<{ success: boolean; error: { code: string } }>(apiNotFound);
      assert.equal(body.success, false);
      assert.equal(body.error.code, 'NOT_FOUND');
    });

    it('returns weak ETag on static UI files and 304 Not Modified on matching If-None-Match', async () => {
      const uiApp = createApp({ serveUiDir: tempUiDir });

      const firstRes = await uiApp.request('/assets/app.js');
      assert.equal(firstRes.status, 200);
      const etag = firstRes.headers.get('ETag');
      assert.ok(etag && /^W\/"\d+-\d+"$/.test(etag), `Unexpected ETag: ${etag}`);

      const notModified = await uiApp.request('/assets/app.js', {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(notModified.status, 304);
      assert.equal(notModified.headers.get('ETag'), etag);
      assert.equal(await notModified.text(), '');

      const missRes = await uiApp.request('/assets/app.js', {
        headers: { 'If-None-Match': 'W/"0-0"' },
      });
      assert.equal(missRes.status, 200);
    });

    it('compresses eligible responses and skips /api/chapters/image', async () => {
      const largeHtml = `<!doctype html><html><body>${'x'.repeat(2048)}</body></html>`;
      await writeFile(path.join(tempUiDir, 'large.html'), largeHtml, 'utf8');
      const uiApp = createApp({ serveUiDir: tempUiDir });

      const compressedRes = await uiApp.request('/large.html', {
        headers: { 'Accept-Encoding': 'gzip' },
      });
      assert.equal(compressedRes.status, 200);
      assert.equal(compressedRes.headers.get('Content-Encoding'), 'gzip');
      await compressedRes.arrayBuffer();

      const originalFetch = globalThis.fetch;
      try {
        globalThis.fetch = async () =>
          new Response(new Uint8Array(2048).fill(7), {
            status: 200,
            headers: { 'Content-Type': 'image/png', 'Content-Length': '2048' },
          });

        const imgRes = await uiApp.request(
          `/api/chapters/image?url=${encodeURIComponent('https://asuracomic.net/page1.png')}`,
          { headers: { 'Accept-Encoding': 'gzip' } },
        );
        assert.equal(imgRes.status, 200);
        assert.equal(imgRes.headers.get('Content-Encoding'), null);
        assert.equal(
          imgRes.headers.get('Cache-Control'),
          'public, max-age=86400, stale-while-revalidate=604800',
        );
        await imgRes.arrayBuffer();
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('Workstream 1: cache isolation, DB fallback guard, image limiter & logging', () => {
    it('deletes only the invalid SQLite scraper_cache entry without wiping sibling keys', async () => {
      const service = new ScraperService();
      const invalidUrl = 'https://asuracomic.net/comics/invalid-entry-series';
      const validUrl = 'https://asuracomic.net/comics/valid-sibling-series';
      const invalidKey = `provider:${Providers.AsuraScans}:details:${invalidUrl}`;
      const validKey = `provider:${Providers.AsuraScans}:details:${validUrl}`;

      ScraperService.clearCache({ provider: Providers.AsuraScans, operation: 'details' });

      // Seed an invalid entry (empty chapters) and a valid sibling entry in SQLite.
      setScraperCacheEntry({
        key: invalidKey,
        provider: Providers.AsuraScans,
        operation: 'details',
        payload: { id: invalidUrl, title: 'Broken', chapters: [] },
        ttlMs: 60_000,
      });
      setScraperCacheEntry({
        key: validKey,
        provider: Providers.AsuraScans,
        operation: 'details',
        payload: {
          id: validUrl,
          title: 'Valid Sibling',
          chapters: [{ chapterNumber: '1', chapterTitle: 'Ch 1', chapterUrl: `${validUrl}/chapter/1` }],
        },
        ttlMs: 60_000,
      });

      const originalFetch = globalThis.fetch;
      try {
        globalThis.fetch = async () => new Response('<html>bad</html>', { status: 502 });
        await assert.rejects(() => service.getSeriesDetails(invalidUrl, Providers.AsuraScans));
      } finally {
        globalThis.fetch = originalFetch;
      }

      assert.equal(getScraperCacheEntry(invalidKey), null);
      assert.ok(getScraperCacheEntry(validKey));
      ScraperService.clearCache({ provider: Providers.AsuraScans, operation: 'details' });
    });

    it('only falls back to DB provider_manga when hydrated chapters are non-empty, and skips upsert on RAM hits', async () => {
      const seriesUrl = 'https://asuracomic.net/comics/fallback-guard-test';
      const emptyUrl = 'https://asuracomic.net/comics/fallback-empty-test';

      ScraperService.clearCache();

      // 1) Empty-chapters DB row must NOT produce 200 OK fallback on scrape failure.
      upsertProviderManga({
        provider: Providers.AsuraScans,
        provider_id: emptyUrl,
        title: 'Empty Placeholder',
        chapters: [],
      });
      upsertAnilistManga({ id: 888111, title_romaji: 'Fallback Guard Series' });

      const originalFetch = globalThis.fetch;
      try {
        globalThis.fetch = async () => new Response('upstream error', { status: 502 });

        const emptyProviderRes = await app.request(
          `/api/manga/provider?provider=AsuraScans&id=${encodeURIComponent(emptyUrl)}`,
        );
        assert.equal(emptyProviderRes.status, 502);

        const emptyChaptersRes = await app.request(
          `/api/manga/888111/chapters?provider=AsuraScans&providerId=${encodeURIComponent(emptyUrl)}`,
        );
        assert.equal(emptyChaptersRes.status, 502);

        // 2) Non-empty DB row DOES fall back with 200 OK when live scrape fails.
        upsertProviderManga({
          provider: Providers.AsuraScans,
          provider_id: seriesUrl,
          title: 'Seeded Series',
          chapters: [
            {
              chapterNumber: '1',
              chapterTitle: 'Chapter 1',
              chapterUrl: `${seriesUrl}/chapter/1`,
              releaseDate: 'Today',
            },
          ],
        });

        const fallbackProviderRes = await app.request(
          `/api/manga/provider?provider=AsuraScans&id=${encodeURIComponent(seriesUrl)}`,
        );
        assert.equal(fallbackProviderRes.status, 200);
        const fallbackBody = await readJson<{
          success: boolean;
          data: { chapters: unknown[]; title: string };
        }>(fallbackProviderRes);
        assert.equal(fallbackBody.data.chapters.length, 1);

        const fallbackChaptersRes = await app.request(
          `/api/manga/888111/chapters?provider=AsuraScans&providerId=${encodeURIComponent(seriesUrl)}`,
        );
        assert.equal(fallbackChaptersRes.status, 200);

        // 3) RAM cache hit avoids synchronous upsertProviderManga() when DB row exists.
        const html = `
          <html>
            <head>
              <script type="application/ld+json">${JSON.stringify({
                '@context': 'https://schema.org',
                '@type': 'ComicSeries',
                name: 'Fresh Live Title',
                description: 'Desc',
                image: 'https://cdn.asurascans.com/cover.webp',
                genre: ['Action'],
              })}</script>
            </head>
            <body>
              <h1>Fresh Live Title</h1>
              <a href="/comics/fallback-guard-test/chapter/1"><span>Chapter 1</span><span>Today</span></a>
            </body>
          </html>`;
        globalThis.fetch = async () =>
          new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });

        const liveRes = await app.request(
          `/api/manga/provider?provider=AsuraScans&id=${encodeURIComponent(seriesUrl)}&refresh=true`,
        );
        assert.equal(liveRes.status, 200);
        assert.equal(
          getProviderMangaByProviderId(Providers.AsuraScans, seriesUrl)?.title,
          'Fresh Live Title',
        );

        // Mutate DB row title directly; a subsequent RAM cache hit must NOT overwrite it back.
        getDatabase()
          .query('UPDATE provider_manga SET title = ? WHERE provider = ? AND provider_id = ?')
          .run('Sentinel Title', Providers.AsuraScans, seriesUrl);

        const ramHitRes = await app.request(
          `/api/manga/provider?provider=AsuraScans&id=${encodeURIComponent(seriesUrl)}`,
        );
        assert.equal(ramHitRes.status, 200);
        assert.equal(
          getProviderMangaByProviderId(Providers.AsuraScans, seriesUrl)?.title,
          'Sentinel Title',
        );

        // If the DB row is deleted while RAM cache is warm, route restores it.
        getDatabase()
          .query('DELETE FROM provider_manga WHERE provider = ? AND provider_id = ?')
          .run(Providers.AsuraScans, seriesUrl);

        const restoredRes = await app.request(
          `/api/manga/provider?provider=AsuraScans&id=${encodeURIComponent(seriesUrl)}`,
        );
        assert.equal(restoredRes.status, 200);
        assert.equal(
          getProviderMangaByProviderId(Providers.AsuraScans, seriesUrl)?.title,
          'Fresh Live Title',
        );
      } finally {
        globalThis.fetch = originalFetch;
        ScraperService.clearCache();
      }
    });

    it('limits concurrent upstream image fetches to 6 per provider, respects AbortSignal, and skips fast image logs', async () => {
      const service = new ScraperService();
      const originalFetch = globalThis.fetch;
      let active = 0;
      let maxObserved = 0;
      const resolvers: Array<() => void> = [];

      try {
        // 1) Concurrency cap = 6 per provider + AbortSignal cancellation while queued.
        globalThis.fetch = async () => {
          active += 1;
          maxObserved = Math.max(maxObserved, active);
          await new Promise<void>((resolve) => {
            resolvers.push(resolve);
          });
          active -= 1;
          return new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { 'Content-Type': 'image/png', 'Content-Length': '3' },
          });
        };

        const inflight = Array.from({ length: 8 }, (_v, i) =>
          service.fetchImageBytes(
            `https://asuracomic.net/page-${i}.png`,
            Providers.AsuraScans,
          ),
        );

        // Give microtasks a turn to start the first 6 fetches.
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(maxObserved, 6);
        assert.equal(resolvers.length, 6);

        // Enqueue a 9th request and abort it while waiting in the semaphore queue.
        const abortCtrl = new AbortController();
        const abortedPromise = service.fetchImageBytes(
          'https://asuracomic.net/aborted.png',
          Providers.AsuraScans,
          undefined,
          { signal: abortCtrl.signal },
        );
        abortCtrl.abort();
        await assert.rejects(() => abortedPromise, /abort/i);

        // Drain the first 6, then the remaining 2.
        while (resolvers.length > 0 || active > 0) {
          const next = resolvers.shift();
          if (next) next();
          await new Promise((r) => setTimeout(r, 5));
        }

        const results = await Promise.all(inflight);
        assert.equal(results.length, 8);
        assert.equal(maxObserved, 6);

        // 2) Fast image requests do not pollute scraperLogger; failed ones do.
        const countImageEvents = () =>
          scraperLogger
            .list(200)
            .filter(
              (ev) => ev.provider === Providers.AsuraScans && ev.operation === 'image',
            ).length;

        const beforeFast = countImageEvents();
        globalThis.fetch = async () =>
          new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '3' },
          });

        const fastImgRes = await app.request(
          `/api/chapters/image?url=${encodeURIComponent('https://asuracomic.net/fast.jpg')}`,
        );
        assert.equal(fastImgRes.status, 200);
        await fastImgRes.arrayBuffer();

        const afterFast = countImageEvents();
        assert.equal(afterFast, beforeFast);

        globalThis.fetch = async () => new Response('nope', { status: 502 });
        const failImgRes = await app.request(
          `/api/chapters/image?url=${encodeURIComponent('https://asuracomic.net/fail.jpg')}`,
        );
        assert.equal(failImgRes.status, 502);

        const afterFail = countImageEvents();
        assert.equal(afterFail, beforeFast + 1);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('Web/LAN OAuth & remoteAddress pairing isolation', () => {
    it('merges CORS_ORIGIN and FRONTEND_URL for CORS and resolveReturnTo', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevCors = process.env.CORS_ORIGIN;
      const prevFrontend = process.env.FRONTEND_URL;
      const prevClientId = process.env.ANILIST_CLIENT_ID;
      const prevClientSecret = process.env.ANILIST_CLIENT_SECRET;

      process.env.NODE_ENV = 'production';
      process.env.CORS_ORIGIN = 'https://cors.example.com';
      process.env.FRONTEND_URL = 'https://frontend.example.com';
      process.env.ANILIST_CLIENT_ID = '12345';
      process.env.ANILIST_CLIENT_SECRET = 'secret-value';

      try {
        for (const origin of ['https://cors.example.com', 'https://frontend.example.com']) {
          const corsRes = await app.request('/health', { headers: { Origin: origin } });
          assert.equal(corsRes.headers.get('Access-Control-Allow-Origin'), origin);

          const loginRes = await app.request(
            `http://localhost:3001/api/auth/anilist/login?returnTo=${encodeURIComponent(origin)}`,
            { method: 'POST' },
          );
          assert.equal(loginRes.status, 200);
          const { data } = await readJson<{ data: { authUrl: string } }>(loginRes);
          const state = new URL(data.authUrl).searchParams.get('state') ?? '';
          const decoded = JSON.parse(
            Buffer.from(state.split('.')[0], 'base64url').toString('utf8'),
          ) as { returnTo?: string };
          assert.equal(decoded.returnTo, origin);
        }
      } finally {
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevCors === undefined) delete process.env.CORS_ORIGIN;
        else process.env.CORS_ORIGIN = prevCors;
        if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
        else process.env.FRONTEND_URL = prevFrontend;
        if (prevClientId === undefined) delete process.env.ANILIST_CLIENT_ID;
        else process.env.ANILIST_CLIENT_ID = prevClientId;
        if (prevClientSecret === undefined) delete process.env.ANILIST_CLIENT_SECRET;
        else process.env.ANILIST_CLIENT_SECRET = prevClientSecret;
      }
    });

    it('accepts ALLOWED_HOSTS origin in resolveReturnTo when TRUST_PROXY=true and rejects untrusted hosts', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevTrustProxy = process.env.TRUST_PROXY;
      const prevAllowedHosts = process.env.ALLOWED_HOSTS;
      const prevFrontend = process.env.FRONTEND_URL;
      const prevCors = process.env.CORS_ORIGIN;
      const prevClientId = process.env.ANILIST_CLIENT_ID;
      const prevClientSecret = process.env.ANILIST_CLIENT_SECRET;

      process.env.NODE_ENV = 'production';
      process.env.TRUST_PROXY = 'true';
      process.env.ALLOWED_HOSTS = 'manverse.example.com';
      process.env.FRONTEND_URL = 'https://fallback.example.com';
      delete process.env.CORS_ORIGIN;
      process.env.ANILIST_CLIENT_ID = '12345';
      process.env.ANILIST_CLIENT_SECRET = 'secret-value';

      try {
        const decodeReturnTo = async (candidate: string) => {
          const res = await app.request(
            `http://localhost:3001/api/auth/anilist/login?returnTo=${encodeURIComponent(candidate)}`,
            { method: 'POST' },
          );
          assert.equal(res.status, 200);
          const { data } = await readJson<{ data: { authUrl: string } }>(res);
          const state = new URL(data.authUrl).searchParams.get('state') ?? '';
          return (
            JSON.parse(Buffer.from(state.split('.')[0], 'base64url').toString('utf8')) as {
              returnTo?: string;
            }
          ).returnTo;
        };

        assert.equal(
          await decodeReturnTo('https://manverse.example.com'),
          'https://manverse.example.com',
        );
        assert.equal(
          await decodeReturnTo('https://evil-manverse.example.com'),
          'https://fallback.example.com',
        );
      } finally {
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrustProxy;
        if (prevAllowedHosts === undefined) delete process.env.ALLOWED_HOSTS;
        else process.env.ALLOWED_HOSTS = prevAllowedHosts;
        if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
        else process.env.FRONTEND_URL = prevFrontend;
        if (prevCors === undefined) delete process.env.CORS_ORIGIN;
        else process.env.CORS_ORIGIN = prevCors;
        if (prevClientId === undefined) delete process.env.ANILIST_CLIENT_ID;
        else process.env.ANILIST_CLIENT_ID = prevClientId;
        if (prevClientSecret === undefined) delete process.env.ANILIST_CLIENT_SECRET;
        else process.env.ANILIST_CLIENT_SECRET = prevClientSecret;
      }
    });

    it('keeps Tailscale/LAN callback errors on request origin when MANVERSE_SERVE_UI=true and skips tauri:// on web fallbacks', async () => {
      const prevServeUi = process.env.MANVERSE_SERVE_UI;
      const prevFrontend = process.env.FRONTEND_URL;
      const prevCors = process.env.CORS_ORIGIN;

      try {
        process.env.MANVERSE_SERVE_UI = 'true';
        process.env.FRONTEND_URL = 'http://192.168.1.50:3001';
        process.env.CORS_ORIGIN = 'tauri://localhost,http://localhost:3000';

        const tailscaleError = await app.request(
          'http://100.80.1.2:3001/api/auth/anilist/callback',
        );
        assert.equal(tailscaleError.status, 302);
        assert.equal(
          tailscaleError.headers.get('location'),
          'http://100.80.1.2:3001/?error=MISSING_CODE',
        );

        delete process.env.MANVERSE_SERVE_UI;
        delete process.env.FRONTEND_URL;
        process.env.CORS_ORIGIN = 'tauri://localhost,https://web.example.com';

        const webFallbackError = await app.request(
          'http://localhost:3001/api/auth/anilist/callback',
        );
        assert.equal(webFallbackError.status, 302);
        assert.equal(
          webFallbackError.headers.get('location'),
          'https://web.example.com/?error=MISSING_CODE',
        );

        // Windows Tauri origins (http/https://tauri.localhost) must never be chosen as OAuth redirect targets.
        process.env.CORS_ORIGIN = 'tauri://localhost,https://tauri.localhost,http://localhost:3000';
        const skipHttpsTauriLocalhost = await app.request(
          'http://localhost:3001/api/auth/anilist/callback',
        );
        assert.equal(skipHttpsTauriLocalhost.status, 302);
        assert.equal(
          skipHttpsTauriLocalhost.headers.get('location'),
          'http://localhost:3000/?error=MISSING_CODE',
        );

        for (const tauriOrigin of ['https://tauri.localhost', 'http://tauri.localhost']) {
          process.env.CORS_ORIGIN = tauriOrigin;
          const fallbackRes = await app.request(
            'http://127.0.0.1:3001/api/auth/anilist/callback',
          );
          assert.equal(fallbackRes.status, 302);
          const location = fallbackRes.headers.get('location') ?? '';
          assert.ok(
            !location.includes('tauri.localhost'),
            `Unexpected tauri.localhost fallback for ${tauriOrigin}: ${location}`,
          );
          assert.equal(location, 'http://127.0.0.1:3000/?error=MISSING_CODE');
        }
      } finally {
        if (prevServeUi === undefined) delete process.env.MANVERSE_SERVE_UI;
        else process.env.MANVERSE_SERVE_UI = prevServeUi;
        if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
        else process.env.FRONTEND_URL = prevFrontend;
        if (prevCors === undefined) delete process.env.CORS_ORIGIN;
        else process.env.CORS_ORIGIN = prevCors;
      }
    });

    it('completes full web OAuth flow (login -> callback -> exchange -> /me) without leaking anilistToken', async () => {
      const prevServeUi = process.env.MANVERSE_SERVE_UI;
      const prevLan = process.env.MANVERSE_LAN_ENABLED;
      const prevClientId = process.env.ANILIST_CLIENT_ID;
      const prevClientSecret = process.env.ANILIST_CLIENT_SECRET;
      const prevRedirectUri = process.env.ANILIST_REDIRECT_URI;
      const originalFetch = globalThis.fetch;

      process.env.MANVERSE_SERVE_UI = 'true';
      process.env.MANVERSE_LAN_ENABLED = 'true';
      process.env.ANILIST_CLIENT_ID = '12345';
      process.env.ANILIST_CLIENT_SECRET = 'secret-value';
      delete process.env.ANILIST_REDIRECT_URI;

      try {
        globalThis.fetch = async (input, init) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url.includes('anilist.co/api/v2/oauth/token')) {
            return new Response(
              JSON.stringify({
                access_token: 'upstream-secret-anilist-token',
                token_type: 'Bearer',
                expires_in: 3600,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (url.includes('graphql.anilist.co')) {
            const authHeader = new Headers(init?.headers).get('Authorization');
            assert.equal(authHeader, 'Bearer upstream-secret-anilist-token');
            return new Response(
              JSON.stringify({
                data: {
                  Viewer: {
                    id: 9876,
                    name: 'WebOAuthTester',
                    avatar: { large: 'https://s4.anilist.co/avatar.png' },
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        };

        const loginRes = await app.request(
          'http://100.80.1.2:3001/api/auth/anilist/login?returnTo=http://100.80.1.2:3001',
          { method: 'POST' },
        );
        assert.equal(loginRes.status, 200);
        const { data: loginData } = await readJson<{ data: { authUrl: string } }>(loginRes);
        const state = new URL(loginData.authUrl).searchParams.get('state') ?? '';
        assert.ok(state.length > 0);

        const callbackRes = await app.request(
          `http://100.80.1.2:3001/api/auth/anilist/callback?code=anilist-auth-code&state=${encodeURIComponent(state)}`,
        );
        assert.equal(callbackRes.status, 302);
        const location = callbackRes.headers.get('location') ?? '';
        const redirectTarget = new URL(location);
        assert.equal(redirectTarget.origin, 'http://100.80.1.2:3001');
        const exchangeCode = redirectTarget.searchParams.get('code') ?? '';
        assert.ok(exchangeCode.length >= 10);

        const exchangeRes = await app.request('/api/auth/exchange', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: exchangeCode }),
        });
        assert.equal(exchangeRes.status, 200);
        const { data: exchangeData } = await readJson<{ data: { token: string } }>(exchangeRes);
        assert.ok(exchangeData.token.length > 20);

        // Single-use exchange code cannot be replayed.
        const replayRes = await app.request('/api/auth/exchange', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: exchangeCode }),
        });
        assert.equal(replayRes.status, 401);

        const meRes = await app.request('/api/auth/me', {
          headers: { Authorization: `Bearer ${exchangeData.token}` },
        });
        assert.equal(meRes.status, 200);
        const meBody = await readJson<{ data: Record<string, unknown> }>(meRes);
        assert.equal(meBody.data.id, 9876);
        assert.equal(meBody.data.username, 'WebOAuthTester');
        assert.equal(meBody.data.isGuest, false);
        assert.equal('anilistToken' in meBody.data, false);
      } finally {
        globalThis.fetch = originalFetch;
        if (prevServeUi === undefined) delete process.env.MANVERSE_SERVE_UI;
        else process.env.MANVERSE_SERVE_UI = prevServeUi;
        if (prevLan === undefined) delete process.env.MANVERSE_LAN_ENABLED;
        else process.env.MANVERSE_LAN_ENABLED = prevLan;
        if (prevClientId === undefined) delete process.env.ANILIST_CLIENT_ID;
        else process.env.ANILIST_CLIENT_ID = prevClientId;
        if (prevClientSecret === undefined) delete process.env.ANILIST_CLIENT_SECRET;
        else process.env.ANILIST_CLIENT_SECRET = prevClientSecret;
        if (prevRedirectUri === undefined) delete process.env.ANILIST_REDIRECT_URI;
        else process.env.ANILIST_REDIRECT_URI = prevRedirectUri;
      }
    });

    it('isolates /api/auth/pair/claim rate limiting per remoteAddress even without TRUST_PROXY', async () => {
      const prevTrustProxy = process.env.TRUST_PROXY;
      delete process.env.TRUST_PROXY;

      try {
        const session = createAuthSession({
          userId: 'anilist:6161',
          anilistUserId: 6161,
          anilistToken: 'anilist-secret-6161',
          isGuest: false,
          ttlSeconds: 3600,
          encryptionSecret: TEST_JWT_SECRET,
        });
        const hostJwt = await signSessionJwt({
          sid: session.id,
          sub: session.user_id,
          id: 6161,
          username: 'RemoteAddrHost',
          isGuest: false,
        });

        const startRes = await app.request('/api/auth/pair/start', {
          method: 'POST',
          headers: { Authorization: `Bearer ${hostJwt}` },
        });
        assert.equal(startRes.status, 200);
        const { data: pair } = await readJson<{ data: { code: string } }>(startRes);

        const claimFromIp = (remoteAddress: string, code: string) =>
          app.fetch(
            new Request('http://localhost/api/auth/pair/claim', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code }),
            }),
            { remoteAddress },
          );

        for (let i = 0; i < 5; i += 1) {
          const bad = await claimFromIp('203.0.113.50', `ZZZZ-000${i}`);
          assert.equal(bad.status, 401);
        }

        const throttled = await claimFromIp('203.0.113.50', pair.code);
        assert.equal(throttled.status, 429);

        const otherIpClaim = await claimFromIp('203.0.113.51', pair.code);
        assert.equal(otherIpClaim.status, 200);
      } finally {
        if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrustProxy;
      }
    });

    it('falls back cleanly when CompressionStream is unavailable without throwing 500 on /health', async () => {
      const originalCompressionStream = globalThis.CompressionStream;
      Object.defineProperty(globalThis, 'CompressionStream', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      try {
        const healthRes = await app.request('/health', {
          headers: { 'Accept-Encoding': 'gzip, deflate' },
        });
        assert.equal(healthRes.status, 200);
        const healthBody = await readJson<{ success: boolean; data: { status: string } }>(healthRes);
        assert.equal(healthBody.success, true);
        assert.equal(healthBody.data.status, 'ok');

        const docsRes = await app.request('/api/openapi.json', {
          headers: { 'Accept-Encoding': 'gzip' },
        });
        assert.equal(docsRes.status, 200);
        assert.equal(docsRes.headers.get('Content-Encoding'), 'gzip');
        const { gunzipSync } = await import('node:zlib');
        const unzipped = gunzipSync(Buffer.from(await docsRes.arrayBuffer())).toString('utf8');
        const parsed = JSON.parse(unzipped) as { openapi?: string };
        assert.ok(parsed.openapi);
      } finally {
        Object.defineProperty(globalThis, 'CompressionStream', {
          configurable: true,
          writable: true,
          value: originalCompressionStream,
        });
      }
    });

    it('reports runtime browser and solver capabilities on GET /api/scraper/health and computes missing-browser reasons', async () => {
      const res = await app.request('/api/scraper/health');
      assert.equal(res.status, 200);
      const body = await readJson<{
        success: boolean;
        data: {
          capabilities?: {
            browserAvailable: boolean;
            browserName: string | null;
            solverMode: string;
            flareSolverrReachable: boolean;
            providers: Array<{
              provider: string;
              mode: string;
              requiresBrowser: boolean;
              available: boolean;
              reason?: string;
            }>;
          };
        };
      }>(res);
      assert.equal(body.success, true);
      assert.ok(body.data.capabilities);
      assert.equal(typeof body.data.capabilities.browserAvailable, 'boolean');
      assert.equal(body.data.capabilities.providers.length, 4);
      const asura = body.data.capabilities.providers.find((p) => p.provider === 'AsuraScans');
      assert.equal(asura?.available, true);
      assert.equal(asura?.requiresBrowser, false);

      const { ScraperService } = await import('./services/scraper-service.ts');
      const noBrowserAuto = await ScraperService.getRuntimeCapabilities({
        browserInfo: { available: false, executablePath: null, name: null },
        solverMode: 'auto',
        probeFlareSolverr: async () => false,
      });
      assert.equal(noBrowserAuto.browserAvailable, false);
      const toonily = noBrowserAuto.providers.find((p) => p.provider === 'Toonily');
      const mangagg = noBrowserAuto.providers.find((p) => p.provider === 'MangaGG');
      const mangafire = noBrowserAuto.providers.find((p) => p.provider === 'MangaFire');
      assert.equal(toonily?.available, false);
      assert.match(toonily?.reason ?? '', /Google Chrome.*Microsoft Edge/i);
      assert.equal(mangagg?.available, false);
      assert.equal(mangafire?.available, false);
      assert.match(mangafire?.reason ?? '', /PUPPETEER_EXECUTABLE_PATH/);
    });
  });
});

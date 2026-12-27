import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserPool } from './browser/pool.ts';
import { ProviderHttpClient } from './http/client.ts';
import {
  buildEzSolverLaunchArgs,
  isEzSolverHeadless,
  resolveEzSolverWindowMode,
  sanitizeHeadlessUserAgent,
} from './solvers/ezsolver/chrome.ts';
import { fetchTextWithClearance } from './solvers/fetch.ts';
import { createQueue } from './solvers/queue.ts';
import {
  AutoPageSolver,
  createPageSolver,
  FlareSolverrPageSolver,
  type PageSolver,
} from './solvers/index.ts';
import { ScraperError, type ScrapeContext } from './types.ts';

const URL_OK = 'https://toonily.com/serie/a/';
const challenge = async () =>
  new Response('<title>Just a moment...</title>', {
    status: 403,
    headers: { 'cf-mitigated': 'challenge' },
  });

function context(solver: PageSolver | undefined, fetchImpl = challenge): ScrapeContext {
  return { http: new ProviderHttpClient({ fetchImpl }), browser: new BrowserPool(), solver };
}

function fakeSolver(
  page: { url: string; html: string; status?: number },
  seen: string[] = [],
): PageSolver {
  return {
    id: 'fake',
    fetchPage: async (_provider, request) => {
      seen.push(request.url);
      return { status: 200, ...page };
    },
    fetchResource: async () => assert.fail('not used'),
    close: async () => {},
  };
}

const fetchWith = (ctx: ScrapeContext, url = URL_OK) =>
  fetchTextWithClearance(ctx, 'Toonily', url, { referer: 'https://toonily.com/' });

test('solvers are off unless MANVERSE_SOLVER asks for one', () => {
  assert.equal(createPageSolver({})?.id, 'flaresolverr');
  assert.equal(createPageSolver({ MANVERSE_SOLVER: '' })?.id, 'flaresolverr');
  assert.equal(createPageSolver({ MANVERSE_SOLVER: 'none' }), undefined);
  assert.equal(createPageSolver({ MANVERSE_SOLVER: 'FlareSolverr' })?.id, 'flaresolverr');
  assert.equal(createPageSolver({ MANVERSE_SOLVER: 'ezsolver' })?.id, 'ezsolver');
  assert.equal(createPageSolver({ MANVERSE_SOLVER: 'auto' })?.id, 'auto');
  assert.throws(() => createPageSolver({ MANVERSE_SOLVER: 'nope' }), /Unknown MANVERSE_SOLVER/);
});

test('the solver is used only after an HTTP challenge', async () => {
  const seen: string[] = [];
  const solver = fakeSolver({ url: URL_OK, html: '<title>Series</title>' }, seen);

  assert.equal(await fetchWith(context(solver, async () => new Response('plain'))), 'plain');
  assert.equal(seen.length, 0);
  assert.equal(await fetchWith(context(solver)), '<title>Series</title>');
  assert.deepEqual(seen, [URL_OK]);
});

test('the solver stays on the provider hosts and rejects unsolved pages', async () => {
  const offHost = fakeSolver({ url: 'https://eviltoonily.com/', html: '<title>x</title>' });
  await assert.rejects(fetchWith(context(offHost)), { code: 'INVALID_URL' });

  const seen: string[] = [];
  const solver = fakeSolver({ url: URL_OK, html: '<title>Just a moment...</title>' }, seen);
  await assert.rejects(fetchWith(context(solver), 'https://example.com/'), { code: 'INVALID_URL' });
  assert.equal(seen.length, 0);
  await assert.rejects(fetchWith(context(solver)), { code: 'CLOUDFLARE_CHALLENGE' });
});

test('FlareSolverr client reuses a session and takes turns', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  let active = 0;
  let peak = 0;
  const solver = new FlareSolverrPageSolver('http://127.0.0.1:8191', async (input, init) => {
    assert.equal(String(input), 'http://127.0.0.1:8191/v1');
    bodies.push(JSON.parse(String(init?.body)));
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return Response.json({ status: 'ok', solution: { url: URL_OK, status: 200, response: '<p>ok</p>' } });
  });

  const pages = await Promise.all([
    solver.fetchPage('Toonily', { url: URL_OK, cookies: [{ name: 'toonily-mature', value: '1' }] }),
    solver.fetchPage('Toonily', { url: URL_OK, method: 'POST' }),
  ]);
  assert.equal(pages[0].html, '<p>ok</p>');
  assert.equal(peak, 1);
  assert.equal(bodies[0].cmd, 'request.get');
  assert.equal(bodies[1].cmd, 'request.post');
  assert.equal(bodies[1].postData, '');
  assert.equal(bodies[0].session, 'manverse-toonily');
  assert.deepEqual(bodies[0].cookies, [{ name: 'toonily-mature', value: '1' }]);
  await solver.close();
  assert.equal(bodies[2].cmd, 'sessions.destroy');
});

test('FlareSolverr failures become structured errors', async () => {
  const failing = new FlareSolverrPageSolver(undefined, async () =>
    Response.json({ status: 'error', message: 'Timeout' }, { status: 500 }),
  );
  await assert.rejects(failing.fetchPage('Toonily', { url: URL_OK }), {
    code: 'UPSTREAM_ERROR',
    message: /Timeout/,
  });
  const down = new FlareSolverrPageSolver(undefined, async () => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(down.fetchPage('Toonily', { url: URL_OK }), { code: 'BROWSER_UNAVAILABLE' });
});

test('the real status from the solver becomes the matching error', async () => {
  const cases = [
    [404, 'NOT_FOUND', /404/],
    [429, 'RATE_LIMITED', /429/],
    [503, 'UPSTREAM_ERROR', /HTTP 503/],
    [521, 'UPSTREAM_ERROR', /server is not responding/],
  ] as const;
  for (const [status, code, message] of cases) {
    const solver = fakeSolver({ url: URL_OK, status, html: '' });
    await assert.rejects(fetchWith(context(solver)), { code, status, message });
  }
});

test('FlareSolverr client returns image bytes and their status', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const solver = new FlareSolverrPageSolver(undefined, async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({
      status: 'ok',
      solution: {
        url: 'https://data.tnlycdn.com/a.webp',
        status: 200,
        headers: { 'content-type': 'image/webp' },
        response: Buffer.from([1, 2, 255]).toString('base64'),
      },
    });
  });
  const image = await solver.fetchResource('Toonily', {
    url: 'https://data.tnlycdn.com/a.webp',
    pageUrl: URL_OK,
  });
  assert.deepEqual([...image.body], [1, 2, 255]);
  assert.equal(image.contentType, 'image/webp');
  assert.equal(bodies[0].cmd, 'request.resource');
  assert.equal(bodies[0].pageUrl, URL_OK);
});

test('an aborted caller is released, and the next task still waits its turn', async () => {
  const queue = createQueue();
  const order: string[] = [];
  let finish!: () => void;
  const controller = new AbortController();
  const first = queue(
    () => new Promise<void>((resolve) => (finish = resolve)).then(() => void order.push('first')),
    controller.signal,
  );
  const second = queue(async () => void order.push('second'));
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(first, { code: 'ABORTED' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, []);
  finish();
  await second;
  assert.deepEqual(order, ['first', 'second']);
});

test('AutoPageSolver falls back to lazy EzSolver on BROWSER_UNAVAILABLE and caches unreachable cooldown', async () => {
  let nowMs = 1_000;
  let flareCalls = 0;
  let flareDown = true;
  let ezCreated = 0;
  let ezClosed = 0;
  let flareClosed = 0;

  const flaresolverr: PageSolver = {
    id: 'flaresolverr',
    fetchPage: async (_provider, req) => {
      flareCalls += 1;
      if (flareDown) {
        throw new ScraperError('BROWSER_UNAVAILABLE', 'FlareSolverr down');
      }
      return { url: req.url, status: 200, html: '<title>FromFlare</title>' };
    },
    fetchResource: async (_provider, req) => {
      flareCalls += 1;
      if (flareDown) {
        throw new ScraperError('BROWSER_UNAVAILABLE', 'FlareSolverr down');
      }
      return {
        url: req.url,
        status: 200,
        contentType: 'image/png',
        body: new Uint8Array([9]),
      };
    },
    close: async () => {
      flareClosed += 1;
    },
  };

  const ezsolver: PageSolver = {
    id: 'ezsolver',
    fetchPage: async (_provider, req) => ({
      url: req.url,
      status: 200,
      html: '<title>FromEz</title>',
    }),
    fetchResource: async (_provider, req) => ({
      url: req.url,
      status: 200,
      contentType: 'image/webp',
      body: new Uint8Array([7, 8]),
    }),
    close: async () => {
      ezClosed += 1;
    },
  };

  const auto = new AutoPageSolver({
    flaresolverr,
    createEzSolver: () => {
      ezCreated += 1;
      return ezsolver;
    },
    cooldownMs: 60_000,
    now: () => nowMs,
  });

  // First call hits FlareSolverr, gets BROWSER_UNAVAILABLE, lazily constructs EzSolver, and delegates.
  assert.equal(ezCreated, 0);
  const page1 = await auto.fetchPage('Toonily', { url: URL_OK });
  assert.equal(page1.html, '<title>FromEz</title>');
  assert.equal(flareCalls, 1);
  assert.equal(ezCreated, 1);

  // Within the 60s cooldown, FlareSolverr is skipped for both fetchPage and fetchResource.
  nowMs += 30_000;
  const res1 = await auto.fetchResource('Toonily', { url: 'https://data.tnlycdn.com/1.webp' });
  assert.deepEqual([...res1.body], [7, 8]);
  assert.equal(flareCalls, 1);
  assert.equal(ezCreated, 1);

  // After cooldown expires, FlareSolverr is tried again and succeeds if back online.
  nowMs += 31_000;
  flareDown = false;
  const page2 = await auto.fetchPage('Toonily', { url: URL_OK });
  assert.equal(page2.html, '<title>FromFlare</title>');
  assert.equal(flareCalls, 2);

  await auto.close();
  assert.equal(flareClosed, 1);
  assert.equal(ezClosed, 1);
});

test('AutoPageSolver does not swallow non-connection solver errors', async () => {
  let ezCreated = 0;
  const flaresolverr: PageSolver = {
    id: 'flaresolverr',
    fetchPage: async () => {
      throw new ScraperError('UPSTREAM_ERROR', 'Site returned 500');
    },
    fetchResource: async () => assert.fail('not used'),
    close: async () => {},
  };

  const auto = new AutoPageSolver({
    flaresolverr,
    createEzSolver: () => {
      ezCreated += 1;
      return fakeSolver({ url: URL_OK, html: 'unused' });
    },
  });

  await assert.rejects(auto.fetchPage('Toonily', { url: URL_OK }), {
    code: 'UPSTREAM_ERROR',
    message: /Site returned 500/,
  });
  assert.equal(ezCreated, 0);
});

test('fetchTextWithClearance falls back to BrowserPool.harvestClearance when solver throws BROWSER_UNAVAILABLE', async () => {
  let httpCalls = 0;
  let harvested = 0;

  const http = new ProviderHttpClient({
    fetchImpl: async () => {
      httpCalls += 1;
      if (httpCalls === 1) {
        return new Response('<title>Just a moment...</title>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        });
      }
      return new Response('<html><title>Cleared Series</title></html>', { status: 200 });
    },
  });

  const browser = {
    harvestClearance: async () => {
      harvested += 1;
    },
  } as unknown as BrowserPool;

  const unavailableSolver: PageSolver = {
    id: 'flaresolverr',
    fetchPage: async () => {
      throw new ScraperError('BROWSER_UNAVAILABLE', 'Solver unreachable');
    },
    fetchResource: async () => assert.fail('not used'),
    close: async () => {},
  };

  const html = await fetchTextWithClearance(
    { http, browser, solver: unavailableSolver },
    'Toonily',
    URL_OK,
    { referer: 'https://toonily.com/' },
  );

  assert.equal(html, '<html><title>Cleared Series</title></html>');
  assert.equal(harvested, 1);
  assert.equal(httpCalls, 2);
});

test('EzSolver defaults to headful off-screen on desktop and honors headless/visible overrides', () => {
  assert.equal(resolveEzSolverWindowMode({}, 'win32'), 'offscreen');
  assert.equal(resolveEzSolverWindowMode({}, 'darwin'), 'offscreen');
  assert.equal(resolveEzSolverWindowMode({ DISPLAY: ':0' }, 'linux'), 'offscreen');
  assert.equal(resolveEzSolverWindowMode({}, 'linux'), 'headless');
  assert.equal(resolveEzSolverWindowMode({ MANVERSE_SOLVER_HEADLESS: 'true' }, 'win32'), 'headless');
  assert.equal(resolveEzSolverWindowMode({ MANVERSE_SOLVER_VISIBLE: 'true' }, 'win32'), 'visible');
  assert.equal(resolveEzSolverWindowMode({ MANVERSE_SOLVER_HEADLESS: 'false' }, 'win32'), 'visible');
  assert.equal(isEzSolverHeadless({}, 'win32'), false);
  assert.equal(isEzSolverHeadless({}, 'linux', false), true);

  const winDefaultArgs = buildEzSolverLaunchArgs('C:\\Temp\\ez', {}, 'win32');
  assert.ok(!winDefaultArgs.includes('--headless=new'));
  assert.ok(!winDefaultArgs.includes('--disable-gpu'));
  assert.ok(winDefaultArgs.includes('--window-position=-24000,-24000'));
  assert.ok(winDefaultArgs.includes('--window-size=1280,800'));
  assert.ok(winDefaultArgs.includes('--disable-backgrounding-occluded-windows'));
  assert.ok(winDefaultArgs.includes('--disable-blink-features=AutomationControlled'));
  assert.ok(winDefaultArgs.includes('--user-data-dir=C:\\Temp\\ez'));

  const macDefaultArgs = buildEzSolverLaunchArgs('/tmp/ez', {}, 'darwin');
  assert.ok(!macDefaultArgs.includes('--headless=new'));
  assert.ok(macDefaultArgs.includes('--window-position=-24000,-24000'));

  const linuxHeadlessArgs = buildEzSolverLaunchArgs('/tmp/ez', {}, 'linux');
  assert.ok(linuxHeadlessArgs.includes('--headless=new'));

  const winHeadlessArgs = buildEzSolverLaunchArgs(
    'C:\\Temp\\ez',
    { MANVERSE_SOLVER_HEADLESS: 'true' },
    'win32',
  );
  assert.ok(winHeadlessArgs.includes('--headless=new'));
  assert.ok(winHeadlessArgs.includes('--disable-gpu'));

  const visibleArgs = buildEzSolverLaunchArgs(
    'C:\\Temp\\ez',
    { MANVERSE_SOLVER_VISIBLE: 'true' },
    'win32',
  );
  assert.ok(!visibleArgs.includes('--headless=new'));
  assert.ok(!visibleArgs.includes('--window-position=-24000,-24000'));
  assert.ok(visibleArgs.includes('--window-size=1280,800'));

  assert.equal(
    sanitizeHeadlessUserAgent('Mozilla/5.0 HeadlessChrome/134.0.0.0 Safari/537.36'),
    'Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36',
  );
  assert.equal(
    sanitizeHeadlessUserAgent('Mozilla/5.0 HeadlessEdg/134.0.0.0 Safari/537.36'),
    'Mozilla/5.0 Edg/134.0.0.0 Safari/537.36',
  );
});

test('AutoPageSolver coalesces concurrent initial unreachable FlareSolverr probes', async () => {
  let flareCalls = 0;
  let ezCalls = 0;

  const auto = new AutoPageSolver({
    flaresolverr: {
      id: 'flaresolverr',
      fetchPage: async () => {
        flareCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        throw new ScraperError('BROWSER_UNAVAILABLE', 'FlareSolverr unreachable');
      },
      fetchResource: async () => assert.fail('not used'),
      close: async () => {},
    },
    createEzSolver: () => ({
      id: 'ezsolver',
      fetchPage: async (_provider, req) => {
        ezCalls += 1;
        return { url: req.url, status: 200, html: '<title>OK</title>' };
      },
      fetchResource: async () => assert.fail('not used'),
      close: async () => {},
    }),
  });

  const [a, b] = await Promise.all([
    auto.fetchPage('Toonily', { url: URL_OK }),
    auto.fetchPage('MangaGG', { url: 'https://mangagg.com/comic/a/' }),
  ]);

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(flareCalls, 1);
  assert.equal(ezCalls, 2);
});

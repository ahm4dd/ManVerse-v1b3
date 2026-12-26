import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserPool } from './browser/pool.ts';
import { ProviderHttpClient } from './http/client.ts';
import { fetchTextWithClearance } from './solvers/fetch.ts';
import { createQueue } from './solvers/queue.ts';
import { createPageSolver, FlareSolverrPageSolver, type PageSolver } from './solvers/index.ts';
import type { ScrapeContext } from './types.ts';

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

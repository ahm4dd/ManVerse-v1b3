/**
 * Contract test for a page solver, so a rewritten solver can be checked before
 * it is plugged into the app. Choose it the same way the app does:
 *
 *   MANVERSE_SOLVER=flaresolverr MANVERSE_SOLVER_URL=http://127.0.0.1:8191 node scripts/test-solver.ts
 *   MANVERSE_SOLVER=ezsolver node scripts/test-solver.ts
 *
 * The test serves its own pages on 127.0.0.1. For a solver in a container, set
 * SOLVER_TEST_HOST to the name it uses for this machine (host.docker.internal
 * with Docker Desktop).
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPageSolver } from '../packages/scrapers/src/index.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const referrers = new Map<string, string | undefined>();
const server = createServer((req, res) => {
  const url = req.url ?? '/';
  referrers.set(url, req.headers.referer);
  const html = (status: number, body: string) =>
    res.writeHead(status, { 'Content-Type': 'text/html' }).end(body);

  if (url === '/page') return html(200, '<title>page</title><p>marker-page</p>');
  if (url === '/missing') return html(404, '<title>missing</title><p>marker-404</p>');
  if (url === '/down') return html(521, '');
  if (url === '/moved') return res.writeHead(302, { Location: '/page' }).end();
  if (url === '/check') {
    if (req.headers.cookie?.includes('passed=1')) return html(200, '<title>real</title><p>marker-real</p>');
    return html(
      403,
      '<title>Just a moment...</title><script>setTimeout(()=>{document.cookie="passed=1";location.reload()},1500)</script>',
    );
  }
  if (url === '/form' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => html(200, `<title>posted</title><p>got:${body}</p>`));
    return;
  }
  if (url === '/image' || url === '/image-nostore') {
    return res
      .writeHead(200, {
        'Content-Type': 'image/png',
        ...(url === '/image-nostore' ? { 'Cache-Control': 'no-store' } : {}),
      })
      .end(PNG);
  }
  if (url === '/image-moved') return res.writeHead(302, { Location: '/image' }).end();
  return html(url === '/image-down' ? 521 : 200, '');
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const host = process.env.SOLVER_TEST_HOST || '127.0.0.1';
const base = `http://${host}:${(server.address() as AddressInfo).port}`;
const solver = createPageSolver({ MANVERSE_SOLVER: 'flaresolverr', ...process.env });
if (!solver) throw new Error('MANVERSE_SOLVER is "none": nothing to test');
console.log(`Testing page solver "${solver.id}"`);

// The provider only names the solver's session here.
const page = (path: string, method: 'GET' | 'POST' = 'GET', body?: string) =>
  solver.fetchPage('Toonily', { url: base + path, method, body });
const resource = (path: string, pageUrl?: string) =>
  solver.fetchResource('Toonily', { url: base + path, pageUrl });

const checks: Array<[string, () => Promise<void>]> = [
  ['page: status 200 and HTML', async () => {
    const result = await page('/page');
    assert.equal(result.status, 200);
    assert.match(result.html, /marker-page/);
  }],
  ['page: real 404', async () => {
    const result = await page('/missing');
    assert.equal(result.status, 404);
    assert.match(result.html, /marker-404/);
  }],
  ['page: empty 521 is not reported as success', async () => {
    const result = await page('/down');
    assert.equal(result.status, 521);
    assert.equal(result.html, '');
  }],
  ['page: final URL after a redirect', async () => {
    assert.equal((await page('/moved')).url, `${base}/page`);
  }],
  ['page: waits out a check, then reports 200', async () => {
    const result = await page('/check');
    assert.equal(result.status, 200);
    assert.match(result.html, /marker-real/);
  }],
  ['page: POST', async () => {
    await page('/page');
    const result = await page('/form', 'POST', 'action=list&manga=5');
    assert.equal(result.status, 200);
    assert.match(result.html, /got:action=list&(amp;)?manga=5/);
  }],
  ['resource: exact bytes, type and referrer', async () => {
    const result = await resource('/image', `${base}/chapter-1`);
    assert.equal(result.status, 200);
    assert.equal(result.contentType, 'image/png');
    assert.ok(Buffer.from(result.body).equals(PNG), 'bytes differ');
    assert.equal(referrers.get('/image'), `${base}/chapter-1`);
  }],
  ['resource: final URL after a redirect', async () => {
    const result = await resource('/image-moved');
    assert.equal(result.url, `${base}/image`);
    assert.ok(Buffer.from(result.body).equals(PNG), 'bytes differ');
  }],
  ['resource: no-store response', async () => {
    const result = await resource('/image-nostore');
    assert.ok(Buffer.from(result.body).equals(PNG), 'bytes differ');
  }],
  ['resource: real 521 with no body', async () => {
    const result = await resource('/image-down');
    assert.equal(result.status, 521);
    assert.equal(result.body.length, 0);
  }],
];

let failed = 0;
try {
  for (const [name, check] of checks) {
    const started = Date.now();
    try {
      await check();
      console.log(`  PASS ${name} (${Date.now() - started}ms)`);
    } catch (error) {
      failed += 1;
      console.log(`  FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
} finally {
  await solver.close();
  server.close();
  server.closeAllConnections();
}
console.log(`${checks.length - failed}/${checks.length} passed`);
if (failed) process.exitCode = 1;

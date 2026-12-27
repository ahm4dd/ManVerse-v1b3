import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { Providers, isAllowedImageUrl } from '@manverse/core';
import {
  type BrowserPool,
  parseDevToolsActivePort,
  readDevToolsActivePort,
  waitForDevToolsWsUrl,
} from './browser/pool.ts';
import { detectBrowserInfo, discoverBrowserExecutable } from './browser/discover.ts';
import { ProviderHttpClient, isCloudflareChallenge } from './http/client.ts';
import { CookieJar } from './http/cookie-jar.ts';
import { AsuraScansScraper } from './providers/asura.ts';
import {
  MangaFireScraper,
  dedupeMangaFireChapters,
  parseMangaFireChapterRows,
  parseMangaFireSearch,
  parseMangaFireSeries,
} from './providers/mangafire.ts';
import { MangaGGScraper } from './providers/mangagg.ts';
import { ToonilyScraper } from './providers/toonily.ts';
import { ScraperError, type ScrapeContext } from './types.ts';
import {
  normalizeUrl,
  parseChapterNumber,
  pickBestSrcset,
  sanitizeTitle,
} from './utils/html.ts';

function createForbiddenBrowserPool(): BrowserPool {
  return {
    withPage: async () => {
      throw new Error('BrowserPool MUST NOT be called on normal HTTP fixtures');
    },
    harvestClearance: async () => {
      throw new Error('BrowserPool.harvestClearance MUST NOT be called on normal HTTP fixtures');
    },
  } as unknown as BrowserPool;
}

function createMockContext(routes: Record<string, { body: string; status?: number; headers?: Record<string, string> }>): ScrapeContext {
  const http = new ProviderHttpClient({
    fetchImpl: async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const match = routes[url];
      if (!match) {
        return new Response(`Not found in mock: ${url}`, { status: 404 });
      }
      return new Response(match.body, {
        status: match.status ?? 200,
        headers: { 'content-type': 'text/html; charset=utf-8', ...(match.headers ?? {}) },
      });
    },
  });

  return { http, browser: createForbiddenBrowserPool(), timeoutMs: 5_000 };
}

describe('html parsing utilities', () => {
  it('normalizes urls safely without double slashes or data URIs', () => {
    assert.equal(normalizeUrl('/series/foo', 'https://asuracomic.net/'), 'https://asuracomic.net/series/foo');
    assert.equal(normalizeUrl('//gg.asuracomic.net/a.webp', 'https://asuracomic.net/'), 'https://gg.asuracomic.net/a.webp');
    assert.equal(normalizeUrl('data:image/png;base64,abc', 'https://asuracomic.net/'), '');
    assert.equal(normalizeUrl('javascript:alert(1)', 'https://asuracomic.net/'), '');
  });

  it('picks highest resolution srcset entry', () => {
    assert.equal(
      pickBestSrcset('https://cdn.test/small.jpg 400w, https://cdn.test/large.jpg 1200w, https://cdn.test/med.jpg 800w'),
      'https://cdn.test/large.jpg',
    );
    assert.equal(
      pickBestSrcset('https://cdn.test/1x.jpg 1x, https://cdn.test/2x.jpg 2x'),
      'https://cdn.test/2x.jpg',
    );
  });

  it('parses decimal chapters without concatenating season numbers', () => {
    assert.equal(parseChapterNumber('Season 2 Chapter 15.5'), '15.5');
    assert.equal(parseChapterNumber('Ch. 42'), '42');
    assert.equal(parseChapterNumber('Special', 'https://example.com/series/chapter-102.5'), '102.5');
  });

  it('sanitizes titles with valid single-escaped regexes', () => {
    assert.equal(sanitizeTitle('Read Solo Leveling Manhwa For Free'), 'Solo Leveling');
    assert.equal(sanitizeTitle('  Read: Tower   of God  Webtoon  '), 'Tower of God');
  });
});

describe('CookieJar and ProviderHttpClient', () => {
  it('stores cookies safely and blocks cross-domain injection', () => {
    const jar = new CookieJar();
    const headers = new Headers();
    headers.append('set-cookie', 'cf_clearance=ok123; Domain=.toonily.com; Path=/; Secure');
    headers.append('set-cookie', 'evil=1; Domain=attacker.com; Path=/');
    jar.setFromHeaders('https://toonily.com/home', headers);

    assert.equal(jar.getCookieHeader('https://toonily.com/serie/abc'), 'cf_clearance=ok123');
    assert.equal(jar.getCookieHeader('http://toonily.com/serie/abc'), ''); // Secure flag honored
    assert.equal(jar.getCookieHeader('https://attacker.com/'), '');
  });

  it('blocks SSRF redirects to loopback/private hosts', async () => {
    const http = new ProviderHttpClient({
      fetchImpl: async () =>
        new Response('', {
          status: 302,
          headers: { location: 'http://127.0.0.1:3001/health' },
        }),
    });

    await assert.rejects(
      () => http.fetchText('https://asuracomic.net/series/test'),
      (err: unknown) => err instanceof ScraperError && err.code === 'INVALID_URL',
    );
  });

  it('detects Cloudflare challenge responses cleanly', () => {
    assert.equal(isCloudflareChallenge(403, new Headers(), '<html><title>Just a moment...</title></html>'), true);
    assert.equal(isCloudflareChallenge(403, new Headers({ 'cf-mitigated': 'challenge' }), ''), true);
    assert.equal(isCloudflareChallenge(200, new Headers(), '<html>Normal page</html>'), false);
  });
});

describe('discoverBrowserExecutable', () => {
  it('finds Edge on Windows using proper single-backslash path.join', () => {
    const edge = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
    const found = discoverBrowserExecutable({
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice',
      env: { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      existsSync: (target) => target === edge,
      readdirSync: () => [],
    });
    assert.equal(found, edge);
  });

  it('finds Chrome on macOS and Puppeteer v24 chrome-linux64 on Linux', () => {
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    assert.equal(
      discoverBrowserExecutable({
        platform: 'darwin',
        homeDir: '/Users/alice',
        env: {},
        existsSync: (t) => t === macChrome,
        readdirSync: () => [],
      }),
      macChrome,
    );

    const linuxCached = '/home/alice/.cache/puppeteer/chrome/linux-134.0/chrome-linux64/chrome';
    assert.equal(
      discoverBrowserExecutable({
        platform: 'linux',
        homeDir: '/home/alice',
        env: {},
        existsSync: (t) => t === linuxCached,
        readdirSync: (dir) => (dir.endsWith('/chrome') ? ['linux-134.0'] : []),
      }),
      linuxCached,
    );
  });

  it('prefers Chrome before Edge on Windows, checks LOCALAPPDATA Edge, and honors CHROME_PATH after PUPPETEER_EXECUTABLE_PATH', () => {
    const winChrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const winEdge = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
    const localEdge = 'C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe';

    assert.equal(
      discoverBrowserExecutable({
        platform: 'win32',
        homeDir: 'C:\\Users\\Alice',
        env: { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
        existsSync: (target) => target === winChrome || target === winEdge,
        readdirSync: () => [],
      }),
      winChrome,
    );

    assert.equal(
      discoverBrowserExecutable({
        platform: 'win32',
        homeDir: 'C:\\Users\\Alice',
        env: { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
        existsSync: (target) => target === localEdge,
        readdirSync: () => [],
      }),
      localEdge,
    );

    assert.equal(
      discoverBrowserExecutable({
        platform: 'win32',
        homeDir: 'C:\\Users\\Alice',
        env: {
          PUPPETEER_EXECUTABLE_PATH: 'C:\\Custom\\puppeteer-chrome.exe',
          CHROME_PATH: 'C:\\Custom\\chrome.exe',
        },
        existsSync: (target) =>
          target === 'C:\\Custom\\puppeteer-chrome.exe' || target === 'C:\\Custom\\chrome.exe',
        readdirSync: () => [],
      }),
      'C:\\Custom\\puppeteer-chrome.exe',
    );

    assert.equal(
      discoverBrowserExecutable({
        platform: 'win32',
        homeDir: 'C:\\Users\\Alice',
        env: {
          CHROME_PATH: 'C:\\Custom\\chrome.exe',
        },
        existsSync: (target) => target === 'C:\\Custom\\chrome.exe' || target === winChrome,
        readdirSync: () => [],
      }),
      'C:\\Custom\\chrome.exe',
    );
  });

  it('detectBrowserInfo reports browser name and availability cleanly', () => {
    const missing = detectBrowserInfo({
      platform: 'win32',
      env: {},
      existsSync: () => false,
      readdirSync: () => [],
    });
    assert.deepEqual(missing, { available: false, executablePath: null, name: null });

    const edge = detectBrowserInfo({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
      existsSync: (t) => t.endsWith('msedge.exe'),
      readdirSync: () => [],
    });
    assert.equal(edge.available, true);
    assert.equal(edge.name, 'Microsoft Edge');
  });
});

describe('DevToolsActivePort discovery', () => {
  it('parses valid DevToolsActivePort contents and rejects incomplete or invalid ones', () => {
    assert.equal(
      parseDevToolsActivePort('54321\r\n/devtools/browser/abc-123\r\n'),
      'ws://127.0.0.1:54321/devtools/browser/abc-123',
    );
    assert.equal(parseDevToolsActivePort('54321\n'), null);
    assert.equal(parseDevToolsActivePort('not-a-port\n/devtools/browser/abc'), null);
    assert.equal(parseDevToolsActivePort('99999\n/devtools/browser/abc'), null);
    assert.equal(parseDevToolsActivePort('9222\ninvalid-path'), null);
  });

  it('reads DevToolsActivePort from disk and resolves waitForDevToolsWsUrl when stderr is silent', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'manverse-dtp-test-'));
    try {
      assert.equal(await readDevToolsActivePort(dir), null);

      const fakeProc = new EventEmitter() as ChildProcess;
      fakeProc.stderr = new PassThrough();

      const wsUrlPromise = waitForDevToolsWsUrl(fakeProc, dir, 3_000);
      await writeFile(
        path.join(dir, 'DevToolsActivePort'),
        '49152\n/devtools/browser/test-session-id\n',
        'utf8',
      );
      const wsUrl = await wsUrlPromise;
      assert.equal(wsUrl, 'ws://127.0.0.1:49152/devtools/browser/test-session-id');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('HTTP-first provider fixture tests (zero browser launches)', () => {
  it('AsuraScans parses modern asurascans.com Astro browse, ComicSeries JSON-LD, and chapter pages', async () => {
    const scraper = new AsuraScansScraper();
    const ctx = createMockContext({
      'https://asurascans.com/browse?search=solo%20leveling&page=1': {
        body: `
          <html><body>
            <div class="series-card" data-series-id="2064">
              <a href="/comics/solo-leveling-ragnarok-6e0e08db">
                <img src="https://cdn.asurascans.com/asura-images/covers/solo-leveling-ragnarok.webp" alt="Solo Leveling: Ragnarok" />
                <span>9.4</span>
              </a>
              <div>
                <a href="/comics/solo-leveling-ragnarok-6e0e08db"><h3>Solo Leveling: Ragnarok</h3></a>
                <span>78 Chs.</span>
                <span>ongoing</span>
              </div>
            </div>
            <button type="button">2</button>
          </body></html>`,
      },
      'https://asurascans.com/comics/solo-leveling-ragnarok-6e0e08db': {
        body: `
          <html>
            <head>
              <script type="application/ld+json">${JSON.stringify({
                '@context': 'https://schema.org',
                '@type': 'ComicSeries',
                name: 'Solo Leveling: Ragnarok',
                description: 'Sung Jinwoo sends Beru to awaken his son.',
                image: 'https://cdn.asurascans.com/asura-images/covers/solo-leveling-ragnarok.webp',
                genre: ['Action', 'Adventure', 'Fantasy'],
                author: { '@type': 'Person', name: 'Dangdo' },
                illustrator: { '@type': 'Person', name: 'Redice Studio' },
                aggregateRating: { ratingValue: '9.4', ratingCount: 89152 },
              })}</script>
            </head>
            <body>
              <h1>Solo Leveling: Ragnarok</h1>
              <p>Status: ongoing</p>
              <a href="/comics/solo-leveling-ragnarok-6e0e08db/chapter/1">First Chapter</a>
              <a href="/comics/solo-leveling-ragnarok-6e0e08db/chapter/12.5"><span>Chapter 12.5</span><span>Jan 1, 2026</span></a>
              <a href="/comics/solo-leveling-ragnarok-6e0e08db/chapter/1"><span>Chapter 1</span><span>Jul 31, 2024</span></a>
            </body>
          </html>`,
      },
      'https://asurascans.com/comics/solo-leveling-ragnarok-6e0e08db/chapter/12.5': {
        body: `
          <html><body>
            <header><img src="https://asurascans.com/images/logo.webp" alt="Site Logo" /></header>
            <main>
              <img src="https://cdn.asurascans.com/asura-images/covers/solo-leveling-ragnarok.webp" alt="Solo Leveling: Ragnarok" />
              <img src="https://cdn.asurascans.com/asura-images/chapters/solo-leveling-ragnarok/12.5/002.webp?v=1" alt="Page 2 - Chapter 12.5 - Solo Leveling: Ragnarok" />
              <img src="https://cdn.asurascans.com/asura-images/chapters/solo-leveling-ragnarok/12.5/001.webp?v=1" alt="Page 1 - Chapter 12.5 - Solo Leveling: Ragnarok" />
            </main>
          </body></html>`,
      },
    });

    const search = await scraper.search(ctx, 'solo leveling', 1);
    assert.equal(search.hasNextPage, true);
    assert.equal(search.results.length, 1);
    assert.equal(search.results[0].title, 'Solo Leveling: Ragnarok');
    assert.equal(search.results[0].id, 'https://asurascans.com/comics/solo-leveling-ragnarok-6e0e08db');
    assert.equal(search.results[0].rating, '9.4');
    assert.equal(search.results[0].status, 'ongoing');

    const details = await scraper.getSeriesDetails(
      ctx,
      'https://asurascans.com/comics/solo-leveling-ragnarok-6e0e08db',
    );
    assert.equal(details.title, 'Solo Leveling: Ragnarok');
    assert.equal(details.status, 'ongoing');
    assert.equal(details.author, 'Dangdo');
    assert.equal(details.artist, 'Redice Studio');
    assert.equal(details.followers, '89152');
    assert.deepEqual(details.genres, ['Action', 'Adventure', 'Fantasy']);
    assert.equal(details.chapters.length, 2);
    assert.equal(details.chapters[0].chapterNumber, '12.5');
    assert.equal(details.chapters[1].releaseDate, 'Jul 31, 2024');

    const pages = await scraper.getChapterPages(
      ctx,
      'https://asurascans.com/comics/solo-leveling-ragnarok-6e0e08db/chapter/12.5',
    );
    assert.equal(pages.length, 2);
    assert.equal(pages[0].page, 1);
    assert.equal(
      pages[0].img,
      'https://cdn.asurascans.com/asura-images/chapters/solo-leveling-ragnarok/12.5/001.webp?v=1',
    );
    assert.equal(pages.some((p) => p.img.includes('logo.webp') || p.img.includes('/covers/')), false);
  });

  it('MangaGG (Madara) parses search, AJAX details, and scoped chapter pages without logos', async () => {
    const scraper = new MangaGGScraper();
    const ctx = createMockContext({
      'https://mangagg.com/?s=hero+returns&post_type=wp-manga': {
        body: `
          <html><body>
            <div class="page-item-detail">
              <div class="item-thumb">
                <a href="https://mangagg.com/comic/hero-returns/"><img data-src="https://mangagg.com/cover.jpg" alt="Hero Returns"/></a>
              </div>
              <div class="post-title"><a href="https://mangagg.com/comic/hero-returns/">Read Hero Returns Manhwa For Free</a></div>
              <span class="score">4.8</span>
              <span class="chapter"><a href="/x">Ch. 90</a></span>
            </div>
          </body></html>`,
      },
      'https://mangagg.com/comic/hero-returns/': {
        body: `
          <html><body>
            <h1>Hero Returns</h1>
            <div class="summary_image"><img src="https://mangagg.com/cover.jpg" /></div>
            <div class="description-summary"><div class="summary__content">A hero returns.</div></div>
            <div id="manga-chapters-holder" data-id="999"></div>
          </body></html>`,
      },
      'https://mangagg.com/comic/hero-returns/ajax/chapters/': {
        body: `
          <ul>
            <li class="wp-manga-chapter"><a href="https://mangagg.com/comic/hero-returns/chapter-15.5/">Season 2 Chapter 15.5</a><span class="chapter-release-date">Today</span></li>
          </ul>`,
      },
      'https://mangagg.com/comic/hero-returns/chapter-15.5/': {
        body: `
          <html><body>
            <img src="https://mangagg.com/ads/banner.jpg" alt="Ad" />
            <div class="reading-content">
              <img class="wp-manga-chapter-img" data-src="https://mangagg.com/ch15/01.jpg" />
              <img class="wp-manga-chapter-img" srcset="https://mangagg.com/ch15/02-small.jpg 400w, https://mangagg.com/ch15/02-full.jpg 1200w" />
            </div>
          </body></html>`,
      },
    });

    const search = await scraper.search(ctx, 'hero returns');
    assert.equal(search.results[0].title, 'Hero Returns');

    const details = await scraper.getSeriesDetails(ctx, 'https://mangagg.com/comic/hero-returns/');
    assert.equal(details.chapters.length, 1);
    assert.equal(details.chapters[0].chapterNumber, '15.5');

    const pages = await scraper.getChapterPages(ctx, 'https://mangagg.com/comic/hero-returns/chapter-15.5/');
    assert.deepEqual(
      pages.map((p) => p.img),
      ['https://mangagg.com/ch15/01.jpg', 'https://mangagg.com/ch15/02-full.jpg'],
    );
  });

  it('Toonily (Madara) excludes ads/assets and picks highest-res srcset', async () => {
    const scraper = new ToonilyScraper();
    const ctx = createMockContext({
      'https://toonily.com/serie/demo/chapter-1/': {
        body: `
          <html>
            <head><link rel="stylesheet" href="https://tnlycdn.com/assets/style.css" /></head>
            <body>
              <img src="https://toonily.com/logo.png" alt="Logo" />
              <div class="reading-content">
                <img class="wp-manga-chapter-img" data-srcset="https://tnlycdn.com/p1-sm.jpg 320w, https://tnlycdn.com/p1-lg.jpg 1080w" />
              </div>
            </body>
          </html>`,
      },
    });

    const pages = await scraper.getChapterPages(ctx, 'https://toonily.com/serie/demo/chapter-1/');
    assert.deepEqual(
      pages.map((p) => p.img),
      ['https://tnlycdn.com/p1-lg.jpg'],
    );
  });

  it('Toonily searches with mature series included and without apostrophes', async () => {
    const seen: { url: string; cookie?: string }[] = [];
    const http = new ProviderHttpClient({
      fetchImpl: async (input, init) => {
        seen.push({ url: String(input), cookie: (init?.headers as Record<string, string>).Cookie });
        return new Response('<html></html>', { status: 200 });
      },
    });
    const ctx: ScrapeContext = { http, browser: createForbiddenBrowserPool() };

    await new ToonilyScraper().search(ctx, 'My Stepmother’s Friends: DON\'T TELL!');

    assert.deepEqual(seen, [
      {
        url: 'https://toonily.com/?s=My+Stepmother+Friends+DON+T+TELL&post_type=wp-manga',
        cookie: 'toonily-mature=1',
      },
    ]);
  });

  it('MangaFire parses rendered search rows, exact title first, with full-size covers', () => {
    const row = (slug: string, title: string) => `
      <a href="/title/${slug}" class="manga-row">
        <img class="manga-row__thumb" src="https://s.mfcdn.nl/images/poster/${slug}@100.webp">
        <div class="manga-row__body">
          <span class="manga-row__title">${title}</span>
          <span class="manga-row__stats"><span class="manga-row__chapter">Ch.78</span></span>
        </div>
      </a>`;
    const results = parseMangaFireSearch(
      row('ppx06-ragnarok', 'Solo Leveling: Ragnarok') + row('52x0-solo', 'Solo Leveling'),
      'solo leveling',
    );
    assert.deepEqual(
      results.map((r) => r.id),
      ['https://mangafire.to/title/52x0-solo', 'https://mangafire.to/title/ppx06-ragnarok'],
    );
    assert.equal(results[0].image, 'https://s.mfcdn.nl/images/poster/52x0-solo.webp');
    assert.equal(isAllowedImageUrl(results[0].image, Providers.MangaFire), true);
    assert.equal(results[0].chapters, 'Ch.78');
  });

  it('MangaFire puts the fuller of two series with the same title first', () => {
    // Made in Abyss: the fan-coloured copy is listed before the original.
    const row = (slug: string, chapter: string) => `
      <a href="/title/${slug}" class="manga-row">
        <span class="manga-row__title">Made in Abyss</span>
        <span class="manga-row__stats"><span class="manga-row__chapter">${chapter}</span><span>4 weeks ago</span></span>
      </a>`;
    const results = parseMangaFireSearch(
      row('z5pyp-made-in-abyss', 'Ch.52') + row('jpn-made-in-abysss', 'Ch.74.5'),
      'Made in Abyss',
    );
    assert.deepEqual(results.map((r) => r.chapters), ['Ch.74.5', 'Ch.52']);
  });

  it('MangaFire fails rather than return a chapter list that stopped early', async () => {
    let evaluations = 0;
    const page = {
      evaluateOnNewDocument: async () => {},
      goto: async () => ({ headers: () => ({}) }),
      waitForFunction: async () => {},
      content: async () => '<h1 class="hero__title">Demo</h1>',
      $eval: async () =>
        '<div class="chapters__list"><div class="chapter"><a class="chapter__num" href="/title/x/chapter/1"><span class="chapter__label">Ch. 1</span></a></div></div>',
      // First row's address, then "could not go on", then "but there is a later page".
      evaluate: async () => ['/title/x/chapter/1', false, true][evaluations++],
    };
    const browser = {
      withPage: async <T>(_opts: unknown, handler: (page: unknown) => Promise<T>) => handler(page),
    } as unknown as BrowserPool;
    await assert.rejects(
      new MangaFireScraper().getSeriesDetails(
        { http: new ProviderHttpClient(), browser },
        'https://mangafire.to/title/52x0-solo',
      ),
      (err: unknown) => err instanceof ScraperError && err.code === 'PARSE_ERROR',
    );
  });

  it('MangaFire keeps one upload per chapter number, preferring the official one', () => {
    const row = (id: string, label: string, extra = '') => `
      <div class="chapter">
        <a href="/title/52x0-solo/chapter/${id}" class="chapter__num">
          <span class="chapter__label">${label}</span>${extra}
        </a>
        <span class="chapter__time">1 year ago</span>
      </div>`;
    const chapters = dedupeMangaFireChapters(
      parseMangaFireChapterRows(
        row('a', 'Ch. 200.5') +
          row('b', 'Ch. 200', '<span class="chapter__name">Academy Arc</span>') +
          row('c', 'Ch. 200', '<span class="badge">Official</span>') +
          row('d', 'Ch. 0', '<span class="chapter__name">Chapter 0 - Prologue</span>'),
      ),
    );
    assert.deepEqual(
      chapters.map((c) => [c.chapterNumber, c.chapterUrl.split('/').pop()]),
      [['200.5', 'a'], ['200', 'c'], ['0', 'd']],
    );
    assert.equal(chapters[2].chapterTitle, 'Chapter 0 - Prologue');
    assert.equal(chapters[0].releaseDate, '1 year ago');
  });

  it('MangaFire parses the rendered series header', () => {
    const series = parseMangaFireSeries(
      `<div class="detail">
         <img class="hero__img" src="https://s.mfcdn.nl/images/poster/x.webp">
         <div class="hero__badges">
           <span class="badge">Manhwa</span>
           <span class="badge"><span class="badge__dot"></span>Finished</span>
         </div>
         <h1 class="hero__title">Solo Leveling</h1>
         <div class="hero__credits"><a href="/browse?authors=1">Chugong</a></div>
         <span class="hero__stat rating"><strong>9.2</strong>(669)</span>
         <span class="hero__stat">74.1K follows</span>
         <div class="synopsis__text">Gates opened.</div>
         <a href="/browse?genres_in=1">Action</a>
       </div>`,
      'https://mangafire.to/title/52x0-solo',
    );
    assert.equal(series.title, 'Solo Leveling');
    assert.equal(series.status, 'Finished');
    assert.equal(series.rating, '9.2');
    assert.equal(series.followers, '74.1K');
    assert.equal(series.author, 'Chugong');
    assert.deepEqual(series.genres, ['Action']);
  });

  it('MangaFire refuses to open a URL on another host', async () => {
    const scraper = new MangaFireScraper();
    await assert.rejects(
      scraper.getSeriesDetails(createMockContext({}), 'https://example.com/title/x'),
      { code: 'INVALID_URL' },
    );
  });

  it('MangaFire blocks heavy resources on search/details, aligns details deadline, and throws NOT_FOUND on zero chapters', async () => {
    const calls: Array<{ blockResources?: boolean; timeoutMs?: number }> = [];
    const createStubContext = (
      opts: {
        timeoutMs?: number;
        html?: string;
        chaptersHtml?: string;
        pageCount?: number;
      } = {},
    ): ScrapeContext => {
      const fakePage = {
        evaluateOnNewDocument: async () => {},
        goto: async () => ({ headers: () => ({}) }),
        waitForFunction: async () => {},
        waitForSelector: async () => {},
        content: async () =>
          opts.html ??
          '<div class="detail"><h1 class="hero__title">Demo Series</h1></div>',
        $eval: async (selector: string) => {
          if (selector === '.chapters__list') {
            return opts.chaptersHtml ?? '<div class="chapters__list"></div>';
          }
          return undefined;
        },
        $$eval: async (_selector: string, fn: (nodes: unknown[]) => unknown) => {
          const fakeNodes = Array.from({ length: opts.pageCount ?? 1 }, (_v, i) => ({
            dataset: { index: String(i) },
            querySelector: () => ({
              getAttribute: () => `https://s1.mfcdn3.xyz/pages/${i + 1}.jpg`,
            }),
          }));
          return fn(fakeNodes);
        },
        evaluate: async () => false,
        mouse: { wheel: async () => {} },
      };

      const browser = {
        withPage: async <T>(
          withOpts: { blockResources?: boolean; timeoutMs?: number },
          handler: (page: unknown) => Promise<T>,
        ) => {
          calls.push({ blockResources: withOpts.blockResources, timeoutMs: withOpts.timeoutMs });
          return handler(fakePage);
        },
      } as unknown as BrowserPool;

      return {
        http: new ProviderHttpClient(),
        browser,
        timeoutMs: opts.timeoutMs,
      };
    };

    const scraper = new MangaFireScraper();

    // search() enables blockResources: true
    await scraper.search(createStubContext({ html: '<html>No titles match</html>' }), 'solo');
    assert.equal(calls.at(-1)?.blockResources, true);

    // getSeriesDetails() throws NOT_FOUND when zero chapters are extracted, uses >= 75_000ms deadline, and caps at 90_000ms
    await assert.rejects(
      scraper.getSeriesDetails(
        createStubContext({ timeoutMs: 10_000 }),
        'https://mangafire.to/title/52x0-solo',
      ),
      (err: unknown) => err instanceof ScraperError && err.code === 'NOT_FOUND',
    );
    assert.equal(calls.at(-1)?.blockResources, true);
    assert.equal(calls.at(-1)?.timeoutMs, 75_000);

    await assert.rejects(
      scraper.getSeriesDetails(
        createStubContext({ timeoutMs: 120_000 }),
        'https://mangafire.to/title/52x0-solo',
      ),
      (err: unknown) => err instanceof ScraperError && err.code === 'NOT_FOUND',
    );
    assert.equal(calls.at(-1)?.timeoutMs, 90_000);

    // getChapterPages() keeps blockResources: false for layout-dependent strip scrolling
    const pages = await scraper.getChapterPages(
      createStubContext({ pageCount: 2 }),
      'https://mangafire.to/title/52x0-solo/chapter/c1',
    );
    assert.equal(pages.length, 2);
    assert.equal(calls.at(-1)?.blockResources, false);
  });
});

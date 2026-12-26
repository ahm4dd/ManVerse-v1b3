import { ProviderMetadata, Providers, type ProviderType } from '../packages/core/src/index.ts';
import {
  BrowserPool,
  ProviderHttpClient,
  ScraperFactory,
  createPageSolver,
  discoverBrowserExecutable,
  type PageSolver,
} from '../packages/scrapers/src/index.ts';

type Status = 'PASS' | 'NEEDS_BROWSER' | 'FAIL';

interface ProviderReport {
  provider: ProviderType;
  status: Status;
  search: { ok: boolean; count: number; sample?: string } | null;
  details: { ok: boolean; title?: string; chapters: number; status?: string } | null;
  chapter: { ok: boolean; pages: number; sampleUrl?: string } | null;
  image: { ok: boolean; httpStatus?: number; contentType?: string; bytes?: number } | null;
  error?: string;
  durationMs: number;
}

const ALL_PROVIDERS: ProviderType[] = [
  Providers.AsuraScans,
  Providers.MangaGG,
  Providers.Toonily,
  Providers.MangaFire,
];

function parseTargets(argv: string[]): ProviderType[] {
  const args = argv.filter((a) => !a.startsWith('--'));
  if (args.length === 0) return ALL_PROVIDERS;
  const targets: ProviderType[] = [];
  for (const arg of args) {
    const match = ALL_PROVIDERS.find((p) => p.toLowerCase() === arg.toLowerCase());
    if (!match) {
      throw new Error(`Unknown provider "${arg}". Valid options: ${ALL_PROVIDERS.join(', ')}`);
    }
    targets.push(match);
  }
  return targets;
}

async function testProvider(
  provider: ProviderType,
  browser: BrowserPool,
  solver: PageSolver | undefined,
  query: string,
): Promise<ProviderReport> {
  const t0 = Date.now();
  const report: ProviderReport = {
    provider,
    status: 'FAIL',
    search: null,
    details: null,
    chapter: null,
    image: null,
    durationMs: 0,
  };

  const scraper = ScraperFactory.createScraper(provider);
  const http = new ProviderHttpClient({
    provider,
    defaultReferer: ProviderMetadata[provider].referer,
  });
  const ctx = {
    http,
    browser,
    solver,
    // A solver drives a real browser, which is much slower than HTTP.
    signal: AbortSignal.timeout(solver ? 180_000 : 30_000),
    timeoutMs: 20_000,
  };

  try {
    const searchRes = await scraper.search(ctx, query, 1);
    const items = searchRes.results ?? [];
    report.search = {
      ok: items.length > 0,
      count: items.length,
      sample: items[0]?.title,
    };
    if (!items[0]) {
      report.error = 'Search returned 0 results';
      return report;
    }

    const details = await scraper.getSeriesDetails(ctx, items[0].id);
    const chapters = details.chapters ?? [];
    report.details = {
      ok: chapters.length > 0,
      title: details.title,
      chapters: chapters.length,
      status: details.status,
    };
    if (!chapters[0]) {
      report.error = 'Series details returned 0 chapters';
      return report;
    }

    const pages = await scraper.getChapterPages(ctx, chapters[0].chapterUrl);
    const firstUrl = pages[0]?.img;
    report.chapter = {
      ok: pages.length > 0 && Boolean(firstUrl),
      pages: pages.length,
      sampleUrl: firstUrl,
    };
    if (!firstUrl) {
      report.error = 'Chapter returned 0 page images';
      return report;
    }

    const imgRes = await http.fetchResponse(firstUrl, {
      referer: chapters[0].chapterUrl,
      timeoutMs: 15_000,
    });
    let httpStatus = imgRes.status;
    let contentType = (imgRes.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    let bytes = (await imgRes.arrayBuffer()).byteLength;
    // Same fallback as the app's image proxy.
    if (solver && imgRes.headers.get('cf-mitigated') === 'challenge') {
      const image = await solver.fetchResource(provider, {
        url: firstUrl,
        pageUrl: chapters[0].chapterUrl,
      });
      httpStatus = image.status;
      contentType = image.contentType;
      bytes = image.body.byteLength;
    }
    const isRaster = /^image\/(jpeg|jpg|png|webp|gif|avif)$/.test(contentType);
    report.image = {
      ok: httpStatus === 200 && isRaster && bytes > 100,
      httpStatus,
      contentType,
      bytes,
    };

    if (report.search.ok && report.details.ok && report.chapter.ok && report.image.ok) {
      report.status = 'PASS';
    } else {
      report.error = `Image fetch check failed (status=${httpStatus}, ct=${contentType}, bytes=${bytes})`;
    }
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const message = err instanceof Error ? err.message : String(err);
    report.status = code === 'BROWSER_UNAVAILABLE' ? 'NEEDS_BROWSER' : 'FAIL';
    report.error = code ? `${code}: ${message}` : message;
  } finally {
    report.durationMs = Date.now() - t0;
  }

  return report;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node ./scripts/test-providers-live.ts [AsuraScans|MangaGG|Toonily|MangaFire ...]');
    return;
  }

  const targets = parseTargets(args);
  const queryArg = args.find((a) => a.startsWith('--query='));
  const query = queryArg ? queryArg.slice('--query='.length) : 'solo';

  const browserPath = discoverBrowserExecutable();
  console.log(`[live-providers] System browser: ${browserPath ?? 'NONE (HTTP-only mode)'}`);
  console.log(`[live-providers] Testing: ${targets.join(', ')} (query="${query}")\n`);

  const browser = new BrowserPool();
  const solver = createPageSolver();
  console.log(`[live-providers] Page solver: ${solver?.id ?? 'none (set MANVERSE_SOLVER)'}`);
  const reports: ProviderReport[] = [];
  try {
    for (const provider of targets) {
      const report = await testProvider(provider, browser, solver, query);
      reports.push(report);
      console.log(JSON.stringify(report));
    }
  } finally {
    await browser.shutdown();
    await solver?.close();
  }

  console.log('\nSummary:');
  for (const r of reports) {
    const parts = [
      `${r.status.padEnd(13)}`,
      r.provider.padEnd(11),
      `search=${r.search?.count ?? 0}`,
      `chapters=${r.details?.chapters ?? 0}`,
      `pages=${r.chapter?.pages ?? 0}`,
      `img=${r.image ? `${r.image.httpStatus}/${r.image.contentType}/${r.image.bytes}B` : '-'}`,
      `(${r.durationMs}ms)`,
    ];
    if (r.error) parts.push(`— ${r.error}`);
    console.log(' ', parts.join(' '));
  }

  const hasFail = reports.some((r) => r.status === 'FAIL');
  if (hasFail) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

/**
 * MangaFire provider.
 *
 * MangaFire is a client-rendered app whose JSON API is signed and encrypted, so this
 * provider does not call it. It opens the site's own pages in an ordinary browser and
 * reads what they render. Selectors are the site's semantic class names.
 */

import { load } from 'cheerio';
import {
  ProviderMetadata,
  Providers,
  isAllowedImageUrl,
  isAllowedProviderUrl,
  type Manhwa,
  type ManhwaChapter,
  type SearchResult,
} from '@manverse/core';
import type { Page } from 'puppeteer-core';
import { ScraperError, type IProviderScraper, type ScrapeContext } from '../types.ts';
import { normalizeText, normalizeUrl, parseChapterNumber, sanitizeTitle } from '../utils/html.ts';

const META = ProviderMetadata[Providers.MangaFire];

const SEARCH_DEADLINE_MS = 30_000;
const DETAILS_DEADLINE_MS = 75_000;
const CHAPTER_DEADLINE_MS = 45_000;
const READY_TIMEOUT_MS = 15_000;
const PAGE_IMAGE_TIMEOUT_MS = 8_000;
/** Upper bound on chapter list pages (20 rows each). */
const MAX_CHAPTER_LIST_PAGES = 150;

const LEGACY_READ_PATH = /^\/read\/[^/]*\.([a-z0-9]+)\/[a-z-]+\/chapter-([\d.]+)\/?$/i;

interface ChapterRow {
  chapter: Manhwa['chapters'][number];
  official: boolean;
}

/** Covers are served as `<hash>@100.webp` thumbnails; drop the size suffix. */
function fullSizeCover(url: string): string {
  return url.replace(/@\d+(\.[a-z]+)$/i, '$1');
}

function scoreTitleMatch(title: string, query: string): number {
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const candidate = normalize(title);
  const q = normalize(query);
  if (!candidate || !q) return 0;
  if (candidate === q) return 100;
  let score = 0;
  if (candidate.startsWith(q)) score += 6;
  if (candidate.includes(q)) score += 4;
  const cTokens = candidate.split(' ');
  const qTokens = q.split(' ');
  const overlap = cTokens.filter((t) => qTokens.includes(t)).length;
  score += (overlap / Math.max(cTokens.length, qTokens.length)) * 3;
  score += Math.max(0, 2 - Math.abs(candidate.length - q.length) * 0.08);
  return score;
}

export function parseMangaFireSearch(html: string, query: string): SearchResult['results'] {
  const $ = load(html);
  const seen = new Set<string>();
  const results: SearchResult['results'] = [];

  $('a.manga-row').each((_i, el) => {
    const $row = $(el);
    const link = normalizeUrl($row.attr('href'), META.baseUrl);
    const title = sanitizeTitle(normalizeText($row.find('.manga-row__title').text()));
    if (!link || !title || seen.has(link)) return;
    seen.add(link);

    results.push({
      id: link,
      title,
      altTitles: [],
      headerForImage: { Referer: META.referer },
      image: fullSizeCover(
        normalizeUrl($row.find('img.manga-row__thumb').attr('src'), META.baseUrl),
      ),
      status: '',
      chapters: normalizeText($row.find('.manga-row__chapter').text()),
      rating: '',
    });
  });

  // The site lists fan-coloured copies under the same title, usually far behind the original.
  const latest = (item: SearchResult['results'][number]) =>
    Number(String(item.chapters ?? '').match(/\d+(?:\.\d+)?/)?.[0] ?? 0);
  return results
    .map((item) => ({ item, score: scoreTitleMatch(item.title, query) }))
    .sort((a, b) => b.score - a.score || latest(b.item) - latest(a.item))
    .map((entry) => entry.item);
}

export function parseMangaFireChapterRows(html: string): ChapterRow[] {
  const $ = load(html);
  const rows: ChapterRow[] = [];

  $('.chapter').each((_i, el) => {
    const $row = $(el);
    const chapterUrl = normalizeUrl($row.find('a.chapter__num').attr('href'), META.baseUrl);
    if (!chapterUrl) return;

    const label = normalizeText($row.find('.chapter__label').text());
    const chapterNumber = parseChapterNumber(label, '') || label;
    const name = normalizeText($row.find('.chapter__name').text());
    const official = $row
      .find('*')
      .toArray()
      .some((node) => normalizeText($(node).text()) === 'Official');

    rows.push({
      official,
      chapter: {
        chapterNumber,
        chapterTitle: /^chapter\s*\d/i.test(name)
          ? name
          : [`Chapter ${chapterNumber}`, name].filter(Boolean).join(' - '),
        chapterUrl,
        releaseDate: normalizeText($row.find('.chapter__time').text()),
      },
    });
  });

  return rows;
}

/** The site lists several uploads per chapter; keep one, preferring the official one. */
export function dedupeMangaFireChapters(rows: ChapterRow[]): Manhwa['chapters'] {
  const byNumber = new Map<string, ChapterRow>();
  for (const row of rows) {
    const key = row.chapter.chapterNumber;
    const existing = byNumber.get(key);
    if (!existing || (row.official && !existing.official)) byNumber.set(key, row);
  }
  return [...byNumber.values()].map((row) => row.chapter);
}

export function parseMangaFireSeries(html: string, url: string) {
  const $ = load(html);
  const text = (selector: string) => normalizeText($(selector).first().text());
  const names = (selector: string) =>
    $(selector)
      .map((_i, el) => normalizeText($(el).text()))
      .get()
      .filter(Boolean);

  const stats = names('.hero__stat');

  return {
    id: url,
    title: text('h1.hero__title'),
    description: text('.synopsis__text'),
    image: normalizeUrl($('img.hero__img').attr('src'), META.baseUrl),
    headerForImage: { Referer: META.referer },
    status: normalizeText($('.hero__badges .badge:has(.badge__dot)').first().text()) || 'Unknown',
    rating: text('.hero__stat.rating strong') || undefined,
    followers: stats.find((s) => /follows/i.test(s))?.replace(/\s*follows/i, '') ?? '',
    genres: names('.detail a[href*="genres_in="]'),
    author: names('.hero__credits a[href*="authors="]').join(', '),
    artist: names('.hero__credits a[href*="artists="]').join(', '),
    serialization: '',
    updatedOn: '',
  };
}

export class MangaFireScraper implements IProviderScraper {
  readonly provider = Providers.MangaFire;
  readonly baseUrl = META.baseUrl;
  readonly defaultReferer = META.referer;
  private readonly language: string;

  constructor(options?: { language?: string }) {
    this.language = options?.language?.trim() || 'en';
  }

  private get baseRoot(): string {
    return this.baseUrl.replace(/\/+$/, '');
  }

  private assertOwnUrl(url: string): void {
    if (!isAllowedProviderUrl(url, Providers.MangaFire)) {
      throw new ScraperError('INVALID_URL', `Not a MangaFire URL: ${url}`, {
        provider: this.provider,
        url,
      });
    }
  }

  /** Opens `url` with the site's reading preferences preset and runs `handler` on it. */
  private async render<T>(
    ctx: ScrapeContext,
    url: string,
    deadlineMs: number,
    handler: (page: Page) => Promise<T>,
    options?: { blockResources?: boolean },
  ): Promise<T> {
    this.assertOwnUrl(url);
    const blockResources = options?.blockResources ?? true;
    return ctx.browser.withPage(
      { signal: ctx.signal, timeoutMs: deadlineMs, blockResources },
      async (page) => {
      try {
        await page.evaluateOnNewDocument((language) => {
          const save = (key: string, state: object) =>
            localStorage.setItem(key, JSON.stringify({ state, version: 1 }));
          save('mf24.ui-preferences', { chapter_language: language, browse_view: 'list' });
          // Long strip mounts every page; the paged layout only keeps three.
          save('mf24.reader-settings', {
            manga: { reading_mode: 'strip' },
            webtoon: { reading_mode: 'strip' },
          });
        }, this.language);

        const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
        if (response?.headers()['cf-mitigated'] === 'challenge') {
          throw new ScraperError('CLOUDFLARE_CHALLENGE', 'MangaFire is showing a bot check', {
            provider: this.provider,
            url,
          });
        }
        return await handler(page);
      } catch (error) {
        if (error instanceof ScraperError) throw error;
        throw new ScraperError(
          'PARSE_ERROR',
          `MangaFire page did not render as expected: ${(error as Error).message}`,
          { provider: this.provider, url, cause: error },
        );
      }
    });
  }

  /**
   * Advances the chapter list. Uses a DOM click: coordinate clicks miss when the layout
   * shifts, and ElementHandle.click() stalls on this site. Returns false on the last page.
   */
  private async clickNextChapterPage(page: Page): Promise<boolean> {
    return page.evaluate(() => {
      const nav = document.querySelector('.chapters__panel .pagination');
      if (!nav) return false;
      const current = Number(nav.querySelector('[aria-current="page"]')?.textContent);
      const buttons = [...nav.querySelectorAll('button')];
      const next =
        buttons.find((b) => Number(b.textContent) === current + 1) ??
        buttons.find((b) => b.getAttribute('aria-label') === 'Next page');
      if (!next || next.disabled) return false;
      next.click();
      return true;
    });
  }

  private async hasLaterChapterPage(page: Page): Promise<boolean> {
    return page.evaluate(() => {
      const nav = document.querySelector('.chapters__panel .pagination');
      const current = Number(nav?.querySelector('[aria-current="page"]')?.textContent);
      return [...(nav?.querySelectorAll('button') ?? [])].some((b) => Number(b.textContent) > current);
    });
  }

  async search(ctx: ScrapeContext, term: string, page = 1): Promise<SearchResult> {
    const query = normalizeText(term);
    if (!query) return { currentPage: page, hasNextPage: false, results: [] };

    const url = new URL(`${this.baseRoot}/browse`);
    url.searchParams.set('keyword', query);
    if (page > 1) url.searchParams.set('page', String(page));

    return this.render(
      ctx,
      url.toString(),
      SEARCH_DEADLINE_MS,
      async (tab) => {
        await tab.waitForFunction(
          () =>
            Boolean(document.querySelector('a.manga-row')) ||
            document.body.textContent?.includes('No titles match'),
          { timeout: READY_TIMEOUT_MS },
        );
        const results = parseMangaFireSearch(await tab.content(), query);
        const hasNextPage = await tab.evaluate((currentPage) => {
          const buttons = [...document.querySelectorAll('.browse .pagination button')];
          return buttons.some(
            (b) =>
              Number(b.textContent) > currentPage ||
              (b.getAttribute('aria-label') === 'Next page' && !(b as HTMLButtonElement).disabled),
          );
        }, page);
        return { currentPage: page, hasNextPage, results };
      },
      { blockResources: true },
    );
  }

  async getSeriesDetails(ctx: ScrapeContext, url: string): Promise<Manhwa> {
    const deadlineMs = Math.min(90_000, Math.max(ctx.timeoutMs ?? 0, DETAILS_DEADLINE_MS));
    return this.render(
      ctx,
      url,
      deadlineMs,
      async (tab) => {
        await tab.waitForFunction(
          () => {
            const list = document.querySelector('.chapters__list');
            return Boolean(
              document.querySelector('h1.hero__title') &&
                list?.getAttribute('aria-busy') === 'false' &&
                list.textContent?.trim(),
            );
          },
          { timeout: READY_TIMEOUT_MS },
        );

        const series = parseMangaFireSeries(await tab.content(), url);
        const rows: ChapterRow[] = [];

        for (let listPage = 1; listPage <= MAX_CHAPTER_LIST_PAGES; listPage += 1) {
          rows.push(
            ...parseMangaFireChapterRows(await tab.$eval('.chapters__list', (el) => el.outerHTML)),
          );
          const firstHref = await tab.evaluate(
            () => document.querySelector('.chapters__list a')?.getAttribute('href') ?? '',
          );
          if (!(await this.clickNextChapterPage(tab))) {
            // A shortened list would be cached as if it were complete, so fail instead.
            if (await this.hasLaterChapterPage(tab)) {
              throw new ScraperError('PARSE_ERROR', `Chapter list stopped at page ${listPage}`, {
                provider: this.provider,
                url,
              });
            }
            break;
          }
          await tab.waitForFunction(
            (previous) => {
              const href = document.querySelector('.chapters__list a')?.getAttribute('href');
              return Boolean(href) && href !== previous;
            },
            { timeout: PAGE_IMAGE_TIMEOUT_MS, polling: 50 },
            firstHref,
          );
        }

        const chapters = dedupeMangaFireChapters(rows);
        if (chapters.length === 0) {
          throw new ScraperError('NOT_FOUND', 'No chapters found for this series on MangaFire', {
            provider: this.provider,
            url,
          });
        }

        return { ...series, chapters };
      },
      { blockResources: true },
    );
  }

  /** Maps a pre-redesign `/read/name.id/en/chapter-N` URL onto the current chapter URL. */
  private async resolveChapterUrl(ctx: ScrapeContext, url: string): Promise<string> {
    this.assertOwnUrl(url);
    const legacy = new URL(url).pathname.match(LEGACY_READ_PATH);
    if (!legacy) return url;

    const [, seriesId, chapterNumber] = legacy;
    const series = await this.getSeriesDetails(ctx, `${this.baseRoot}/title/${seriesId}`);
    const match = series.chapters.find((c) => c.chapterNumber === chapterNumber);
    if (!match) {
      throw new ScraperError('NOT_FOUND', `Chapter ${chapterNumber} no longer exists`, {
        provider: this.provider,
        url,
      });
    }
    return match.chapterUrl;
  }

  async getChapterPages(ctx: ScrapeContext, url: string): Promise<ManhwaChapter> {
    const chapterUrl = await this.resolveChapterUrl(ctx, url);

    // Keep stylesheets/images enabled here: virtualized strip scrolling and lazy `img[src]` mounting depend on layout.
    return this.render(
      ctx,
      chapterUrl,
      CHAPTER_DEADLINE_MS,
      async (tab) => {
        // Unnumbered `.reader-page` placeholders appear first; wait for the real ones.
        const PAGE = '.reader--strip .reader-page[data-index]';
        await tab.waitForSelector(PAGE, { timeout: READY_TIMEOUT_MS });
        const total = await tab.$$eval(PAGE, (nodes) => nodes.length);
        const sources = new Map<number, string>();

        // The reader only keeps images near the current position, so collect as we move.
        const collect = async () => {
          const found = await tab.$$eval(PAGE, (nodes) =>
            nodes.map((node) => [
              Number((node as HTMLElement).dataset.index),
              node.querySelector('img')?.getAttribute('src') ?? '',
            ]),
          );
          for (const [index, src] of found as Array<[number, string]>) {
            if (src) sources.set(index, src);
          }
        };

        await collect();
        for (let step = 0; step < total && sources.size < total; step += 1) {
          let target = 0;
          while (sources.has(target)) target += 1;

          await tab.$eval(`.reader-page[data-index="${target}"]`, (el) => el.scrollIntoView());
          await tab.mouse.wheel({ deltaY: 200 });
          await tab.waitForSelector(`.reader-page[data-index="${target}"] img[src]`, {
            timeout: PAGE_IMAGE_TIMEOUT_MS,
          });
          await collect();
        }

        const images = [...sources.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, src]) => normalizeUrl(src, this.baseUrl))
          .filter((src) => isAllowedImageUrl(src, Providers.MangaFire));

        // A partial chapter would be cached as if complete, so fail instead.
        if (total === 0 || images.length !== total) {
          throw new ScraperError('PARSE_ERROR', `Read ${images.length} of ${total} pages`, {
            provider: this.provider,
            url: chapterUrl,
          });
        }

        return images.map((img, i) => ({ page: i + 1, img, headerForImage: this.defaultReferer }));
      },
      { blockResources: false },
    );
  }
}

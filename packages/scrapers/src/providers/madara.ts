import { load } from 'cheerio';
import type { Manhwa, ManhwaChapter, ProviderType, SearchResult } from '@manverse/core';
import { fetchTextWithClearance } from '../solvers/fetch.ts';
import type { SiteCookie } from '../solvers/types.ts';
import type { IProviderScraper, ScrapeContext } from '../types.ts';
import {
  extractImageSrc,
  normalizeText,
  normalizeUrl,
  parseChapterNumber,
  sanitizeTitle,
} from '../utils/html.ts';

export interface MadaraProviderConfig {
  provider: ProviderType;
  baseUrl: string;
  defaultReferer: string;
  seriesUrlIncludes: readonly string[];
  maxAjaxPages?: number;
  /** Sent with every page request. */
  cookies?: SiteCookie[];
}

const MADARA_CHAPTER_IMAGE_SELECTOR =
  '.reading-content img, .wp-manga-chapter-img img, .wp-manga-chapter-img, .page-break img';

const MADARA_SEARCH_CARD_SELECTOR =
  '.c-tabs-item__content, .page-item-detail, .page-item-detail.manga, .manga-item';

export abstract class MadaraProvider implements IProviderScraper {
  readonly provider: ProviderType;
  readonly baseUrl: string;
  readonly defaultReferer: string;
  protected readonly seriesUrlIncludes: readonly string[];
  protected readonly maxAjaxPages: number;
  private readonly cookies?: SiteCookie[];

  constructor(config: MadaraProviderConfig) {
    this.provider = config.provider;
    this.baseUrl = config.baseUrl.endsWith('/') ? config.baseUrl : `${config.baseUrl}/`;
    this.defaultReferer = config.defaultReferer;
    this.seriesUrlIncludes = config.seriesUrlIncludes;
    this.maxAjaxPages = config.maxAjaxPages ?? 5;
    this.cookies = config.cookies;
  }

  /** The text sent to the site's own search, for sites that need it rewritten. */
  protected searchQuery(term: string): string {
    return term;
  }

  protected fetchTextWithClearance(
    ctx: ScrapeContext,
    url: string,
    opts?: { method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string>; referer?: string },
  ): Promise<string> {
    return fetchTextWithClearance(ctx, this.provider, url, {
      ...opts,
      cookies: this.cookies,
      referer: opts?.referer ?? this.defaultReferer,
    });
  }

  protected isSeriesUrl(url: string): boolean {
    if (!url || url.includes('/chapter')) return false;
    return this.seriesUrlIncludes.some((segment) => url.includes(segment));
  }

  async search(ctx: ScrapeContext, term: string, page = 1): Promise<SearchResult> {
    const trimmed = term.trim();
    if (!trimmed) {
      return { currentPage: page, hasNextPage: false, results: [] };
    }

    const encoded = encodeURIComponent(this.searchQuery(trimmed)).replace(/%20/g, '+');
    const targetUrl =
      page > 1
        ? `${this.baseUrl}page/${page}/?s=${encoded}&post_type=wp-manga`
        : `${this.baseUrl}?s=${encoded}&post_type=wp-manga`;

    const html = await this.fetchTextWithClearance(ctx, targetUrl);
    const $ = load(html);
    const seen = new Set<string>();
    const results: SearchResult['results'] = [];

    $(MADARA_SEARCH_CARD_SELECTOR).each((_idx, el) => {
      const $card = $(el);
      const $link = $card
        .find('.post-title a, .item-thumb a, h3 a, h4 a, a')
        .filter((_i, node) => {
          const href = normalizeUrl($(node).attr('href'), this.baseUrl);
          return this.isSeriesUrl(href);
        })
        .first();

      const link = normalizeUrl($link.attr('href'), this.baseUrl);
      if (!link || seen.has(link)) return;

      const $titleEl = $card.find('.post-title a, .post-title h3 a, h3 a, h4 a').first();
      const rawTitle =
        normalizeText($titleEl.text()) ||
        normalizeText($link.attr('title')) ||
        normalizeText($card.find('.item-thumb img').attr('alt'));
      const title = sanitizeTitle(rawTitle);
      const image = extractImageSrc($card.find('.item-thumb img, .tab-thumb img').first(), this.baseUrl);

      if (!title || !image) return;
      seen.add(link);

      const rating = normalizeText(
        $card
          .find('[property="ratingValue"], #averagerate, .post-total-rating, .score, .rating')
          .first()
          .text(),
      );
      const chapters = normalizeText(
        $card
          .find('.latest-chap a, .latest-chapter a, .chapter-item a, .post-total-chapter, .chapter')
          .first()
          .text(),
      );

      results.push({
        id: link,
        title,
        altTitles: [],
        headerForImage: { Referer: this.defaultReferer },
        image,
        status: '',
        chapters,
        rating,
      });
    });

    const hasNextPage = Boolean(
      $('link[rel="next"], a.next, a.page-numbers.next, a[rel="next"], a.pagination-next')
        .filter((_i, el) => {
          const style = $(el).attr('style') ?? '';
          return !style.includes('pointer-events:none');
        })
        .first().length,
    );

    return {
      currentPage: page,
      hasNextPage,
      results,
    };
  }

  protected parseChaptersFromHtml(html: string, baseUrl: string): Manhwa['chapters'] {
    const $ = load(html);
    const seen = new Set<string>();
    const chapters: Manhwa['chapters'] = [];

    $('li.wp-manga-chapter, .listing-chapters_wrap li, .chapter-list li').each((_idx, el) => {
      const $node = $(el);
      const $link = $node.find('a').first();
      const chapterUrl = normalizeUrl($link.attr('href'), baseUrl);
      if (!chapterUrl || seen.has(chapterUrl)) return;

      const rawTitle = normalizeText($link.text()) || normalizeText($node.text());
      if (!rawTitle) return;
      seen.add(chapterUrl);

      const chapterNumber = parseChapterNumber(rawTitle, chapterUrl) || rawTitle;
      const releaseDate = normalizeText(
        $node
          .find('.chapter-release-date, .chapter-release, .chapter-time, .post-on')
          .first()
          .text(),
      );

      chapters.push({
        chapterNumber,
        chapterTitle: rawTitle,
        chapterUrl,
        releaseDate,
      });
    });

    return chapters;
  }

  protected async fetchAjaxChapters(
    ctx: ScrapeContext,
    seriesUrl: string,
    mangaId: string,
  ): Promise<Manhwa['chapters']> {
    const seriesBase = seriesUrl.replace(/\/+$/, '');
    const seen = new Set<string>();
    const allChapters: Manhwa['chapters'] = [];

    for (let page = 1; page <= this.maxAjaxPages; page += 1) {
      const endpoint =
        page === 1 ? `${seriesBase}/ajax/chapters/` : `${seriesBase}/ajax/chapters/?t=${page}`;
      let html = '';
      try {
        html = await this.fetchTextWithClearance(ctx, endpoint, {
          method: 'POST',
          referer: seriesUrl,
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
        });
      } catch {
        // Fallback to GET if site rejects POST on ajax/chapters.
        try {
          html = await this.fetchTextWithClearance(ctx, endpoint, {
            method: 'GET',
            referer: seriesUrl,
            headers: { 'X-Requested-With': 'XMLHttpRequest' },
          });
        } catch {
          break;
        }
      }

      const pageChapters = this.parseChaptersFromHtml(html, `${seriesBase}/`);
      if (pageChapters.length === 0) break;

      let added = 0;
      for (const ch of pageChapters) {
        if (seen.has(ch.chapterUrl)) continue;
        seen.add(ch.chapterUrl);
        allChapters.push(ch);
        added += 1;
      }

      if (added === 0) break;

      const $ = load(html);
      const hasMore = $('a[data-page], .pagination a.next').toArray().some((el) => {
        const pageNum = Number.parseInt($(el).attr('data-page') ?? '', 10);
        return Number.isFinite(pageNum) && pageNum > page;
      });
      if (!hasMore) break;
    }

    if (allChapters.length > 0) {
      return allChapters;
    }

    // Legacy Madara wp-admin/admin-ajax.php fallback.
    if (!mangaId) return [];
    const params = new URLSearchParams({ action: 'manga_get_chapters', manga: mangaId });
    try {
      const html = await this.fetchTextWithClearance(ctx, `${this.baseUrl}wp-admin/admin-ajax.php`, {
        method: 'POST',
        referer: seriesUrl,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: params.toString(),
      });
      return this.parseChaptersFromHtml(html, `${seriesBase}/`);
    } catch {
      return [];
    }
  }

  async getSeriesDetails(ctx: ScrapeContext, url: string): Promise<Manhwa> {
    const html = await this.fetchTextWithClearance(ctx, url);
    const $ = load(html);

    const og = (prop: string) => normalizeText($(`meta[property="${prop}"]`).attr('content'));

    const title =
      normalizeText($('h1, .post-title h1, .manga-title h1').first().text()) || og('og:title');
    const image =
      extractImageSrc($('.summary_image img, .manga-thumbnail img').first(), this.baseUrl) ||
      normalizeUrl(og('og:image'), this.baseUrl);
    const description =
      normalizeText(
        $('.description-summary .summary__content, .summary__content, .description-summary')
          .first()
          .text(),
      ) || og('og:description');
    const genres = $('.genres-content a, .genres a, .tags-content a, .summary-content a[rel="tag"]')
      .map((_i, el) => normalizeText($(el).text()))
      .get()
      .filter(Boolean);

    let status = '';
    let rating = '';
    let followers = '';
    let author = '';
    let artist = '';
    let serialization = '';
    let updatedOn = '';

    $('.post-content_item, .summary-list li, .manga-info-row').each((_i, el) => {
      const $item = $(el);
      const label = normalizeText(
        $item.find('.summary-heading, .summary-label, .info-label').first().text(),
      ).toLowerCase();
      const value = normalizeText(
        $item.find('.summary-content, .summary-value, .info-value').first().text(),
      );
      if (!label || !value) return;
      if (label.includes('status')) status = value;
      else if (label.includes('rating')) rating = value;
      else if (label.includes('follow') || label.includes('view')) followers = value;
      else if (label.includes('author')) author = value;
      else if (label.includes('artist')) artist = value;
      else if (label.includes('serial')) serialization = value;
      else if (label.includes('updated')) updatedOn = value;
    });

    if (!rating) {
      rating = normalizeText($('[property="ratingValue"], #averagerate').first().text());
    }

    let chapters = this.parseChaptersFromHtml(html, url);
    if (chapters.length === 0) {
      const mangaId =
        $('div[id^="manga-chapters-holder"]').attr('data-id') ||
        $('#manga-chapters-holder').attr('data-id') ||
        '';
      chapters = await this.fetchAjaxChapters(ctx, url, mangaId);
    }

    return {
      id: url,
      title,
      description,
      image,
      headerForImage: { Referer: this.defaultReferer },
      status: status || 'Unknown',
      rating: rating || undefined,
      genres,
      chapters,
      followers,
      author,
      artist,
      serialization,
      updatedOn,
    };
  }

  protected extractImagesFromScripts($: ReturnType<typeof load>): string[] {
    const urls: string[] = [];
    const seen = new Set<string>();
    const push = (raw: string) => {
      const normalized = normalizeUrl(raw, this.baseUrl);
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      urls.push(normalized);
    };

    $('script').each((_i, el) => {
      const script = $(el).html() ?? '';
      if (!script) return;

      const preloadedMatch = script.match(/chapter_preloaded_images\s*=\s*(\[[\s\S]*?\])/i);
      if (preloadedMatch?.[1]) {
        try {
          const parsed = JSON.parse(preloadedMatch[1].replace(/,\s*]/g, ']')) as unknown;
          if (Array.isArray(parsed)) {
            for (const entry of parsed) {
              if (typeof entry === 'string') push(entry);
            }
          }
        } catch {
          // Ignore malformed inline script JSON.
        }
      }

      const tsMatch = script.match(/ts_reader\.run\((\{[\s\S]*?\})\);/i);
      if (tsMatch?.[1]) {
        try {
          const parsed = JSON.parse(tsMatch[1]) as {
            sources?: Array<{ images?: string[]; source?: string[] }>;
          };
          if (Array.isArray(parsed.sources)) {
            for (const source of parsed.sources) {
              for (const img of source.images ?? []) push(img);
              for (const img of source.source ?? []) push(img);
            }
          }
        } catch {
          // Ignore malformed ts_reader payload.
        }
      }
    });

    return urls;
  }

  async getChapterPages(ctx: ScrapeContext, url: string): Promise<ManhwaChapter> {
    const html = await this.fetchTextWithClearance(ctx, url);
    const $ = load(html);
    const seen = new Set<string>();
    const images: string[] = [];

    const push = (src: string) => {
      if (!src || seen.has(src)) return;
      seen.add(src);
      images.push(src);
    };

    $(MADARA_CHAPTER_IMAGE_SELECTOR).each((_i, el) => {
      const $el = $(el);
      if ($el.is('img')) {
        push(extractImageSrc($el, this.baseUrl));
      }
    });

    if (images.length === 0) {
      for (const src of this.extractImagesFromScripts($)) {
        push(src);
      }
    }

    return images.map((img, index) => ({
      page: index + 1,
      img,
      headerForImage: this.defaultReferer,
    }));
  }
}

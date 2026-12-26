import { load } from 'cheerio';
import {
  ProviderMetadata,
  Providers,
  isAllowedImageUrl,
  type Manhwa,
  type ManhwaChapter,
  type SearchResult,
} from '@manverse/core';
import { fetchTextWithClearance } from '../solvers/fetch.ts';
import { type IProviderScraper, type ScrapeContext } from '../types.ts';
import {
  extractImageSrc,
  normalizeText,
  normalizeUrl,
  parseChapterNumber,
} from '../utils/html.ts';

const META = ProviderMetadata[Providers.AsuraScans];

const CTA_CHAPTER_TEXT_RE = /^(?:(?:first|latest|new)\s+chapter|start\s+reading)$/i;
const NON_PAGE_IMAGE_RE = /\/covers\/|\/banners\/|logo|icon|avatar|poster/i;
const STATUS_VALUE_RE = /(ongoing|completed|hiatus|dropped|season\s+end|coming\s+soon)/i;

interface ComicSeriesJsonLd {
  '@type'?: string | string[];
  name?: string;
  description?: string;
  image?: string | { url?: string };
  genre?: string | string[];
  author?: string | { name?: string };
  illustrator?: string | { name?: string };
  aggregateRating?: { ratingValue?: string | number; ratingCount?: string | number };
}

function extractLdName(field: string | { name?: string } | undefined): string {
  if (!field) return '';
  if (typeof field === 'string') return normalizeText(field);
  return normalizeText(field.name);
}

function extractComicSeriesJsonLd($: ReturnType<typeof load>): ComicSeriesJsonLd | null {
  let found: ComicSeriesJsonLd | null = null;
  $('script[type="application/ld+json"]').each((_i, el) => {
    if (found) return;
    const raw = $(el).html();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as ComicSeriesJsonLd;
        const types = Array.isArray(obj['@type']) ? obj['@type'] : [obj['@type']];
        if (types.includes('ComicSeries')) {
          found = obj;
          return;
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks on the page.
    }
  });
  return found;
}

export class AsuraScansScraper implements IProviderScraper {
  readonly provider = Providers.AsuraScans;
  readonly baseUrl = META.baseUrl;
  readonly defaultReferer = META.referer;

  private fetchTextWithClearance(ctx: ScrapeContext, url: string): Promise<string> {
    return fetchTextWithClearance(ctx, this.provider, url, { referer: this.defaultReferer });
  }

  async search(ctx: ScrapeContext, term: string, page = 1): Promise<SearchResult> {
    const trimmed = term.trim();
    if (!trimmed) {
      return { currentPage: page, hasNextPage: false, results: [] };
    }

    const encoded = encodeURIComponent(trimmed);
    const targetUrl = `${this.baseUrl}browse?search=${encoded}&page=${page}`;
    const html = await this.fetchTextWithClearance(ctx, targetUrl);
    const $ = load(html);

    const seen = new Set<string>();
    const results: SearchResult['results'] = [];

    // Primary: modern Astro .series-card layout on asurascans.com/browse
    $('.series-card').each((_i, el) => {
      const $card = $(el);
      const $link = $card
        .find('a[href*="/comics/"], a[href*="/series/"]')
        .filter((_idx, node) => {
          const href = $(node).attr('href') ?? '';
          return !href.includes('/chapter/') && !/^\/?(?:browse\/)?comics\/?$/i.test(href);
        })
        .first();

      const rawHref = $link.attr('href') ?? '';
      const link = normalizeUrl(rawHref, this.baseUrl);
      if (!link || seen.has(link)) return;

      const $img = $card.find('img').first();
      const image = extractImageSrc($img, this.baseUrl);
      if (!image) return;

      const spans = $card
        .find('span')
        .map((_idx, node) => normalizeText($(node).text()))
        .get()
        .filter(Boolean);

      const title =
        normalizeText($card.find('h3, h2').first().text()) ||
        normalizeText($img.attr('alt')) ||
        '';
      if (!title) return;

      const status =
        spans.find((s) => /^(ongoing|completed|hiatus|dropped|season\s+end|coming\s+soon)$/i.test(s)) ??
        '';
      const chapters =
        spans.find((s) => /\b(?:\d+\s+(?:chs\.?|chapters?)|chapter\s+\d+)\b/i.test(s)) ?? '';
      const rating = spans.find((s) => /^\d+(?:\.\d+)?$/.test(s)) ?? '';

      seen.add(link);
      results.push({
        id: link,
        title,
        altTitles: [],
        headerForImage: { Referer: this.defaultReferer },
        image,
        status,
        chapters,
        rating,
      });
    });

    // Fallback: legacy asuracomic.net anchor card markup
    if (results.length === 0) {
      $('a[href^="series/"], a[href^="/series/"], a[href*="/series/"]').each((_i, el) => {
        const $anchor = $(el);
        const rawHref = $anchor.attr('href') ?? '';
        if (rawHref.includes('/chapter/')) return;
        const link = normalizeUrl(rawHref, this.baseUrl);
        if (!link || seen.has(link)) return;

        const $img = $anchor.find('img').first();
        const image = extractImageSrc($img, this.baseUrl);
        if (!image) return;

        const spans = $anchor
          .find('span, h2, h3')
          .map((_idx, node) => normalizeText($(node).text()))
          .get()
          .filter(Boolean);

        const title =
          normalizeText($anchor.find('h3, h2, .font-bold').first().text()) ||
          normalizeText($img.attr('alt')) ||
          spans[0] ||
          '';
        if (!title) return;

        const status =
          spans.find((s) => /^(ongoing|completed|hiatus|dropped|season end)$/i.test(s)) ?? '';
        const chapters = spans.find((s) => /chapter\s+\d+/i.test(s)) ?? '';
        const rating = spans.find((s) => /^\d+(?:\.\d+)?$/.test(s)) ?? '';

        seen.add(link);
        results.push({
          id: link,
          title,
          altTitles: [],
          headerForImage: { Referer: this.defaultReferer },
          image,
          status,
          chapters,
          rating,
        });
      });
    }

    const nextPageText = String(page + 1);
    const hasNextPage = $('a, button')
      .toArray()
      .some((el) => {
        const $el = $(el);
        if ($el.attr('disabled') !== undefined) return false;
        if ($el.attr('aria-disabled') === 'true') return false;
        const style = $el.attr('style') ?? '';
        if (style.includes('pointer-events:none')) return false;

        const tag = el.tagName?.toLowerCase();
        const href = $el.attr('href') ?? '';
        const text = normalizeText($el.text());

        if (tag === 'a') {
          if (!href || href === '#') return false;
          return (
            $el.attr('rel') === 'next' ||
            /^next\b/i.test(text) ||
            href.includes(`page=${page + 1}`)
          );
        }

        // Astro pagination renders page numbers and Next as <button>
        return /^next\b/i.test(text) || text === nextPageText;
      });

    return {
      currentPage: page,
      hasNextPage,
      results,
    };
  }

  async getSeriesDetails(ctx: ScrapeContext, url: string): Promise<Manhwa> {
    const html = await this.fetchTextWithClearance(ctx, url);
    const $ = load(html);
    const ld = extractComicSeriesJsonLd($);

    const og = (prop: string) => normalizeText($(`meta[property="${prop}"]`).attr('content'));
    const ldImage =
      typeof ld?.image === 'string'
        ? ld.image
        : ld?.image && typeof ld.image === 'object'
          ? (ld.image.url ?? '')
          : '';

    const title =
      normalizeText(ld?.name) ||
      normalizeText($('h1').first().text()) ||
      normalizeText($('nav a[href*="/comics/"], nav a[href*="/series/"]').last().text()) ||
      og('og:title');

    const image =
      extractImageSrc($('img[src*="/covers/"], img[alt="poster"], main img[alt*="cover" i]').first(), this.baseUrl) ||
      normalizeUrl(ldImage, this.baseUrl) ||
      normalizeUrl(og('og:image'), this.baseUrl);

    let description = normalizeText(ld?.description);
    if (!description) {
      $('h2, h3, h4').each((_i, el) => {
        if (description) return;
        if (/synopsis|summary|description/i.test(normalizeText($(el).text()))) {
          description = normalizeText($(el).next().text());
        }
      });
    }
    if (!description) {
      description = normalizeText($('meta[name="description"]').attr('content')) || og('og:description');
    }

    let status = '';
    let rating = ld?.aggregateRating?.ratingValue != null ? String(ld.aggregateRating.ratingValue) : '';
    let followers = ld?.aggregateRating?.ratingCount != null ? String(ld.aggregateRating.ratingCount) : '';
    let author = extractLdName(ld?.author);
    let artist = extractLdName(ld?.illustrator);
    let serialization = '';
    let updatedOn = '';

    $('p, span, div, h3, dt').each((_i, el) => {
      const $el = $(el);
      if ($el.children().length > 0) return;
      const rawText = normalizeText($el.text());

      // Modern Astro inline "Status: ongoing"
      const inlineStatus = rawText.match(/^status:\s*(.+)$/i);
      if (inlineStatus?.[1] && !status) {
        const matched = inlineStatus[1].match(STATUS_VALUE_RE);
        status = matched ? matched[1] : inlineStatus[1];
        return;
      }

      const label = rawText.toLowerCase();
      const value = normalizeText($el.next().text());
      if (!value) return;
      if (label === 'status' && !status) status = value;
      else if (label === 'author' && !author) author = value;
      else if (label === 'artist' && !artist) artist = value;
      else if (label === 'serialization' && !serialization) serialization = value;
      else if (label === 'updated on' && !updatedOn) updatedOn = value;
    });

    if (!rating) {
      const ratingMatch = $('span.ml-1, [data-testid="rating"], [itemprop="ratingValue"]')
        .first()
        .text()
        .match(/(\d+(?:\.\d+)?)/);
      if (ratingMatch?.[1]) rating = ratingMatch[1];
    }

    if (!followers) {
      const bodyText = normalizeText($('main').text() || $('body').text());
      const followersMatch = bodyText.match(/([\d,]+)\s+people/i);
      if (followersMatch?.[1]) followers = followersMatch[1].replace(/,/g, '');
    }

    const ldGenres = Array.isArray(ld?.genre)
      ? ld.genre.map((g) => normalizeText(g)).filter(Boolean)
      : typeof ld?.genre === 'string' && ld.genre.trim()
        ? [normalizeText(ld.genre)]
        : [];

    const genres =
      ldGenres.length > 0
        ? Array.from(new Set(ldGenres))
        : Array.from(
            new Set(
              $('a[href*="genre"], button[data-genre], .genres a')
                .map((_i, el) => normalizeText($(el).text()))
                .get()
                .filter(Boolean),
            ),
          );

    const seenChapters = new Set<string>();
    const chapters: Manhwa['chapters'] = [];
    $('a[href*="/chapter/"]').each((_i, el) => {
      const $link = $(el);
      const rawText = normalizeText($link.text());
      // Skip duplicate "First Chapter" / "Latest Chapter" CTA buttons so we keep the real chapter row.
      if (CTA_CHAPTER_TEXT_RE.test(rawText)) return;

      const rawHref = $link.attr('href') ?? '';
      const chapterUrl = normalizeUrl(rawHref, this.baseUrl);
      if (!chapterUrl || seenChapters.has(chapterUrl)) return;
      seenChapters.add(chapterUrl);

      const chapterText =
        normalizeText($link.find('h3, h4, span').first().text()) || rawText;
      const chapterNumber = parseChapterNumber(chapterText, chapterUrl);
      const releaseDate = normalizeText($link.find('h3, span, time').last().text());

      chapters.push({
        chapterNumber,
        chapterTitle: '',
        chapterUrl,
        releaseDate: releaseDate !== chapterText ? releaseDate : '',
      });
    });

    return {
      id: url,
      title,
      description,
      image,
      headerForImage: { Referer: this.defaultReferer },
      status,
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

  private extractChapterImagesFromHtml(html: string): string[] {
    const urls: string[] = [];
    const seen = new Set<string>();
    const patterns = [
      /https:\/\/cdn\.asurascans\.com\/asura-images\/chapters\/[^"'\\\s)&]+(?:\?[^"'\\\s)&]*)?/gi,
      /https:\/\/(?:gg|storage)\.asuracomic\.net\/storage\/media\/[^"'\\\s)]+/gi,
    ];
    for (const pattern of patterns) {
      for (const match of html.matchAll(pattern)) {
        const candidate = match[0];
        if (!/\.(?:webp|jpe?g|png|avif)(?:\?|$)/i.test(candidate)) continue;
        if (NON_PAGE_IMAGE_RE.test(candidate)) continue;
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        urls.push(candidate);
      }
    }
    return urls;
  }

  async getChapterPages(ctx: ScrapeContext, url: string): Promise<ManhwaChapter> {
    const html = await this.fetchTextWithClearance(ctx, url);
    const $ = load(html);
    const seen = new Set<string>();
    const pages: Array<{ page: number; img: string; headerForImage: string }> = [];

    $(
      'img[src*="/chapters/"], img[data-src*="/chapters/"], img[alt*="Page " i], img.object-cover.mx-auto, img[alt*="chapter page" i], main img[src*="storage/media"]',
    ).each((idx, el) => {
      const $img = $(el);
      const src = extractImageSrc($img, this.baseUrl);
      if (!src || seen.has(src)) return;
      if (!isAllowedImageUrl(src, Providers.AsuraScans)) return;
      const alt = $img.attr('alt') ?? '';
      if (NON_PAGE_IMAGE_RE.test(src) || NON_PAGE_IMAGE_RE.test(alt)) return;

      const pageMatch = alt.match(/page\s+(\d+)/i);
      const pageNumber = pageMatch ? Number.parseInt(pageMatch[1], 10) : idx + 1;
      seen.add(src);
      pages.push({ page: pageNumber, img: src, headerForImage: this.defaultReferer });
    });

    if (pages.length === 0) {
      const fallbackImages = this.extractChapterImagesFromHtml(html);
      fallbackImages.forEach((img, idx) => {
        pages.push({ page: idx + 1, img, headerForImage: this.defaultReferer });
      });
    }

    pages.sort((a, b) => a.page - b.page);
    return pages;
  }
}

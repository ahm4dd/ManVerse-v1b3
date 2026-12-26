import { type Series, type SeriesDetails } from '../../types';
import { providerBaseUrl, Providers, type ProviderType } from '../../lib/providers';

const normalizeMatchText = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const normalizeSearchKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim() || value.toLowerCase().trim();

const scoreSearchTerm = (value: string) => {
  const cleaned = value.trim();
  if (!cleaned) return 0;
  const ascii = cleaned.replace(/[^a-z0-9]/gi, '');
  const asciiRatio = ascii.length / cleaned.length;
  const length = cleaned.length;
  let lengthScore = 0.2;
  if (length >= 6 && length <= 40) {
    lengthScore = 1;
  } else if (length < 6) {
    lengthScore = Math.max(0.2, length / 6);
  } else if (length > 40) {
    lengthScore = Math.max(0.2, 40 / length);
  }
  const digitBoost = /\d/.test(cleaned) ? 0.05 : 0;
  return asciiRatio * 0.6 + lengthScore * 0.35 + digitBoost;
};

export const scoreTitleMatch = (title: string, terms: string[]) => {
  const candidate = normalizeMatchText(title);
  if (!candidate) return 0;

  let best = 0;
  for (const term of terms) {
    const normalized = normalizeMatchText(term);
    if (!normalized) continue;

    if (candidate === normalized) {
      best = Math.max(best, 1);
      continue;
    }

    if (candidate.includes(normalized) || normalized.includes(candidate)) {
      best = Math.max(best, 0.9);
      continue;
    }

    const candidateTokens = candidate.split(' ');
    const termTokens = normalized.split(' ');
    const overlap = candidateTokens.filter((token) => termTokens.includes(token)).length;
    const overlapRatio = overlap / Math.max(candidateTokens.length, termTokens.length);
    const prefixBoost =
      candidate.startsWith(normalized) || normalized.startsWith(candidate) ? 0.08 : 0;
    const score = Math.min(0.88, 0.5 + overlapRatio * 0.35 + prefixBoost);
    best = Math.max(best, score);
  }

  return best;
};

/** The highest chapter a result says it has, or 0 when it does not say. */
const latestChapterNumber = (series: Series) =>
  Number(series.latestChapter?.match(/\d+(?:\.\d+)?/)?.[0] ?? 0);

/**
 * Best title first. Providers can list a series twice under one name, such as a
 * fan-coloured copy that stops early, so between equals the one that goes further wins.
 */
export const byBestMatch = (names: string[]) => (a: Series, b: Series) =>
  scoreTitleMatch(b.title, names) - scoreTitleMatch(a.title, names) ||
  latestChapterNumber(b) - latestChapterNumber(a);

export const rankProviderResults = (results: Series[], terms: string[]) => {
  if (!results.length || terms.length === 0) return results;

  return [...results]
    .map((series) => {
      const baseScore = scoreTitleMatch(series.title, terms);
      const trustBoost = series.source === Providers.AsuraScans ? 0.08 : 0;
      return { series, score: baseScore + trustBoost };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return byBestMatch(terms)(a.series, b.series) || a.series.title.localeCompare(b.series.title);
    })
    .map((entry) => entry.series);
};

/** Below this a result shares a word or two with the series, but is probably another one. */
export const LIKELY_MATCH = 0.75;

const MAX_FALLBACK_TERMS = 4;

/**
 * The names to try on a provider, one after another, until one finds the series.
 * Providers list series in English but often under a different name than AniList's main
 * one, so English-looking synonyms come before the romanised title.
 */
export const providerFallbackTerms = (details?: SeriesDetails | null) => {
  if (!details) return [];
  const terms = new Map<string, string>();
  const add = (term?: string | null) => {
    const cleaned = term?.trim() ?? '';
    const key = normalizeMatchText(cleaned);
    // A name in another script leaves (almost) nothing behind, and finds nothing.
    if (cleaned.length < 3 || key.length < cleaned.length * 0.6) return;
    if (!terms.has(key)) terms.set(key, cleaned);
  };
  add(buildProviderSearchTerms(details)[0]);
  add(details.titles?.english);
  add(details.title);
  (details.synonyms ?? []).filter((name) => /^[\x20-\x7e’‘“”–—]+$/.test(name)).forEach(add);
  add(details.titles?.romaji);
  return [...terms.values()].slice(0, MAX_FALLBACK_TERMS);
};

export const isAbortError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  return (error as { name?: unknown }).name === 'AbortError';
};

/**
 * Searches with one name at a time and stops at the first that finds the series, so a
 * provider that knows it by its main title is asked once.
 */
export const searchByNames = async (
  search: (term: string) => Promise<Series[]>,
  terms: string[],
  names: string[] = terms,
  signal?: AbortSignal,
): Promise<{ results: Series[]; tried: string[]; error?: unknown; aborted?: boolean }> => {
  const found = new Map<string, Series>();
  const tried: string[] = [];
  let error: unknown;
  for (const term of terms) {
    if (signal?.aborted) {
      return { results: [...found.values()], tried, aborted: true };
    }
    try {
      const results = await search(term);
      if (signal?.aborted) {
        return { results: [...found.values()], tried, aborted: true };
      }
      tried.push(term);
      results.forEach((series) => found.set(series.id, series));
      if (results.some((series) => scoreTitleMatch(series.title, names) >= LIKELY_MATCH)) break;
    } catch (reason) {
      if (signal?.aborted || isAbortError(reason)) {
        return { results: [...found.values()], tried, aborted: true };
      }
      // A provider that fails once is not worth asking three more times.
      error = reason;
      break;
    }
  }
  return { results: [...found.values()], tried, error };
};

const expandSynonymTerms = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return [];
  const variants = new Set<string>([trimmed]);
  const decomma = trimmed.replace(/[,:]/g, ' ').replace(/\s+/g, ' ').trim();
  if (decomma && decomma !== trimmed) {
    variants.add(decomma);
  }
  return Array.from(variants);
};

export const buildProviderSearchTerms = (details?: SeriesDetails | null) => {
  if (!details) return [];
  const candidates = new Map<string, { term: string; score: number }>();

  const push = (term: string | undefined | null, base: number) => {
    if (!term) return;
    const cleaned = term.trim();
    if (cleaned.length < 3) return;

    const key = normalizeSearchKey(cleaned);
    const score = base + scoreSearchTerm(cleaned);
    const existing = candidates.get(key);
    if (!existing || score > existing.score) {
      candidates.set(key, { term: cleaned, score });
    }
  };

  // Only the first term is searched automatically, and synonyms are often in other
  // languages, so they rank below the titles.
  push(details.titles?.english, 4.4);
  push(details.title, 4.2);
  push(details.titles?.romaji, 3.2);
  (details.synonyms ?? []).forEach((synonym) => {
    expandSynonymTerms(synonym).forEach((term) => push(term, 2.0));
  });
  push(details.titles?.native, 1.0);

  return Array.from(candidates.values())
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.term)
    .slice(0, 8);
};

export const normalizeProviderInput = (provider: ProviderType, input: string) => {
  const trimmed = input.trim();
  if (!trimmed) return '';

  if (/^https?:\/\//i.test(trimmed)) {
    if (provider === Providers.MangaFire) {
      try {
        const url = new URL(trimmed);
        if (url.hostname === 'mangafire.to' && url.pathname.startsWith('/title/')) {
          return `${url.origin}${url.pathname.replace(/\/chapter\/.*$/, '')}`;
        }
        if (url.hostname === 'mangafire.to' && url.pathname.startsWith('/read/')) {
          const parts = url.pathname.split('/').filter(Boolean);
          if (parts[1]) {
            return `${url.origin}/manga/${parts[1]}`;
          }
        }
      } catch {
        // Ignore parse errors and return trimmed input.
      }
    }
    return trimmed;
  }

  const baseUrl = providerBaseUrl(provider).replace(/\/+$/, '');
  if (!baseUrl) return trimmed;

  const baseHost = baseUrl.replace(/^https?:\/\//i, '');
  const cleaned = trimmed.replace(/^\/+/, '');
  const seriesPath =
    provider === Providers.Toonily
      ? 'serie'
      : provider === Providers.MangaGG
        ? 'comic'
        : provider === Providers.MangaFire
          ? // A dot marks a pre-redesign `name.id` slug; current slugs are `id-name`.
            cleaned.includes('.')
            ? 'manga'
            : 'title'
          : 'comics';

  if (
    cleaned.startsWith('comics/') ||
    cleaned.startsWith('series/') ||
    cleaned.startsWith('serie/')
  ) {
    return `${baseUrl}/${cleaned}`;
  }
  if (cleaned.startsWith('comic/')) {
    return `${baseUrl}/${cleaned}`;
  }
  if (cleaned.startsWith('manga/') || cleaned.startsWith('title/')) {
    return `${baseUrl}/${cleaned}`;
  }
  if (
    provider === Providers.AsuraScans &&
    (cleaned.startsWith('asurascans.com/') ||
      cleaned.startsWith('www.asurascans.com/') ||
      cleaned.startsWith('asuracomic.net/') ||
      cleaned.startsWith('www.asuracomic.net/'))
  ) {
    return `https://${cleaned}`;
  }
  if (baseHost && cleaned.startsWith(`${baseHost}/`)) {
    return `https://${cleaned}`;
  }
  if (baseHost && cleaned.startsWith(`www.${baseHost}/`)) {
    return `https://${cleaned}`;
  }
  if (
    provider === Providers.MangaGG &&
    (cleaned.startsWith('mangagg.me/') || cleaned.startsWith('www.mangagg.me/'))
  ) {
    return `https://${cleaned}`;
  }
  if (
    provider === Providers.MangaFire &&
    (cleaned.startsWith('mangafire.to/') || cleaned.startsWith('www.mangafire.to/'))
  ) {
    return `https://${cleaned}`;
  }
  if (provider === Providers.MangaFire && cleaned.startsWith('read/')) {
    const parts = cleaned.split('/').filter(Boolean);
    if (parts[1]) {
      return `${baseUrl}/manga/${parts[1]}`;
    }
  }

  return `${baseUrl}/${seriesPath}/${cleaned}`;
};

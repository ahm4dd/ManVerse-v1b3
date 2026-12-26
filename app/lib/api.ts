import {
  Series,
  SeriesDetails,
  ChapterPage,
  DownloadJobStatus,
  DownloadJob,
  DownloadedSeries,
  DownloadedChapter,
  DownloadedSeriesDetails,
  DownloadTicket,
  DownloadedChapterPages,
  ScraperLogHealth,
  ScraperLogEvent,
  ScraperLoggingStatus,
  ScraperLogBundle,
  ScraperQueueSnapshot,
  ScraperQueueLimits,
  PerfSummary,
  PerfEvent,
  PerfEventCategory,
} from '../types';
import { anilistApi, SearchFilters } from './anilist';
import { apiRequest, getApiUrl } from './api-client';
import {
  Providers,
  allProviderOptions,
  type ProviderType,
  type Source,
  isProviderSource,
  providerApiSource,
  providerBaseUrl,
  providerReferer,
} from './providers';

export type {
  Source,
  DownloadJobStatus,
  DownloadJob,
  DownloadedSeries,
  DownloadedChapter,
  DownloadedSeriesDetails,
  DownloadTicket,
  DownloadedChapterPages,
};

const PROVIDER_CACHE_KEY = 'manverse_provider_cache_v2';
const MAPPED_CACHE_KEY = 'manverse_provider_mapped_cache_v1';
const PROVIDER_SEARCH_CACHE_KEY = 'manverse_provider_search_cache_v1';
const MAX_PROVIDER_CACHE = 20;
const MAX_PROVIDER_SEARCH_CACHE = 40;
const PROVIDER_SEARCH_TTL_MS = 10 * 60 * 1000;
const PROVIDER_SEARCH_STALE_GRACE_MS = 2 * 60 * 1000;
const providerDetailsCache = new Map<string, SeriesDetails>();
const mappedProviderCache = new Map<string, SeriesDetails>();
type ProviderSearchCacheEntry = {
  results: Series[];
  expiresAt: number;
  hasNextPage?: boolean;
  currentPage?: number;
};

type ProviderSearchMeta = {
  results: Series[];
  hasNextPage: boolean;
  currentPage: number;
};

const providerSearchCache = new Map<string, ProviderSearchCacheEntry>();
const providerSearchInFlight = new Map<string, Promise<Series[]>>();
const providerSearchMetaInFlight = new Map<string, Promise<ProviderSearchMeta>>();
const providerDetailsInFlight = new Map<string, Promise<SeriesDetails>>();
const SESSION_PERSIST_DEBOUNCE_MS = 300;
const sessionPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleSessionWrite(key: string, buildPayload: () => string) {
  if (typeof window === 'undefined') return;
  const existing = sessionPersistTimers.get(key);
  if (existing !== undefined) {
    globalThis.clearTimeout(existing);
  }
  const timer = globalThis.setTimeout(() => {
    sessionPersistTimers.delete(key);
    try {
      sessionStorage.setItem(key, buildPayload());
    } catch {
      // Ignore persistence failures (storage quota, etc)
    }
  }, SESSION_PERSIST_DEBOUNCE_MS);
  sessionPersistTimers.set(key, timer);
}

function providerDetailsCacheKey(provider: ProviderType, id: string) {
  return `${provider}:${id}`;
}

function loadCacheFromSession(key: string) {
  if (typeof window === 'undefined') return {};
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Record<string, SeriesDetails>) : {};
  } catch {
    return {};
  }
}

function persistCacheToSession(key: string, cache: Map<string, SeriesDetails>) {
  scheduleSessionWrite(key, () => {
    const entries = Array.from(cache.entries()).slice(-MAX_PROVIDER_CACHE);
    const payload = Object.fromEntries(entries);
    return JSON.stringify(payload);
  });
}

function loadSearchCacheFromSession() {
  if (typeof window === 'undefined') return {};
  try {
    const raw = sessionStorage.getItem(PROVIDER_SEARCH_CACHE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, ProviderSearchCacheEntry>) : {};
  } catch {
    return {};
  }
}

function persistSearchCacheToSession() {
  scheduleSessionWrite(PROVIDER_SEARCH_CACHE_KEY, () => {
    const entries = Array.from(providerSearchCache.entries()).slice(-MAX_PROVIDER_SEARCH_CACHE);
    const payload = Object.fromEntries(entries);
    return JSON.stringify(payload);
  });
}

function clearProviderSearchCache(provider?: ProviderType): number {
  let removed = 0;
  if (!provider) {
    removed = providerSearchCache.size;
    providerSearchCache.clear();
    providerSearchInFlight.clear();
    providerSearchMetaInFlight.clear();
    persistSearchCacheToSession();
    return removed;
  }
  for (const key of providerSearchCache.keys()) {
    if (!key.startsWith(`${provider}:`)) continue;
    providerSearchCache.delete(key);
    removed += 1;
  }
  for (const key of providerSearchInFlight.keys()) {
    if (key.startsWith(`${provider}:`)) {
      providerSearchInFlight.delete(key);
    }
  }
  for (const key of providerSearchMetaInFlight.keys()) {
    if (key.startsWith(`${provider}:`)) {
      providerSearchMetaInFlight.delete(key);
    }
  }
  persistSearchCacheToSession();
  return removed;
}

function clearProviderDetailsCache(provider?: ProviderType): number {
  let removed = 0;
  if (!provider) {
    removed = providerDetailsCache.size;
    providerDetailsCache.clear();
    providerDetailsInFlight.clear();
    persistCacheToSession(PROVIDER_CACHE_KEY, providerDetailsCache);
    return removed;
  }
  for (const key of providerDetailsCache.keys()) {
    if (!key.startsWith(`${provider}:`)) continue;
    providerDetailsCache.delete(key);
    removed += 1;
  }
  for (const key of providerDetailsInFlight.keys()) {
    if (key.startsWith(`${provider}:`)) {
      providerDetailsInFlight.delete(key);
    }
  }
  persistCacheToSession(PROVIDER_CACHE_KEY, providerDetailsCache);
  return removed;
}

function clearMappedProviderCache(provider?: ProviderType): number {
  let removed = 0;
  if (!provider) {
    removed = mappedProviderCache.size;
    mappedProviderCache.clear();
    persistCacheToSession(MAPPED_CACHE_KEY, mappedProviderCache);
    return removed;
  }
  for (const key of mappedProviderCache.keys()) {
    if (!key.startsWith(`${provider}:`)) continue;
    mappedProviderCache.delete(key);
    removed += 1;
  }
  persistCacheToSession(MAPPED_CACHE_KEY, mappedProviderCache);
  return removed;
}

function clearLocalScraperCaches(options?: {
  provider?: ProviderType;
  operation?: 'search' | 'details' | 'chapter';
}) {
  if (!options?.operation || options.operation === 'search') {
    clearProviderSearchCache(options?.provider);
  }
  if (!options?.operation || options.operation === 'details') {
    clearProviderDetailsCache(options?.provider);
    clearMappedProviderCache(options?.provider);
  }
}

function initCache() {
  const provider = loadCacheFromSession(PROVIDER_CACHE_KEY);
  Object.entries(provider).forEach(([id, details]) => {
    const providerPrefix = Object.values(Providers).find((entry) => id.startsWith(`${entry}:`));
    const key = providerPrefix ? id : providerDetailsCacheKey(Providers.AsuraScans, id);
    providerDetailsCache.set(key, details);
  });
  const mapped = loadCacheFromSession(MAPPED_CACHE_KEY);
  Object.entries(mapped).forEach(([id, details]) => {
    mappedProviderCache.set(id, details);
  });
  const search = loadSearchCacheFromSession();
  Object.entries(search).forEach(([key, entry]) => {
    if (entry.expiresAt > Date.now()) {
      providerSearchCache.set(key, entry);
    }
  });
}

initCache();

type ProviderSearchResult = {
  currentPage: number;
  hasNextPage: boolean;
  results: Array<{
    id: string;
    title: string;
    image: string;
    status?: string;
    chapters?: string;
    rating?: string;
    genres?: string[];
  }>;
};

type ProviderSeriesDetails = {
  id: string;
  title: string;
  description: string;
  image: string;
  status: string;
  rating?: string;
  genres?: string[];
  chapters: Array<{
    chapterNumber: string;
    chapterTitle?: string;
    chapterUrl: string;
    releaseDate?: string;
  }>;
  author?: string;
  artist?: string;
  serialization?: string;
  updatedOn?: string;
  providerMangaId?: number | null;
  providerId?: string;
};

type ProviderMapping = {
  mapping: {
    id: number;
    provider: string;
    provider_manga_id: number;
    is_active: number;
    updated_at: number;
  };
  provider: {
    id: number;
    provider: string;
    provider_id: string;
    title: string;
    image?: string | null;
  };
  anilist?: {
    id: number;
    title_romaji: string;
    title_english?: string | null;
    cover_large?: string | null;
    cover_medium?: string | null;
  } | null;
};

function encodeChapterId(url: string): string {
  const bytes = new TextEncoder().encode(url);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

/** Every provider refuses covers to other sites, so they all load through our own API. */
function proxyProviderImage(image: string, provider: ProviderType): string {
  if (!image) return image;
  if (image.includes('/api/chapters/image?url=')) return image;
  const referer = providerReferer(provider) || providerBaseUrl(provider);
  if (!referer) return image;
  return `${getApiUrl()}/api/chapters/image?url=${encodeURIComponent(image)}&referer=${encodeURIComponent(referer)}`;
}

function resolveApiRelativeUrl(url: string): string {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/')) return `${getApiUrl()}${url}`;
  return `${getApiUrl()}/${url}`;
}

function resolveOfflineSeriesImage(series: {
  providerMangaId: number;
  provider: string;
  image: string | null;
  hasCover?: boolean;
}): string | null {
  if (series.hasCover) {
    return `${getApiUrl()}/api/downloads/series/${series.providerMangaId}/cover`;
  }
  if (!series.image) return null;
  if (allProviderOptions.some((entry) => entry.id === series.provider)) {
    return proxyProviderImage(series.image, series.provider as ProviderType);
  }
  return series.image;
}

type RawDownloadedSeries = {
  providerMangaId: number;
  provider: string;
  providerSeriesId: string;
  title: string;
  image: string | null;
  anilistId?: number | string | null;
  chapterCount?: number;
  chaptersDownloaded?: number;
  totalSizeBytes?: number;
  totalSize?: number;
  latestDownloadedAt?: number | null;
  lastDownloaded?: number | null;
  hasCover?: boolean;
};

type RawDownloadedSeriesDetails = {
  providerMangaId: number;
  provider: string;
  providerSeriesId: string;
  title: string;
  image: string | null;
  hasCover?: boolean;
  chapters: DownloadedChapter[];
};

function formatSeriesResult(
  item: ProviderSearchResult['results'][number],
  provider: ProviderType,
): Series {
  const rawChapters = item.chapters || '';
  let latestChapter = rawChapters;
  let updatedAt: number | undefined;
  if (rawChapters) {
    // Providers write this as "Chapter 328", "Ch.353", "chap 12" or "354 Chs.".
    const chapterMatch = rawChapters.match(/\bch(?:ap(?:ter)?)?\b\.?\s*(\d+(?:\.\d+)?)\b/i);
    const chapterCount = rawChapters.match(/^\s*(\d+)\s*ch(?:s|apters)\b/i);
    if (chapterMatch) {
      latestChapter = `Chapter ${chapterMatch[1]}`;
    } else if (chapterCount) {
      latestChapter = `${chapterCount[1]} chapters`;
    }
    const dateMatch = rawChapters.match(/([A-Za-z]{3}\s+\d{1,2},\s+\d{4})/);
    if (dateMatch?.[1]) {
      const parsed = Date.parse(dateMatch[1]);
      if (!Number.isNaN(parsed)) {
        updatedAt = Math.floor(parsed / 1000);
      }
    }
  }
  return {
    id: item.id,
    title: item.title,
    image: proxyProviderImage(item.image, provider),
    status: item.status || 'Unknown',
    rating: item.rating || 'N/A',
    latestChapter,
    updatedAt,
    type: 'Manhwa',
    genres: item.genres,
    source: provider,
  };
}

function formatSeriesDetails(details: ProviderSeriesDetails, provider: ProviderType): SeriesDetails {
  const chapters = details.chapters.map((ch) => ({
    id: encodeChapterId(ch.chapterUrl),
    number: ch.chapterNumber,
    title: ch.chapterTitle || `Chapter ${ch.chapterNumber}`,
    date: ch.releaseDate || '',
    url: ch.chapterUrl,
  }));

  return {
    id: details.id,
    title: details.title,
    image: proxyProviderImage(details.image, provider),
    status: details.status,
    rating: details.rating || 'N/A',
    latestChapter: chapters[0]?.title || '',
    type: 'Manhwa',
    genres: details.genres || [],
    description: details.description,
    author: details.author || 'Unknown',
    artist: details.artist || 'Unknown',
    serialization: details.serialization || 'Unknown',
    updatedOn: details.updatedOn || '',
    chapters,
    providerMangaId: typeof details.providerMangaId === 'number' ? details.providerMangaId : undefined,
    source: provider,
  };
}

function normalizeProviderSearchKey(provider: ProviderType, query: string, page = 1) {
  return `${provider}:${query.trim().toLowerCase()}:page:${page}`;
}

const SLOW_SEARCH_PROVIDERS = new Set<ProviderType>([
  Providers.MangaFire,
  Providers.Toonily,
  Providers.MangaGG,
]);

function providerSearchTimeoutMs(provider: ProviderType): number | undefined {
  return SLOW_SEARCH_PROVIDERS.has(provider) ? 60_000 : undefined;
}

function providerFromCacheKey(key: string): ProviderType | null {
  const candidate = key.split(':')[0] as ProviderType;
  return Object.values(Providers).includes(candidate) ? candidate : null;
}

function applyProviderOverrides(results: Series[], provider: ProviderType | null): Series[] {
  if (!provider) return results;
  const mapped = results.map((entry) => ({
    ...entry,
    source: provider,
    image: proxyProviderImage(entry.image, provider),
  }));
  return mapped;
}

function getCachedProviderSearch(key: string): Series[] | null {
  const entry = providerSearchCache.get(key);
  if (!entry) return null;
  if (entry.results.length === 0) {
    providerSearchCache.delete(key);
    return null;
  }
  if (entry.expiresAt > Date.now()) {
    const provider = providerFromCacheKey(key);
    const results = applyProviderOverrides(entry.results, provider);
    if (results !== entry.results) {
      entry.results = results;
      providerSearchCache.set(key, entry);
    }
    return results;
  }
  providerSearchCache.delete(key);
  persistSearchCacheToSession();
  return null;
}

function peekProviderSearchCache(query: string, provider: ProviderType, page = 1) {
  const cacheKey = normalizeProviderSearchKey(provider, query, page);
  const entry = providerSearchCache.get(cacheKey);
  if (!entry) return null;
  if (entry.results.length === 0) {
    providerSearchCache.delete(cacheKey);
    return null;
  }
  const now = Date.now();
  if (entry.expiresAt <= now && now - entry.expiresAt > PROVIDER_SEARCH_STALE_GRACE_MS) {
    providerSearchCache.delete(cacheKey);
    persistSearchCacheToSession();
    return null;
  }
  const providerFromKey = providerFromCacheKey(cacheKey);
  const results = applyProviderOverrides(entry.results, providerFromKey);
  if (results !== entry.results) {
    entry.results = results;
    providerSearchCache.set(cacheKey, entry);
  }
  return {
    results,
    hasNextPage: entry.hasNextPage,
    currentPage: entry.currentPage,
    stale: entry.expiresAt <= Date.now(),
    expiresAt: entry.expiresAt,
  };
}

function getCachedProviderSearchMeta(key: string): ProviderSearchMeta | null {
  const entry = providerSearchCache.get(key);
  if (!entry) return null;
  if (entry.results.length === 0) {
    providerSearchCache.delete(key);
    return null;
  }
  if (entry.expiresAt <= Date.now()) {
    providerSearchCache.delete(key);
    persistSearchCacheToSession();
    return null;
  }
  const provider = providerFromCacheKey(key);
  const results = applyProviderOverrides(entry.results, provider);
  if (results !== entry.results) {
    entry.results = results;
    providerSearchCache.set(key, entry);
  }
  return {
    results,
    hasNextPage: entry.hasNextPage ?? entry.results.length > 0,
    currentPage: entry.currentPage ?? 1,
  };
}

function setCachedProviderSearch(
  key: string,
  results: Series[],
  meta?: { hasNextPage?: boolean; currentPage?: number },
) {
  if (results.length === 0) {
    providerSearchCache.delete(key);
    persistSearchCacheToSession();
    return;
  }
  providerSearchCache.set(key, {
    results,
    expiresAt: Date.now() + PROVIDER_SEARCH_TTL_MS,
    hasNextPage: meta?.hasNextPage,
    currentPage: meta?.currentPage,
  });
  persistSearchCacheToSession();
}

export const api = {
  // Home Page / Discovery
  getPopularSeries: async (options?: { signal?: AbortSignal }): Promise<Series[]> => {
    // Default to AniList for discovery
    try {
      return await anilistApi.getTrending(1, options);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      console.warn("AniList failed, falling back to provider search", error);
      try {
        const res = await apiRequest<ProviderSearchResult>(
          `/api/manga/search?source=${encodeURIComponent(providerApiSource(Providers.AsuraScans))}&query=`,
          { signal: options?.signal },
        );
        return res.results.map((item) => formatSeriesResult(item, Providers.AsuraScans));
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') throw e;
        console.warn('Provider fallback failed', e);
        return [];
      }
    }
  },

  searchProviderSeries: async (
    query: string,
    provider: ProviderType = Providers.AsuraScans,
    page = 1,
    options?: { signal?: AbortSignal },
  ): Promise<Series[]> => {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const cacheKey = normalizeProviderSearchKey(provider, trimmed, page);
    const cached = getCachedProviderSearch(cacheKey);
    if (cached) {
      return cached;
    }
    if (!options?.signal) {
      const inFlight = providerSearchInFlight.get(cacheKey);
      if (inFlight) {
        return inFlight;
      }
    }

    const timeoutMs = providerSearchTimeoutMs(provider);
    const request = apiRequest<ProviderSearchResult>(
      `/api/manga/search?source=${encodeURIComponent(providerApiSource(provider))}&query=${encodeURIComponent(trimmed)}&page=${page}`,
      { signal: options?.signal, ...(timeoutMs ? { timeoutMs } : {}) },
    )
      .then((res) => {
        const results = res.results.map((item) => formatSeriesResult(item, provider));
        setCachedProviderSearch(cacheKey, results, {
          hasNextPage: res.hasNextPage,
          currentPage: res.currentPage,
        });
        return results;
      })
      .finally(() => {
        if (!options?.signal) {
          providerSearchInFlight.delete(cacheKey);
        }
      });

    if (!options?.signal) {
      providerSearchInFlight.set(cacheKey, request);
    }
    return request;
  },

  refreshProviderSearch: async (
    query: string,
    provider: ProviderType = Providers.AsuraScans,
    page = 1,
    options?: { signal?: AbortSignal },
  ): Promise<Series[]> => {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const cacheKey = normalizeProviderSearchKey(provider, trimmed, page);
    if (!options?.signal) {
      const inFlight = providerSearchInFlight.get(cacheKey);
      if (inFlight) {
        return inFlight;
      }
    }
    const timeoutMs = providerSearchTimeoutMs(provider);
    const request = apiRequest<ProviderSearchResult>(
      `/api/manga/search?source=${encodeURIComponent(providerApiSource(provider))}&query=${encodeURIComponent(trimmed)}&page=${page}&refresh=true`,
      { signal: options?.signal, ...(timeoutMs ? { timeoutMs } : {}) },
    )
      .then((res) => {
        const results = res.results.map((item) => formatSeriesResult(item, provider));
        setCachedProviderSearch(cacheKey, results, {
          hasNextPage: res.hasNextPage,
          currentPage: res.currentPage,
        });
        return results;
      })
      .finally(() => {
        if (!options?.signal) {
          providerSearchInFlight.delete(cacheKey);
        }
      });
    if (!options?.signal) {
      providerSearchInFlight.set(cacheKey, request);
    }
    return request;
  },

  peekProviderSearchCache,

  searchProviderSeriesMeta: async (
    query: string,
    provider: ProviderType = Providers.AsuraScans,
    page = 1,
    options?: { signal?: AbortSignal },
  ): Promise<ProviderSearchMeta> => {
    const trimmed = query.trim();
    if (!trimmed) return { results: [], hasNextPage: false, currentPage: page };
    const cacheKey = normalizeProviderSearchKey(provider, trimmed, page);
    const cached = getCachedProviderSearchMeta(cacheKey);
    if (cached) {
      return cached;
    }
    if (!options?.signal) {
      const inFlight = providerSearchMetaInFlight.get(cacheKey);
      if (inFlight) {
        return inFlight;
      }
    }

    const timeoutMs = providerSearchTimeoutMs(provider);
    const request = apiRequest<ProviderSearchResult>(
      `/api/manga/search?source=${encodeURIComponent(providerApiSource(provider))}&query=${encodeURIComponent(trimmed)}&page=${page}`,
      { signal: options?.signal, ...(timeoutMs ? { timeoutMs } : {}) },
    )
      .then((res) => {
        const results = res.results.map((item) => formatSeriesResult(item, provider));
        const payload = {
          results,
          hasNextPage: res.hasNextPage,
          currentPage: res.currentPage,
        };
        setCachedProviderSearch(cacheKey, results, {
          hasNextPage: res.hasNextPage,
          currentPage: res.currentPage,
        });
        return payload;
      })
      .finally(() => {
        if (!options?.signal) {
          providerSearchMetaInFlight.delete(cacheKey);
        }
      });

    if (!options?.signal) {
      providerSearchMetaInFlight.set(cacheKey, request);
    }
    return request;
  },

  searchSeries: async (
    query: string,
    source: Source = 'AniList',
    filters: SearchFilters = {},
    page = 1,
    options?: { signal?: AbortSignal },
  ): Promise<Series[]> => {
    if (source === 'AniList') {
      try {
        return await anilistApi.search(query, page, filters, options);
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') throw e;
        console.warn("AniList search failed", e);
        return [];
      }
    } else {
      try {
        if (!query.trim()) return [];
        if (!isProviderSource(source)) return [];
        return await api.searchProviderSeries(query, source, page, options);
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') throw e;
        console.warn('Provider search failed', e);
        return [];
      }
    }
  },

  getSeriesDetails: async (
    id: string,
    source: Source = 'AniList',
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<SeriesDetails> => {
    // Auto-detect based on ID format if source is ambiguous or mixed
    const isAniListId = /^\d+$/.test(id);

    if (source === 'AniList' && isAniListId) {
      return await anilistApi.getDetails(parseInt(id, 10), { signal: options?.signal });
    }

    const provider = isProviderSource(source) ? source : Providers.AsuraScans;
    const cacheKey = providerDetailsCacheKey(provider, id);
    const cached = providerDetailsCache.get(cacheKey);
    if (!options?.refresh && cached) {
      if (cached.chapters?.length || source === 'AniList') {
        return cached;
      }
      providerDetailsCache.delete(cacheKey);
    }

    if (!options?.signal && !options?.refresh) {
      const inFlight = providerDetailsInFlight.get(cacheKey);
      if (inFlight) {
        return inFlight;
      }
    }

    const timeoutMs = provider === Providers.MangaFire ? 90_000 : 60_000;
    const request = apiRequest<ProviderSeriesDetails>(
      `/api/manga/provider?provider=${encodeURIComponent(provider)}&id=${encodeURIComponent(id)}${
        options?.refresh ? '&refresh=true' : ''
      }`,
      { signal: options?.signal, timeoutMs },
    )
      .then((details) => {
        const formatted = formatSeriesDetails(details, provider);
        if (formatted.chapters.length > 0) {
          providerDetailsCache.set(cacheKey, formatted);
          persistCacheToSession(PROVIDER_CACHE_KEY, providerDetailsCache);
        } else {
          providerDetailsCache.delete(cacheKey);
          persistCacheToSession(PROVIDER_CACHE_KEY, providerDetailsCache);
        }
        return formatted;
      })
      .finally(() => {
        if (!options?.signal && !options?.refresh) {
          providerDetailsInFlight.delete(cacheKey);
        }
      });

    if (!options?.signal && !options?.refresh) {
      providerDetailsInFlight.set(cacheKey, request);
    }
    return request;
  },

  getChapterImages: async (
    chapterId: string,
    provider: ProviderType = Providers.AsuraScans,
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<ChapterPage[]> => {
    // Chapters always come from the scraper
    const pages = await apiRequest<Array<{ page: number; img: string; headerForImage?: string }>>(
      `/api/chapters/${encodeURIComponent(chapterId)}?provider=${encodeURIComponent(provider)}${
        options?.refresh ? '&refresh=true' : ''
      }`,
      {
        signal: options?.signal,
        ...(provider === Providers.MangaFire ? { timeoutMs: 60_000 } : {}),
      },
    );
    return pages.map((page) => {
      const referer =
        page.headerForImage ||
        providerReferer(provider) ||
        providerBaseUrl(provider);
      const proxyUrl = `${getApiUrl()}/api/chapters/image?url=${encodeURIComponent(page.img)}&referer=${encodeURIComponent(referer)}`;
      return { page: page.page, src: proxyUrl };
    });
  },

  getScraperHealth: async (options?: { signal?: AbortSignal }): Promise<ScraperLogHealth> => {
    return apiRequest<ScraperLogHealth>('/api/scraper/health', {
      skipAuth: true,
      signal: options?.signal,
    });
  },

  getScraperEvents: async (limit = 50): Promise<ScraperLogEvent[]> => {
    return apiRequest<ScraperLogEvent[]>(
      `/api/scraper/events?limit=${limit}`,
      { skipAuth: true },
    );
  },

  getScraperLoggingStatus: async (): Promise<ScraperLoggingStatus> => {
    return apiRequest<ScraperLoggingStatus>('/api/scraper/logging/status', { skipAuth: true });
  },

  setScraperLoggingEnabled: async (enabled: boolean): Promise<ScraperLoggingStatus> => {
    return apiRequest<ScraperLoggingStatus>('/api/scraper/logging', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({ enabled }),
    });
  },

  clearScraperLoggingBuffer: async (): Promise<{ cleared: boolean }> => {
    return apiRequest<{ cleared: boolean }>('/api/scraper/logging/clear', {
      method: 'POST',
      skipAuth: true,
    });
  },

  getPerfSummary: async (windowMs?: number): Promise<PerfSummary> => {
    const query = windowMs ? `?windowMs=${windowMs}` : '';
    return apiRequest<PerfSummary>(`/api/perf/summary${query}`, { skipAuth: true });
  },

  getPerfEvents: async (options?: {
    limit?: number;
    category?: PerfEventCategory;
    provider?: ProviderType;
    operation?: 'search' | 'details' | 'chapters' | 'chapter' | 'image';
    windowMs?: number;
  }): Promise<PerfEvent[]> => {
    const params = new URLSearchParams();
    if (options?.limit) params.set('limit', String(options.limit));
    if (options?.category) params.set('category', options.category);
    if (options?.provider) params.set('provider', options.provider);
    if (options?.operation) params.set('operation', options.operation);
    if (options?.windowMs) params.set('windowMs', String(options.windowMs));
    const query = params.toString();
    return apiRequest<PerfEvent[]>(`/api/perf/events${query ? `?${query}` : ''}`, {
      skipAuth: true,
    });
  },

  clearPerfBuffer: async (): Promise<{ cleared: number }> => {
    return apiRequest<{ cleared: number }>('/api/perf/clear', {
      method: 'POST',
      skipAuth: true,
    });
  },

  getScraperLogBundle: async (): Promise<ScraperLogBundle> => {
    return apiRequest<ScraperLogBundle>('/api/scraper/logging/export', { skipAuth: true });
  },

  getScraperQueueSnapshot: async (options?: { signal?: AbortSignal }): Promise<ScraperQueueSnapshot> => {
    return apiRequest<ScraperQueueSnapshot>('/api/scraper/limits', {
      skipAuth: true,
      signal: options?.signal,
    });
  },

  setScraperQueueLimits: async (payload: Partial<ScraperQueueLimits>): Promise<ScraperQueueSnapshot> => {
    return apiRequest<ScraperQueueSnapshot>('/api/scraper/limits', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify(payload),
    });
  },

  clearScraperCache: async (options?: {
    provider?: ProviderType;
    operation?: 'search' | 'details' | 'chapter';
  }): Promise<{ cleared: boolean; memory: number; disk: number }> => {
    const response = await apiRequest<{ cleared: boolean; memory: number; disk: number }>(
      '/api/scraper/cache/clear',
      {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({
          provider: options?.provider,
          operation: options?.operation,
        }),
      },
    );
    clearLocalScraperCaches(options);
    return response;
  },

  getProviderMappings: async (
    anilistId: string,
    options?: { signal?: AbortSignal },
  ): Promise<ProviderMapping[]> => {
    return apiRequest<ProviderMapping[]>(`/api/manga/${anilistId}/providers`, {
      signal: options?.signal,
    });
  },

  getProviderMappingByProviderId: async (
    providerId: string,
    provider: ProviderType = Providers.AsuraScans,
    options?: { signal?: AbortSignal },
  ): Promise<ProviderMapping> => {
    return apiRequest<ProviderMapping>(
      `/api/manga/provider/mapping?provider=${encodeURIComponent(provider)}&id=${encodeURIComponent(providerId)}`,
      { signal: options?.signal },
    );
  },

  getMappedProviderDetails: async (
    anilistId: string,
    provider: ProviderType = Providers.AsuraScans,
    options?: { signal?: AbortSignal },
  ): Promise<SeriesDetails> => {
    const cacheKey = `${provider}:${anilistId}`;
    const cached = mappedProviderCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const timeoutMs = provider === Providers.MangaFire ? 90_000 : 60_000;
    const details = await apiRequest<ProviderSeriesDetails>(
      `/api/manga/${anilistId}/chapters?provider=${encodeURIComponent(provider)}`,
      { signal: options?.signal, timeoutMs },
    );
    const formatted = formatSeriesDetails(details, provider);
    if (formatted.chapters.length > 0) {
      mappedProviderCache.set(cacheKey, formatted);
      persistCacheToSession(MAPPED_CACHE_KEY, mappedProviderCache);
    } else {
      mappedProviderCache.delete(cacheKey);
      persistCacheToSession(MAPPED_CACHE_KEY, mappedProviderCache);
    }
    return formatted;
  },

  mapProviderSeries: async (
    anilistId: string,
    providerId: string,
    details?: {
      title?: string;
      image?: string;
      status?: string;
      rating?: string;
    },
    providerMangaId?: number,
    provider: ProviderType = Providers.AsuraScans,
    options?: { signal?: AbortSignal },
  ) => {
    const payload: Record<string, unknown> = {
      provider,
      providerId,
    };

    if (details) {
      Object.entries(details).forEach(([key, value]) => {
        if (typeof value === 'string' && value.trim().length > 0) {
          payload[key] = value;
        }
      });
    }
    if (typeof providerMangaId === 'number' && Number.isFinite(providerMangaId)) {
      payload.providerMangaId = providerMangaId;
    }
    const response = await apiRequest(`/api/manga/${anilistId}/map`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: options?.signal,
    });
    mappedProviderCache.delete(`${provider}:${anilistId}`);
    persistCacheToSession(MAPPED_CACHE_KEY, mappedProviderCache);
    return response;
  },

  queueDownload: async (
    payload: {
      provider?: ProviderType;
      providerSeriesId: string;
      chapterId?: string;
      chapterUrl?: string;
      chapterNumber: string;
      chapterTitle?: string;
      seriesTitle?: string;
      seriesImage?: string;
      seriesStatus?: string;
      seriesRating?: string;
      seriesChapters?: string;
      force?: boolean;
      seriesBudgetMb?: number;
    },
    options?: { signal?: AbortSignal },
  ): Promise<DownloadJob> => {
    return apiRequest<DownloadJob>('/api/downloads', {
      method: 'POST',
      signal: options?.signal,
      body: JSON.stringify({
        provider: payload.provider ?? Providers.AsuraScans,
        ...payload,
      }),
    });
  },

  listDownloads: async (options?: { signal?: AbortSignal }): Promise<DownloadJob[]> => {
    const response = await apiRequest<{ jobs?: DownloadJob[] }>('/api/downloads', {
      signal: options?.signal,
    });
    return Array.isArray(response?.jobs) ? response.jobs : [];
  },

  getDownloadStatus: async (
    id: string,
    options?: { signal?: AbortSignal },
  ): Promise<DownloadJob> => {
    return apiRequest<DownloadJob>(`/api/downloads/${id}`, {
      signal: options?.signal,
    });
  },

  cancelDownload: async (
    id: string,
    options?: { signal?: AbortSignal },
  ): Promise<DownloadJob> => {
    return apiRequest<DownloadJob>(`/api/downloads/${id}`, {
      method: 'DELETE',
      signal: options?.signal,
    });
  },

  listOfflineLibrary: async (options?: { signal?: AbortSignal }): Promise<DownloadedSeries[]> => {
    const response = await apiRequest<{ items?: RawDownloadedSeries[] } | RawDownloadedSeries[]>(
      '/api/downloads/library',
      { signal: options?.signal },
    );
    const items = Array.isArray(response) ? response : (response.items ?? []);
    return items.map((item) => ({
      providerMangaId: item.providerMangaId,
      provider: item.provider,
      providerSeriesId: item.providerSeriesId,
      title: item.title,
      image: resolveOfflineSeriesImage(item),
      anilistId: item.anilistId ?? null,
      chapterCount: item.chapterCount ?? item.chaptersDownloaded ?? 0,
      totalSizeBytes: item.totalSizeBytes ?? item.totalSize ?? 0,
      latestDownloadedAt: item.latestDownloadedAt ?? item.lastDownloaded ?? null,
      hasCover: Boolean(item.hasCover),
    }));
  },

  getDownloadedSeries: async (
    providerMangaId: number,
    options?: { signal?: AbortSignal },
  ): Promise<DownloadedSeriesDetails> => {
    const response = await apiRequest<RawDownloadedSeriesDetails>(
      `/api/downloads/series/${providerMangaId}`,
      { signal: options?.signal },
    );
    return {
      providerMangaId: response.providerMangaId,
      provider: response.provider,
      providerSeriesId: response.providerSeriesId,
      title: response.title,
      image: resolveOfflineSeriesImage(response),
      hasCover: Boolean(response.hasCover),
      chapters: response.chapters ?? [],
    };
  },

  listDownloadedChapters: async (
    providerMangaId: number,
    options?: { signal?: AbortSignal },
  ): Promise<DownloadedChapter[]> => {
    const response = await apiRequest<{ chapters?: DownloadedChapter[] } | DownloadedChapter[]>(
      `/api/downloads/series/${providerMangaId}`,
      { signal: options?.signal },
    );
    return Array.isArray(response) ? response : (response.chapters ?? []);
  },

  deleteDownloadedChapter: async (
    id: number,
    options?: { signal?: AbortSignal },
  ): Promise<{ deleted: boolean }> => {
    return apiRequest<{ deleted: boolean }>(`/api/downloads/chapters/${id}`, {
      method: 'DELETE',
      signal: options?.signal,
    });
  },

  deleteDownloadedSeries: async (
    providerMangaId: number,
    options?: { signal?: AbortSignal },
  ): Promise<{ deleted: boolean }> => {
    return apiRequest<{ deleted: boolean }>(`/api/downloads/series/${providerMangaId}`, {
      method: 'DELETE',
      signal: options?.signal,
    });
  },

  createDownloadTicket: async (
    downloadId: number,
    options?: { signal?: AbortSignal },
  ): Promise<DownloadTicket> => {
    return apiRequest<DownloadTicket>(`/api/downloads/${downloadId}/ticket`, {
      method: 'POST',
      signal: options?.signal,
    });
  },

  getDownloadedChapterPages: async (
    downloadId: number,
    options?: { signal?: AbortSignal },
  ): Promise<DownloadedChapterPages> => {
    const response = await apiRequest<DownloadedChapterPages>(
      `/api/downloads/${downloadId}/pages`,
      { signal: options?.signal },
    );
    return {
      ...response,
      pages: (response.pages ?? []).map((page) => ({
        pageNumber: page.pageNumber,
        url: resolveApiRelativeUrl(page.url),
      })),
    };
  },

  getOfflineCoverUrl: (providerMangaId: number): string => {
    return `${getApiUrl()}/api/downloads/series/${providerMangaId}/cover`;
  },

  buildDownloadFileUrl: (
    downloadId: number,
    ticket: string,
    options?: { download?: boolean },
  ): string => {
    const url = new URL(`${getApiUrl()}/api/downloads/${downloadId}/file`);
    url.searchParams.set('ticket', ticket);
    if (options?.download ?? true) {
      url.searchParams.set('download', '1');
    }
    return url.toString();
  },
};

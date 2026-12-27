import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { useContinueReading } from '../hooks/useContinueReading';
import { useApiReady } from '../lib/api-ready';
import { resumeReading, openSeries } from '../lib/resume';
import { Series, type ScraperCapabilities } from '../types';
import { api } from '../lib/api';
import { anilistApi, SearchFilters as ISearchFilters } from '../lib/anilist';
import SeriesCard from '../components/SeriesCard';
import Deck from '../components/Deck';
import LoginBanner from '../components/LoginBanner';
import SidebarList from '../components/SidebarList';
import ProviderStatusPills from '../components/ProviderStatusPills';
import ProviderHealthPanel from '../components/ProviderHealthPanel';
import { FilterState } from '../components/SearchFilters';
import LiquidPill from '../components/LiquidPill';
import { SortIcon, SearchIcon } from '../components/Icons';
import {
  Providers,
  type ProviderType,
  type Source,
  isProviderSource,
  allProviderOptions,
  providerBaseUrl,
  providerShortLabel,
} from '../lib/providers';
import { useScraperStatus } from '../lib/useScraperStatus';
import {
  getProviderErrorInfo,
  getUnavailableProviderError,
  type ProviderErrorInfo,
  type ProviderSearchStatus,
} from '../lib/provider-status';
import type { View } from '../lib/navigation';
import type { HomeTab } from './home/types';
import {
  ACTIVE_WINDOW_MS,
  HOME_STATE_KEY,
  HOME_TABS,
  PREFETCH_CACHE_KEY,
  PREFETCH_TTL_MS,
  SEARCH_DEBOUNCE_MS,
} from './home/constants';
import { parseChapterNumber, sortProviderSearchResults } from './home/utils';

interface HomeProps {
  onNavigate: (view: View, data?: unknown) => void;
  user?: { id?: number } | null;
  // Global Search Props
  globalSearchQuery: string;
  globalFilters: FilterState;
  globalSearchSource: Source;
  toggleFilters: () => void;
  active?: boolean;
}

interface SavedHome {
  trending?: Series[];
  popular?: Series[];
  topRated?: Series[];
  activeTab?: HomeTab;
  tabPages?: { Newest: number; Popular: number; TopRated: number };
  tabHasMore?: { Newest: boolean; Popular: boolean; TopRated: boolean };
  tabPageCache?: Record<string, Record<number, Series[]>>;
  searchResults?: Series[];
  searchPage?: number;
  searchHasMore?: boolean;
  searchPageCache?: Record<string, Record<number, Series[]>>;
  searchContextKey?: string;
}

const readSavedHome = (): SavedHome => {
  try {
    return (JSON.parse(sessionStorage.getItem(HOME_STATE_KEY) ?? '{}') as SavedHome | null) ?? {};
  } catch {
    // Unreadable state is the same as none: the page loads fresh.
    return {};
  }
};

const Home: React.FC<HomeProps> = ({ 
  onNavigate, 
  user,
  globalSearchQuery,
  globalFilters,
  globalSearchSource,
  toggleFilters,
  active = true,
}) => {
  // Check if filters are active (dirty)
  const isProviderSearchSource =
    globalSearchSource === 'AllProviders' || isProviderSource(globalSearchSource);
  const defaultSortForSource = isProviderSearchSource ? 'Relevance' : 'Popularity';
  const isFiltersDirty =
    globalFilters.format !== 'All' ||
    globalFilters.status !== 'All' ||
    globalFilters.genre !== 'All' ||
    globalFilters.country !== 'All' ||
    globalFilters.sort !== defaultSortForSource;

  // Discovery Mode enabled if there is a search query OR GLOBAL filters are applied
  const isDiscoveryMode = globalSearchQuery.length > 0 || isFiltersDirty;
  const searchContextKey = useMemo(() => {
    return JSON.stringify({
      q: globalSearchQuery.trim(),
      f: globalFilters,
      s: globalSearchSource,
    });
  }, [globalSearchQuery, globalFilters, globalSearchSource]);

  // What the page last showed, so coming back to it is instant.
  const [saved] = useState(readSavedHome);
  const canRestoreSearch = Boolean(
    saved.searchContextKey === searchContextKey && Array.isArray(saved.searchResults),
  );
  const canRestoreDefault = Boolean(
    !isDiscoveryMode &&
      (saved.trending?.length || saved.popular?.length || saved.topRated?.length),
  );

  // Data States
  const [trending, setTrending] = useState<Series[]>(() => saved.trending ?? []); // Newest
  const [popular, setPopular] = useState<Series[]>(() => saved.popular ?? []);   // Popular
  const [topRated, setTopRated] = useState<Series[]>(() => saved.topRated ?? []); // Top Rated
  const [searchResults, setSearchResults] = useState<Series[]>(() =>
    canRestoreSearch ? (saved.searchResults ?? []) : [],
  ); // Search Results
  
  const apiReady = useApiReady();
  const { tracked: continueReading, onDevice: recentReads } = useContinueReading(user);
  const [loading, setLoading] = useState(() => !apiReady || !(canRestoreSearch || canRestoreDefault));
  const [loadError, setLoadError] = useState<string | null>(null);
  
  // View/Filter States for default view
  const [activeTab, setActiveTab] = useState<HomeTab>(() => saved.activeTab ?? 'Newest');
  const [tabPages, setTabPages] = useState(
    () => saved.tabPages ?? { Newest: 1, Popular: 1, TopRated: 1 },
  );
  const [tabHasMore, setTabHasMore] = useState(
    () => saved.tabHasMore ?? { Newest: true, Popular: true, TopRated: true },
  );
  const [tabLoadingMore, setTabLoadingMore] = useState({ Newest: false, Popular: false, TopRated: false });
  const [searchPage, setSearchPage] = useState(() => (canRestoreSearch ? (saved.searchPage || 1) : 1));
  const [searchHasMore, setSearchHasMore] = useState(() =>
    canRestoreSearch ? (saved.searchHasMore ?? true) : true,
  );
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchPendingProviders, setSearchPendingProviders] = useState(0);
  const [searchProviderStatuses, setSearchProviderStatuses] = useState<
    Partial<Record<ProviderType, ProviderSearchStatus>>
  >({});
  const [searchProviderErrors, setSearchProviderErrors] = useState<
    Partial<Record<ProviderType, ProviderErrorInfo>>
  >({});
  const [searchError, setSearchError] = useState<string | null>(null);
  const [pageInput, setPageInput] = useState('1');
  const searchPageCacheRef = useRef<Record<string, Record<number, Series[]>>>(
    canRestoreSearch && saved.searchPageCache ? saved.searchPageCache : {},
  );
  const tabPageCacheRef = useRef<Record<string, Record<number, Series[]>>>(
    saved.tabPageCache ?? {
      Newest: saved.trending?.length ? { 1: saved.trending } : {},
      Popular: saved.popular?.length ? { 1: saved.popular } : {},
      TopRated: saved.topRated?.length ? { 1: saved.topRated } : {},
    },
  );

  const prefetchCacheRef = useRef<Record<string, number>>({});
  const searchAllProvidersTokenRef = useRef(0);
  const searchAbortControllerRef = useRef<AbortController | null>(null);
  const defaultLoadInFlightRef = useRef(false);

  const gridRef = useRef<HTMLDivElement>(null);
  const restoredSearchKeyRef = useRef<string | null>(canRestoreSearch ? searchContextKey : null);

  const showProviderHealth =
    isDiscoveryMode && (globalSearchSource === 'AllProviders' || isProviderSource(globalSearchSource));
  const { health: scraperHealth, queue: scraperQueue } = useScraperStatus(showProviderHealth);

  const resolveScraperCapabilities = useCallback(
    async (signal?: AbortSignal): Promise<ScraperCapabilities | null> => {
      if (scraperHealth?.capabilities) {
        return scraperHealth.capabilities;
      }
      try {
        const health = await api.getScraperHealth({ signal });
        return health?.capabilities ?? null;
      } catch {
        // Offline or unstubbed health endpoints degrade gracefully to live provider searches.
        return null;
      }
    },
    [scraperHealth?.capabilities],
  );
  const activeProviderIds = useMemo(() => {
    if (globalSearchSource === 'AllProviders') {
      return allProviderOptions
        .map((provider) => provider.id)
        .filter((providerId) => providerBaseUrl(providerId));
    }
    if (isProviderSource(globalSearchSource) && providerBaseUrl(globalSearchSource)) {
      return [globalSearchSource];
    }
    return [];
  }, [globalSearchSource]);
  const providerStatusList = useMemo(() => {
    return activeProviderIds.map((providerId) => ({
      id: providerId,
      label: providerShortLabel(providerId),
      status: searchProviderStatuses[providerId] ?? 'pending',
      error: searchProviderErrors[providerId],
    }));
  }, [activeProviderIds, searchProviderErrors, searchProviderStatuses]);
  const providerStatusValues = providerStatusList.map((provider) => provider.status);
  const providerSearchAllDone =
    globalSearchSource === 'AllProviders' &&
    providerStatusValues.length > 0 &&
    providerStatusValues.every((status) => status !== 'pending');
  const providerSearchAllFailed =
    globalSearchSource === 'AllProviders' &&
    providerStatusValues.length > 0 &&
    providerStatusValues.every((status) => status === 'failed');
  const providerFailureSummary = useMemo(
    () =>
      providerStatusList.filter((provider) => provider.status === 'failed' && provider.error),
    [providerStatusList],
  );
  useEffect(() => {
    if (!apiReady) {
      if (!isDiscoveryMode && trending.length === 0) {
        setLoading(true);
      }
      return;
    }
    if (!isDiscoveryMode && trending.length === 0) {
      void loadDefaultData();
    }
  }, [apiReady, isDiscoveryMode]);

  const hasPendingPersistRef = useRef(false);
  const isFirstPersistEffectRef = useRef(true);
  const persistHomeStateRef = useRef<() => void>(() => {});
  const persistTimerRef = useRef<number | null>(null);

  persistHomeStateRef.current = () => {
    if (typeof window === 'undefined') return;
    const payload = {
      activeTab,
      trending,
      popular,
      topRated,
      tabPages,
      tabHasMore,
      tabPageCache: tabPageCacheRef.current,
      searchResults,
      searchPage,
      searchHasMore,
      searchPageCache: searchPageCacheRef.current,
      searchContextKey,
    };
    try {
      sessionStorage.setItem(HOME_STATE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage issues
    }
  };

  useEffect(() => {
    if (isFirstPersistEffectRef.current) {
      isFirstPersistEffectRef.current = false;
      return;
    }
    hasPendingPersistRef.current = true;
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      hasPendingPersistRef.current = false;
      persistHomeStateRef.current();
    }, 400);
    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      if (hasPendingPersistRef.current) {
        hasPendingPersistRef.current = false;
        persistHomeStateRef.current();
      }
    };
  }, [
    activeTab,
    trending,
    popular,
    topRated,
    tabPages,
    tabHasMore,
    searchResults,
    searchPage,
    searchHasMore,
    searchContextKey,
    isDiscoveryMode,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = sessionStorage.getItem(PREFETCH_CACHE_KEY);
      prefetchCacheRef.current = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    } catch {
      prefetchCacheRef.current = {};
    }
  }, []);

  useEffect(() => {
    if (continueReading.length === 0 || isDiscoveryMode) return;
    const isCoarsePointer =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    const saveData =
      typeof navigator !== 'undefined' &&
      Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);
    if (isCoarsePointer || saveData) return;

    let cancelled = false;

    const now = Date.now();
    const freshItems = continueReading.filter((item) => now - item.timestamp <= ACTIVE_WINDOW_MS);
    const sorted = freshItems.sort((a, b) => b.timestamp - a.timestamp).slice(0, 2);

    const shouldPrefetch = (key: string) => {
      const last = prefetchCacheRef.current[key] ?? 0;
      return now - last > PREFETCH_TTL_MS;
    };

    const markPrefetched = (key: string) => {
      prefetchCacheRef.current[key] = Date.now();
      try {
        sessionStorage.setItem(PREFETCH_CACHE_KEY, JSON.stringify(prefetchCacheRef.current));
      } catch {
        // Ignore storage issues
      }
    };

    const warmCache = async () => {
      for (const item of sorted) {
        if (cancelled) return;
        const provider = isProviderSource(item.source) ? item.source : Providers.AsuraScans;
        const key = item.anilistId
          ? `anilist:${item.anilistId}`
          : `provider:${provider}:${item.providerSeriesId || item.id}`;
        if (!shouldPrefetch(key)) continue;

        try {
          if (item.providerSeriesId) {
            await api.getSeriesDetails(item.providerSeriesId, provider);
          } else if (item.anilistId) {
            await api.getMappedProviderDetails(item.anilistId, provider);
          } else if (isProviderSource(item.source)) {
            await api.getSeriesDetails(item.id, provider);
          }
          markPrefetched(key);
        } catch (error) {
          console.warn('Prefetch warmup failed', error);
        }
      }
    };

    const timer = window.setTimeout(() => {
      void warmCache();
    }, 1200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [continueReading, isDiscoveryMode]);

  // Trigger global search when global props change (Debounced)
  useEffect(() => {
     if (!apiReady) return;
     if (!isDiscoveryMode) {
        setSearchResults([]); 
        setSearchPage(1);
        setSearchHasMore(true);
        setSearchLoadingMore(false);
        // If we exited discovery mode (cleared search/filters), ensure default data is there if missing
        if (trending.length === 0 && !loading && !loadError) void loadDefaultData();
        return;
     }

     if (restoredSearchKeyRef.current === searchContextKey) {
        restoredSearchKeyRef.current = null;
        return;
     }

     const timer = setTimeout(() => {
        setSearchPage(1);
        setSearchHasMore(true);
        void handleGlobalSearch(1, false);
     }, SEARCH_DEBOUNCE_MS);

     return () => {
        clearTimeout(timer);
        if (searchAbortControllerRef.current) {
          searchAbortControllerRef.current.abort();
          searchAbortControllerRef.current = null;
        }
     };
  }, [apiReady, searchContextKey, isDiscoveryMode]);

  const loadDefaultData = async () => {
    if (!apiReady || defaultLoadInFlightRef.current) return;
    defaultLoadInFlightRef.current = true;
    setLoadError(null);
    setLoading(true);
    try {
      const needTopRated = activeTab === 'Top Rated';
      const [trendingData, popularData, topRatedData] = await Promise.all([
        anilistApi.getTrending(1),
        anilistApi.getPopular(1),
        needTopRated ? anilistApi.getTopRated(1) : Promise.resolve<Series[] | null>(null),
      ]);

      setTrending(trendingData);
      setPopular(popularData);
      if (topRatedData) setTopRated(topRatedData);
      tabPageCacheRef.current = {
        Newest: { 1: trendingData },
        Popular: { 1: popularData },
        TopRated: topRatedData ? { 1: topRatedData } : {},
      };
      setTabPages({ Newest: 1, Popular: 1, TopRated: 1 });
      setTabHasMore({
        Newest: trendingData.length > 0,
        Popular: popularData.length > 0,
        TopRated: topRatedData ? topRatedData.length > 0 : true,
      });
    } catch (e) {
      console.warn("Failed to load default data", e);
      setLoadError(
        e instanceof Error && e.message
          ? e.message
          : 'Unable to reach the ManVerse API.',
      );
    } finally {
      defaultLoadInFlightRef.current = false;
      setLoading(false);
    }
  };

  const searchAllProviders = async (query: string, page = 1, signal?: AbortSignal) => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearchHasMore(false);
      setSearchLoadingMore(false);
      setSearchProviderStatuses({});
      setSearchProviderErrors({});
      setSearchError(null);
      return;
    }

    const providers = allProviderOptions
      .map((provider) => provider.id)
      .filter((providerId) => providerBaseUrl(providerId));
    const token = ++searchAllProvidersTokenRef.current;

    const capabilities = await resolveScraperCapabilities(signal);
    if (searchAllProvidersTokenRef.current !== token || signal?.aborted) return;

    const capabilityByProvider = new Map(
      (capabilities?.providers ?? []).map((entry) => [entry.provider, entry]),
    );
    const availableProviders = providers.filter((providerId) => {
      const cap = capabilityByProvider.get(providerId);
      return !cap || cap.available;
    });
    const totalProviders = availableProviders.length;

    const initialStatuses: Partial<Record<ProviderType, ProviderSearchStatus>> = {};
    const initialErrors: Partial<Record<ProviderType, ProviderErrorInfo>> = {};
    for (const providerId of providers) {
      const cap = capabilityByProvider.get(providerId);
      if (cap && !cap.available) {
        initialStatuses[providerId] = 'failed';
        initialErrors[providerId] = getUnavailableProviderError(cap);
      } else {
        initialStatuses[providerId] = 'pending';
      }
    }

    setSearchPendingProviders(totalProviders);
    setSearchResults([]);
    setSearchHasMore(false);
    setSearchLoadingMore(false);
    setSearchProviderStatuses(initialStatuses);
    setSearchProviderErrors(initialErrors);
    setSearchError(null);
    if (totalProviders === 0) {
      setLoading(false);
      return;
    }

    const merged = new Map<string, Series>();
    let anyHasNextPage = false;

    await Promise.allSettled(
      availableProviders.map(async (providerId) => {
        try {
          const meta = await api.searchProviderSeriesMeta(trimmed, providerId, page, { signal });
          if (searchAllProvidersTokenRef.current !== token || signal?.aborted) return;
          if (meta.hasNextPage) anyHasNextPage = true;
          meta.results.forEach((series) => {
            merged.set(`${providerId}:${series.id}`, series);
          });
          setSearchResults(
            sortProviderSearchResults(Array.from(merged.values()), globalFilters.sort),
          );
          setSearchHasMore(anyHasNextPage);
          setSearchProviderStatuses((prev) => ({
            ...prev,
            [providerId]: 'success',
          }));
          setSearchProviderErrors((prev) => {
            if (!prev[providerId]) return prev;
            const { [providerId]: _, ...rest } = prev;
            return rest;
          });
        } catch (error) {
          if (
            searchAllProvidersTokenRef.current !== token ||
            signal?.aborted ||
            (error instanceof Error && error.name === 'AbortError')
          ) {
            return;
          }
          const errorInfo = getProviderErrorInfo(error);
          setSearchProviderStatuses((prev) => ({
            ...prev,
            [providerId]: 'failed',
          }));
          setSearchProviderErrors((prev) => ({
            ...prev,
            [providerId]: errorInfo,
          }));
        } finally {
          if (searchAllProvidersTokenRef.current !== token || signal?.aborted) return;
          setSearchPendingProviders((prev) => {
            const next = Math.max(prev - 1, 0);
            if (next < totalProviders) {
              setLoading(false);
            }
            if (next === 0) {
              setLoading(false);
            }
            return next;
          });
        }
      }),
    );

    if (searchAllProvidersTokenRef.current === token && !signal?.aborted) {
      setSearchPendingProviders(0);
      setSearchHasMore(anyHasNextPage);
      if (merged.size === 0) {
        setSearchResults([]);
      }
    }
  };

  const handleGlobalSearch = async (page = 1, append = false) => {
    const isProviderSearch = globalSearchSource === 'AllProviders' || isProviderSource(globalSearchSource);
    if (isProviderSearch && !globalSearchQuery.trim()) {
      setSearchResults([]);
      setSearchHasMore(false);
      setSearchError(null);
      return;
    }
    if (searchAbortControllerRef.current) {
      searchAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    searchAbortControllerRef.current = controller;
    const { signal } = controller;

    if (!isProviderSearch) {
      setSearchProviderStatuses({});
      setSearchProviderErrors({});
    }
    if (!append) setLoading(true);
    try {
      // Map UI Sort to API Sort
      let apiSort = 'POPULARITY_DESC';
      if (globalFilters.sort === 'Score') apiSort = 'SCORE_DESC';
      if (globalFilters.sort === 'Last Updated') apiSort = 'UPDATED_AT_DESC';
      if (globalFilters.sort === 'Title') apiSort = 'TITLE_ROMAJI';
      if (globalFilters.sort === 'Trending') apiSort = 'TRENDING_DESC';

      const apiFilters: ISearchFilters = {
         ...globalFilters,
         sort: apiSort
      };

      let results: Series[] = [];
      if (globalSearchSource === 'AllProviders') {
        await searchAllProviders(globalSearchQuery.trim(), page, signal);
        return;
      }
      if (isProviderSource(globalSearchSource)) {
        try {
          const capabilities = await resolveScraperCapabilities(signal);
          if (signal.aborted) return;
          const cap = capabilities?.providers?.find(
            (entry) => entry.provider === globalSearchSource,
          );
          if (cap && !cap.available) {
            const errorInfo = getUnavailableProviderError(cap);
            setSearchResults([]);
            setSearchHasMore(false);
            setSearchError(errorInfo.message);
            setSearchProviderStatuses({ [globalSearchSource]: 'failed' });
            setSearchProviderErrors({ [globalSearchSource]: errorInfo });
            return;
          }

          setSearchProviderStatuses({ [globalSearchSource]: 'pending' });
          setSearchProviderErrors({});
          const meta = await api.searchProviderSeriesMeta(globalSearchQuery, globalSearchSource, page, { signal });
          if (signal.aborted) return;
          results = sortProviderSearchResults(meta.results, globalFilters.sort);
          setSearchResults(results);
          setSearchHasMore(meta.hasNextPage);
          setSearchError(null);
          setSearchProviderStatuses({ [globalSearchSource]: 'success' });
        } catch (error) {
          if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
          const errorInfo = getProviderErrorInfo(error);
          setSearchResults([]);
          setSearchHasMore(false);
          setSearchError(errorInfo.message);
          setSearchProviderStatuses({ [globalSearchSource]: 'failed' });
          setSearchProviderErrors({ [globalSearchSource]: errorInfo });
        }
      } else {
        results = await api.searchSeries(globalSearchQuery, globalSearchSource, apiFilters, page, { signal });
        if (signal.aborted) return;
        setSearchResults(results);
        setSearchHasMore(results.length > 0);
      }
      if (!searchPageCacheRef.current[searchContextKey]) {
        searchPageCacheRef.current[searchContextKey] = {};
      }
      searchPageCacheRef.current[searchContextKey][page] = results;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      throw error;
    } finally {
      if (searchAbortControllerRef.current === controller) {
        searchAbortControllerRef.current = null;
      }
      if (!signal.aborted) {
        if (!append) setLoading(false);
        setSearchLoadingMore(false);
      }
    }
  };

  const loadTabPage = async (tab: HomeTab, page: number) => {
    const tabKey = tab === 'Top Rated' ? 'TopRated' : tab;
    const cached = tabPageCacheRef.current[tabKey]?.[page];
    if (cached) {
      if (tab === 'Newest') setTrending(cached);
      if (tab === 'Popular') setPopular(cached);
      if (tab === 'Top Rated') setTopRated(cached);
      setTabPages((prev) => ({ ...prev, [tabKey]: page }));
      setTabHasMore((prev) => ({ ...prev, [tabKey]: cached.length > 0 }));
      return;
    }

    setTabLoadingMore((prev) => ({ ...prev, [tabKey]: true }));
    try {
      let data: Series[] = [];
      if (tab === 'Newest') {
        data = await anilistApi.getTrending(page);
        setTrending(data);
      } else if (tab === 'Popular') {
        data = await anilistApi.getPopular(page);
        setPopular(data);
      } else {
        data = await anilistApi.getTopRated(page);
        setTopRated(data);
      }
      if (!tabPageCacheRef.current[tabKey]) {
        tabPageCacheRef.current[tabKey] = {};
      }
      tabPageCacheRef.current[tabKey][page] = data;
      setTabPages((prev) => ({ ...prev, [tabKey]: page }));
      setTabHasMore((prev) => ({ ...prev, [tabKey]: data.length > 0 }));
    } finally {
      setTabLoadingMore((prev) => ({ ...prev, [tabKey]: false }));
    }
  };

  const scrollGridIntoViewIfAbove = useCallback(() => {
    const grid = gridRef.current;
    if (grid && grid.getBoundingClientRect().top < 0) {
      grid.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  const handleSearchPageChange = async (page: number) => {
    if (page < 1) return;
    if (searchLoadingMore) return;
    if (globalSearchSource === 'AllProviders') {
      setSearchHasMore(false);
      return;
    }
    const cache = searchPageCacheRef.current[searchContextKey]?.[page];
    setSearchPage(page);
    if (cache) {
      if (isProviderSource(globalSearchSource)) {
        const nextResults = sortProviderSearchResults(cache, globalFilters.sort);
        setSearchResults(nextResults);
      } else {
        setSearchResults(cache);
      }
      if (isProviderSource(globalSearchSource)) {
        const meta = api.peekProviderSearchCache(globalSearchQuery, globalSearchSource, page);
        setSearchHasMore(meta?.hasNextPage ?? cache.length > 0);
      } else {
        setSearchHasMore(cache.length > 0);
      }
      scrollGridIntoViewIfAbove();
      return;
    }
    setSearchLoadingMore(true);
    await handleGlobalSearch(page, false);
    scrollGridIntoViewIfAbove();
  };

  const handleTabPageChange = async (page: number) => {
    if (page < 1) return;
    const tabKey = activeTab === 'Top Rated' ? 'TopRated' : activeTab;
    if (tabLoadingMore[tabKey]) return;
    await loadTabPage(activeTab, page);
    scrollGridIntoViewIfAbove();
  };

  // Determine which list to show based on search or tab
  const getBaseSeriesList = () => {
    if (isDiscoveryMode) return searchResults;
    switch (activeTab) {
      case 'Popular': return popular;
      case 'Top Rated': return topRated;
      case 'Newest': default: return trending;
    }
  };

  const baseList = getBaseSeriesList();
  const activeTabKey = activeTab === 'Top Rated' ? 'TopRated' : activeTab;
  const canLoadMore = isDiscoveryMode ? searchHasMore : tabHasMore[activeTabKey];
  const isLoadingMore = isDiscoveryMode ? searchLoadingMore : tabLoadingMore[activeTabKey];
  const currentPage = isDiscoveryMode ? searchPage : tabPages[activeTabKey];

  const canGoPrev = currentPage > 1;
  const canGoFirst = currentPage > 1;

  const prevActiveTabRef = useRef<HomeTab>(activeTab);
  useEffect(() => {
    if (!apiReady || isDiscoveryMode) return;
    const page = tabPages[activeTabKey] || 1;
    const hasCache = Boolean(tabPageCacheRef.current[activeTabKey]?.[page]?.length);
    const tabChanged = prevActiveTabRef.current !== activeTab;
    prevActiveTabRef.current = activeTab;
    if (hasCache) return;
    if (!tabChanged && defaultLoadInFlightRef.current) return;
    if (!tabChanged && activeTab !== 'Top Rated') return;
    void loadTabPage(activeTab, page);
  }, [activeTab, apiReady]);

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const handleJumpToPage = async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const target = Number(trimmed);
    if (!Number.isFinite(target) || target < 1) return;
    if (target === currentPage) return;
    if (isDiscoveryMode) {
      await handleSearchPageChange(target);
    } else {
      await handleTabPageChange(target);
    }
  };

  const handleSeriesClick = useCallback(
    (item: Series) => {
      onNavigate(
        'details',
        isProviderSource(item.source) ? { id: item.id, source: item.source } : item.id,
      );
    },
    [onNavigate],
  );

  const piles = useMemo(
    () =>
      [
        {
          name: 'Continue',
          items: [...continueReading, ...recentReads]
            .sort((a, b) => b.timestamp - a.timestamp)
            .map((item) => {
              const chapter = parseChapterNumber(item.chapterNumber);
              const left = item.total && chapter !== null ? item.total - chapter : 0;
              return {
                id: item.anilistId || item.id,
                title: item.title,
                cover: item.cover,
                detail: [
                  chapter ? `Chapter ${chapter}` : 'Not started',
                  left > 0 && `${left} to go`,
                  isProviderSource(item.source) && `on ${providerShortLabel(item.source)}`,
                ]
                  .filter(Boolean)
                  .join(', '),
                action: chapter ? 'Continue' : 'Start',
                onAct: () => void resumeReading(item, onNavigate),
                onOpen: () => openSeries(item, onNavigate),
              };
            }),
        },
        {
          name: 'Trending',
          items: trending.slice(0, 20).map((series) => ({
            id: series.id,
            title: series.title,
            cover: series.image,
            detail: [series.genres?.slice(0, 3).join(', '), series.rating !== 'N/A' && `rated ${series.rating}`].filter(Boolean).join(', '),
            action: 'Open',
            onAct: () => onNavigate('details', series.id),
            onOpen: () => onNavigate('details', series.id),
          })),
        },
      ].filter((pile) => pile.items.length > 0),
    [continueReading, recentReads, trending, onNavigate],
  );

  return (
    <div
      className="min-h-app pb-20 px-4 sm:px-6 lg:px-8 max-w-[1600px] mx-auto pt-8"
    >
      
      {/* 2. Main Layout Grid (Left Content + Right Sidebar) */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-x-14 gap-y-8">
         
         {/* LEFT COLUMN (Main Content) */}
         <div className="xl:col-span-3 min-w-0 space-y-14">

            {/* What you are reading, and what everyone else is */}
            {!isDiscoveryMode && (
              <Deck
                piles={piles}
                aside={
                  continueReading.length + recentReads.length > 0 && (
                    <div className="flex flex-none gap-5 text-sm font-semibold text-gray-400">
                      <button type="button" onClick={() => onNavigate('recent-reads')} className="hover:text-white">
                        History
                      </button>
                      <button type="button" onClick={() => onNavigate('library')} className="hover:text-white">
                        Library
                      </button>
                    </div>
                  )
                }
              />
            )}

            {/* Login Banner */}
            {!user && !isDiscoveryMode && <LoginBanner />}

            {/* Content Grid */}
            <div ref={gridRef} className="scroll-mt-28 space-y-6">
               {/* Tab Filters (Only if NOT in discovery mode) */}
               {!isDiscoveryMode && (
                 <div className="flex flex-col gap-4">
                    <div className="segmented self-start" role="tablist" aria-label="Browse">
                      {HOME_TABS.map((tab) => (
                        <button
                          key={tab}
                          type="button"
                          role="tab"
                          aria-selected={activeTab === tab}
                          data-active={activeTab === tab}
                          onClick={() => setActiveTab(tab)}
                          className="segment"
                        >
                          {activeTab === tab && <LiquidPill layoutId="home-tab-pill" />}
                          <span className="relative">{tab}</span>
                        </button>
                      ))}
                    </div>
                 </div>
               )}

               {/* Results Title (Discovery Mode) */}
               {isDiscoveryMode && (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                       <div>
                           <h2 className="title text-3xl">
                              {globalSearchQuery ? `Results for "${globalSearchQuery}"` : 'Filtered Results'}
                           </h2>
                           {searchResults.length > 0 && <span className="text-sm text-gray-500">{searchResults.length} matches found</span>}
                       </div>
                       <div className="flex items-center gap-2 flex-wrap">
                          <button
                            onClick={toggleFilters}
                            className="btn btn-quiet h-9 min-h-0"
                          >
                            <SortIcon className="w-3.5 h-3.5" />
                            Sort: {globalFilters.sort}
                          </button>
                          <div className="text-sm text-gray-400">
                            Source: {globalSearchSource === 'AllProviders' ? 'All Providers' : globalSearchSource}
                          </div>
                          {globalSearchSource === 'AllProviders' && searchPendingProviders > 0 && (
                            <div className="text-sm text-gray-300">
                              Searching {searchPendingProviders} provider{searchPendingProviders === 1 ? '' : 's'}...
                            </div>
                          )}
                       </div>
                    </div>
                  {showProviderHealth && (
                    <ProviderHealthPanel
                      health={scraperHealth}
                      queue={scraperQueue}
                      className="mt-4"
                    />
                  )}
                  {(globalSearchSource === 'AllProviders' || isProviderSource(globalSearchSource)) &&
                    providerStatusValues.length > 0 && (
                      <div className="mt-4 space-y-3">
                        <ProviderStatusPills items={providerStatusList} />
                        {providerFailureSummary.length > 0 && (
                          <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-xs sm:text-sm text-gray-300">
                            <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-400">
                              Provider alerts
                            </div>
                            <div className="mt-2 space-y-1">
                              {providerFailureSummary.map((provider) => (
                                <div key={provider.id} className="flex items-start gap-2">
                                  <span
                                    className={`mt-1 h-2 w-2 rounded-full ${
                                      provider.error?.tone === 'rate' || provider.error?.tone === 'busy'
                                        ? 'bg-amber-400'
                                        : provider.error?.tone === 'timeout'
                                          ? 'bg-orange-400'
                                          : 'bg-red-400'
                                    }`}
                                  />
                                  <div>
                                    <span className="font-semibold text-white">{provider.label}</span>
                                    <span className="text-gray-400"> — {provider.error?.message}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
               )}

               {/* Grid */}
               {loading || (!apiReady && !isDiscoveryMode && baseList.length === 0) ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-6">
                    {[...Array(8)].map((_, i) => (
                      <div key={i} className="flex flex-col gap-3">
                        <div className="skeleton aspect-[2/3] w-full" />
                        <div className="skeleton h-4 w-3/4" />
                      </div>
                    ))}
                  </div>
               ) : (
                  <>
                    <div
                      key={`${activeTab}-${currentPage}`}
                      className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 2xl:grid-cols-5 gap-x-5 gap-y-9"
                    >
                       {baseList.length > 0 ? (
                          baseList.map((item) => (
                             <SeriesCard 
                                key={`${item.source ?? 'AniList'}:${item.id}`} 
                                series={item} 
                                onClick={handleSeriesClick}
                             />
                          ))
                       ) : (
                          <div className="col-span-full py-20 text-center text-gray-500 flex flex-col items-center">
                             <SearchIcon className="mb-4 h-8 w-8 opacity-40" />
                             {!isDiscoveryMode && loadError ? (
                               <>
                                 <p className="text-lg font-medium text-gray-200">
                                   Couldn&apos;t load series
                                 </p>
                                 <p className="mt-1 text-sm text-gray-400 max-w-md">{loadError}</p>
                                 <button
                                   type="button"
                                   onClick={() => void loadDefaultData()}
                                   className="btn btn-primary mt-4"
                                 >
                                   Retry
                                 </button>
                               </>
                             ) : globalSearchSource === 'AllProviders' && providerStatusValues.length > 0 ? (
                               <p className="text-lg font-medium">
                                 {searchPendingProviders > 0
                                   ? 'Searching providers... results will appear as they finish.'
                                   : providerSearchAllFailed
                                     ? 'All providers failed to respond. Try again or use a direct URL.'
                                     : providerSearchAllDone
                                       ? 'All providers finished. Try another title or refine the search.'
                                       : 'Waiting for providers...'}
                               </p>
                             ) : searchError && isProviderSource(globalSearchSource) ? (
                               <p className="text-lg font-medium">{searchError}</p>
                             ) : (
                               <p className="text-lg font-medium">No results found.</p>
                             )}
                             {isDiscoveryMode && (
                                <button onClick={toggleFilters} className="mt-4 text-primary hover:underline">Adjust filters</button>
                             )}
                          </div>
                       )}
                    </div>
                    {baseList.length > 0 && (canGoPrev || canLoadMore) && (
                      <div className="flex flex-wrap items-center justify-center gap-4 pt-6">
                        <button
                          onClick={() =>
                            isDiscoveryMode
                              ? handleSearchPageChange(1)
                              : handleTabPageChange(1)
                          }
                          disabled={!canGoFirst || isLoadingMore}
                          className="btn btn-quiet"
                        >
                          First
                        </button>
                        <button
                          onClick={() =>
                            isDiscoveryMode
                              ? handleSearchPageChange(currentPage - 1)
                              : handleTabPageChange(currentPage - 1)
                          }
                          disabled={!canGoPrev || isLoadingMore}
                          className="btn btn-quiet"
                        >
                          Previous
                        </button>
                        <div className="text-sm font-semibold text-gray-400">
                          Page {currentPage}
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="text-xs font-semibold text-gray-500 uppercase tracking-widest">
                            Jump
                          </label>
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            value={pageInput}
                            onChange={(event) => setPageInput(event.target.value.replace(/[^\d]/g, ''))}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                void handleJumpToPage(pageInput);
                              }
                            }}
                            aria-label="Page number"
                            className="field w-16 text-center"
                            placeholder="1"
                          />
                          <button
                            onClick={() => handleJumpToPage(pageInput)}
                            disabled={isLoadingMore}
                            className="btn btn-quiet"
                          >
                            Go
                          </button>
                        </div>
                        <button
                          onClick={() =>
                            isDiscoveryMode
                              ? handleSearchPageChange(currentPage + 1)
                              : handleTabPageChange(currentPage + 1)
                          }
                          disabled={!canLoadMore || isLoadingMore}
                          className="btn btn-quiet"
                        >
                          {isLoadingMore ? 'Loading...' : 'Next'}
                        </button>
                      </div>
                    )}
                  </>
               )}
            </div>
         </div>

         {/* RIGHT COLUMN (Sidebar) */}
         <div className="hidden xl:block col-span-1 space-y-8">
             <div className="sticky top-28 space-y-12 pt-1">
                 <SidebarList 
                    title="Trending" 
                    items={trending.slice(0, 5)} 
                    onNavigate={(id) => onNavigate('details', id)}
                 />

                 <SidebarList 
                    title="All Time Popular" 
                    items={popular.slice(0, 5)} 
                    onNavigate={(id) => onNavigate('details', id)}
                 />
             </div>
         </div>

      </div>
    </div>
  );
};

export default Home;

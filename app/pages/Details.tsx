import Picker from '../components/Picker';
import { openExternal } from '../lib/external';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Chapter,
  Series,
  SeriesDetails,
  type DownloadedChapter,
  type ScraperCapabilities,
} from '../types';
import { api } from '../lib/api';
import { anilistApi } from '../lib/anilist';
import { history, type HistoryItem } from '../lib/history';
import { ChevronLeft, StarIcon, ChevronDown, SearchIcon, LibraryIcon } from '../components/Icons';
import SeriesCard from '../components/SeriesCard';
import { applyCoverAtmosphere, clearCoverAtmosphere } from '../lib/cover-atmosphere';
import { knownCover, landed } from '../lib/cover-travel';
import WhereToRead from './details/WhereToRead';
import ProviderHealthPanel from '../components/ProviderHealthPanel';
import { useNotification } from '../lib/notifications';
import { useDownloadQueue } from '../hooks/useDownloadQueue';
import { desktopApi } from '../lib/desktop';
import { AnimatePresence, m } from 'framer-motion';
import { queryClient } from '../lib/query-client';
import {
  Providers,
  type ProviderType,
  type Source,
  isProviderSource,
  providerBaseUrl,
  providerLabel,
  allProviderOptions,
  providerShortLabel,
} from '../lib/providers';
import { useScraperStatus } from '../lib/useScraperStatus';
import type { View } from '../lib/navigation';
import {
  DEFAULT_PROVIDER,
  detectProviderFromSeriesId,
  EXPERIMENTAL_PROVIDERS,
  formatCountryLabel,
  formatEnumLabel,
  formatFuzzyDate,
  formatNumber,
  formatTimeAgo,
  parseAniListId,
  PROVIDERS,
} from './details/helpers';
import {
  getProviderErrorInfo,
  getUnavailableProviderError,
  type ProviderErrorInfo,
  type ProviderSearchStatus,
} from '../lib/provider-status';
import type { ReconcileChoice, ReconcileContext } from './details/types';
import {
  buildProviderSearchTerms,
  isAbortError,
  normalizeProviderInput,
  providerFallbackTerms,
  rankProviderResults,
  searchByNames,
} from './details/provider-search';
import {
  getChapterByProgress,
  getChapterOrder,
  getLatestChapter,
  getReadIdsForProgress,
  parseChapterNumber,
} from './details/chapter-utils';

interface DetailsProps {
  seriesId: string;
  source?: Source;
  onNavigate: (view: View, data?: unknown) => void;
  onBack: () => void;
  user?: { id?: number } | null;
}

const Details: React.FC<DetailsProps> = ({ seriesId, source, onNavigate, onBack, user }) => {
  const initialDetails = queryClient.getQueryData<SeriesDetails>(['anilist-media', seriesId]) ?? null;
  const initialProviderSeries =
    queryClient.getQueryData<SeriesDetails>(['details-provider-series', seriesId]) ?? null;
  const [data, setData] = useState<SeriesDetails | null>(initialDetails);
  const [loading, setLoading] = useState(!initialDetails);
  const { notify } = useNotification();
  
  // View State
  const [activeTab, setActiveTab] = useState<'Chapters' | 'Info' | 'Recommendations'>('Chapters');

  // Provider Reading State
  const [providerLoading, setProviderLoading] = useState(false);
  const [providerRefreshing, setProviderRefreshing] = useState(false);
  const [providerCacheHit, setProviderCacheHit] = useState(false);
  const [providerResults, setProviderResults] = useState<Series[] | null>(null);
  const [providerTried, setProviderTried] = useState<Partial<Record<ProviderType, string[]>>>({});
  const [providerSearchScope, setProviderSearchScope] = useState<'single' | 'all'>('single');
  const [providerSearchStatuses, setProviderSearchStatuses] = useState<
    Partial<Record<ProviderType, ProviderSearchStatus>>
  >({});
  const [providerSearchErrors, setProviderSearchErrors] = useState<
    Partial<Record<ProviderType, ProviderErrorInfo>>
  >({});
  const [activeProviderSeries, setActiveProviderSeries] = useState<SeriesDetails | null>(
    initialProviderSeries,
  );
  const [selectedProvider, setSelectedProvider] = useState<ProviderType>(
    initialProviderSeries && isProviderSource(initialProviderSeries.source)
      ? initialProviderSeries.source
      : DEFAULT_PROVIDER,
  );
  const [showProviderMenu, setShowProviderMenu] = useState(false);
  const [manualQuery, setManualQuery] = useState('');
  const [manualProviderUrl, setManualProviderUrl] = useState('');
  const [historyMatch, setHistoryMatch] = useState<HistoryItem | null>(null);
  const [readChapterIds, setReadChapterIds] = useState<Set<string>>(new Set());
  const dataSource: Source = data?.source ?? 'AniList';
  const [queuedChapterIds, setQueuedChapterIds] = useState<Set<string>>(new Set());
  const [deletingDownloadId, setDeletingDownloadId] = useState<number | null>(null);
  const [cancelingJobId, setCancelingJobId] = useState<string | null>(null);
  const [activeScoreIndex, setActiveScoreIndex] = useState<number | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedChapterIds, setSelectedChapterIds] = useState<Set<string>>(new Set());
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [rangeMarking, setRangeMarking] = useState(false);
  const [anilistQuery, setAnilistQuery] = useState('');
  const [anilistResults, setAnilistResults] = useState<Series[]>([]);
  const [anilistManualInput, setAnilistManualInput] = useState('');
  const [anilistSearchLoading, setAnilistSearchLoading] = useState(false);
  const [linkingAniList, setLinkingAniList] = useState(false);
  const [linkedAniList, setLinkedAniList] = useState<{ id: string; title: string; image?: string } | null>(null);
  const [showAniListRemap, setShowAniListRemap] = useState(false);
  const [showProviderRemap, setShowProviderRemap] = useState(false);
  const [previousProviderSeries, setPreviousProviderSeries] = useState<SeriesDetails | null>(null);
  const [reconcileContext, setReconcileContext] = useState<ReconcileContext | null>(null);
  const [reconcileChoice, setReconcileChoice] = useState<ReconcileChoice>('higher');
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [loadingSelection, setLoadingSelection] = useState<{
    id: string;
    provider: ProviderType;
  } | null>(null);
  const [mappedLoadError, setMappedLoadError] = useState<{
    provider: ProviderType;
    message: string;
  } | null>(null);
  const providerSearchTokenRef = useRef(0);
  const autoProviderSearchRef = useRef<string | null>(null);
  const providerSearchAbortRef = useRef<AbortController | null>(null);
  const providerSelectTokenRef = useRef(0);
  const providerSelectAbortRef = useRef<AbortController | null>(null);
  const tryOtherNamesAbortRef = useRef<Map<ProviderType, AbortController>>(new Map());
  const [mappingResolvedForId, setMappingResolvedForId] = useState<string | null>(null);
  const showProviderHealth = providerLoading || providerResults !== null || showProviderRemap;
  const { health: scraperHealth, queue: scraperQueue } = useScraperStatus(showProviderHealth);

  // Chapter Search State
  const [chapterSearchQuery, setChapterSearchQuery] = useState('');
  
  // Pagination state
  const [visibleChapters, setVisibleChapters] = useState(100);

  // Library State
  const [userStatus, setUserStatus] = useState<string | null>(null);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);

  const heroCover = data?.image ?? knownCover(seriesId)?.image ?? null;
  useEffect(() => {
    if (heroCover) applyCoverAtmosphere(heroCover);
  }, [heroCover]);
  useEffect(() => () => clearCoverAtmosphere(), []);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const cachedDetails = queryClient.getQueryData<SeriesDetails>(['anilist-media', seriesId]) ?? null;
      const cachedProvider =
        queryClient.getQueryData<SeriesDetails>(['details-provider-series', seriesId]) ?? null;
      setLoading(!cachedDetails);
      setActiveTab('Chapters');
      setActiveProviderSeries(cachedProvider);
      setProviderResults(null);
      setProviderLoading(false);
      setProviderRefreshing(false);
      setProviderCacheHit(false);
      setProviderSearchScope('single');
      setProviderSearchStatuses({});
      setProviderSearchErrors({});
      setManualQuery('');
      setManualProviderUrl('');
      setShowProviderMenu(false);
      setHistoryMatch(null);
      setReadChapterIds(new Set());
      setAnilistQuery('');
      setAnilistResults([]);
      setAnilistManualInput('');
      setAnilistSearchLoading(false);
      setRangeStart('');
      setRangeEnd('');
      setRangeMarking(false);
      setLinkingAniList(false);
      setLinkedAniList(null);
      setShowAniListRemap(false);
      setShowProviderRemap(false);
      setPreviousProviderSeries(null);
      setReconcileContext(null);
      setReconcileChoice('higher');
      setReconcileLoading(false);
      setLoadingSelection(null);
      setMappedLoadError(null);
      setMappingResolvedForId(cachedDetails ? cachedDetails.id : null);
      setData(cachedDetails);
      if (cachedDetails?.userListStatus) {
        setUserStatus(cachedDetails.userListStatus);
      }
      try {
        // Determine source based on ID format (Numeric = AniList, String = Provider)
        const inferredProvider = detectProviderFromSeriesId(seriesId);
        const isNumericId = /^\d+$/.test(seriesId);
        const resolvedSource: Source = isNumericId
          ? 'AniList'
          : source && isProviderSource(source)
            ? source
            : inferredProvider ?? DEFAULT_PROVIDER;
        const details = await api.getSeriesDetails(seriesId, resolvedSource, {
          signal: controller.signal,
        });
        await landed();
        if (controller.signal.aborted) return;
        queryClient.setQueryData(['anilist-media', seriesId], details);
        setData(details);
        setUserStatus(details.userListStatus || null);

        // If we loaded directly from provider (e.g. from Home provider search), set it as active for reading
        if (isProviderSource(resolvedSource)) {
           queryClient.setQueryData(['details-provider-series', seriesId], details);
           setActiveProviderSeries(details);
           setMappingResolvedForId(details.id);
        }
      } catch (e) {
        if (controller.signal.aborted || (e instanceof Error && e.name === 'AbortError')) return;
        console.error(e);
        notify("Failed to load series details.", 'error');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      controller.abort();
      providerSearchTokenRef.current += 1;
      if (providerSearchAbortRef.current) {
        providerSearchAbortRef.current.abort();
        providerSearchAbortRef.current = null;
      }
      tryOtherNamesAbortRef.current.forEach((ctrl) => ctrl.abort());
      tryOtherNamesAbortRef.current.clear();
      providerSelectTokenRef.current += 1;
      if (providerSelectAbortRef.current) {
        providerSelectAbortRef.current.abort();
        providerSelectAbortRef.current = null;
      }
    };
  }, [seriesId, source]);

  // Mapping-first flow: fetch mappings first, and ONLY fetch mapped provider details if an active mapping exists.
  useEffect(() => {
    if (!data) return;
    if (isProviderSource(dataSource)) {
      if (selectedProvider !== dataSource) {
        setSelectedProvider(dataSource);
      }
      setMappingResolvedForId(data.id);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    const currentDataId = data.id;

    const resolveMapping = async () => {
      try {
        const mappings = await api.getProviderMappings(currentDataId, {
          signal: controller.signal,
        });
        if (cancelled || controller.signal.aborted) return;

        if (mappings?.length) {
          const activeMapping =
            mappings.find((mapping) => mapping.mapping?.is_active === 1) ?? mappings[0];
          const rawProviderId =
            activeMapping?.mapping?.provider || activeMapping?.provider?.provider;
          const validProvider =
            rawProviderId && allProviderOptions.some((provider) => provider.id === rawProviderId)
              ? (rawProviderId as ProviderType)
              : null;

          if (validProvider) {
            setSelectedProvider(validProvider);
            const hasCached = Boolean(
              queryClient.getQueryData<SeriesDetails>(['details-provider-series', seriesId])?.chapters
                ?.length,
            );
            if (!hasCached) setProviderLoading(true);
            try {
              const details = await api.getMappedProviderDetails(currentDataId, validProvider, {
                signal: controller.signal,
              });
              if (!cancelled && !controller.signal.aborted) {
                if (details?.chapters?.length) {
                  queryClient.setQueryData(['details-provider-series', seriesId], details);
                  setActiveProviderSeries(details);
                  setProviderResults(null);
                  setMappedLoadError(null);
                } else if (!hasCached) {
                  setMappedLoadError({
                    provider: validProvider,
                    message: `No chapters were returned by ${providerLabel(validProvider)}.`,
                  });
                }
              }
            } catch (err) {
              if (cancelled || controller.signal.aborted || isAbortError(err)) return;
              if (
                !queryClient.getQueryData<SeriesDetails>(['details-provider-series', seriesId])
                  ?.chapters?.length
              ) {
                setMappedLoadError({
                  provider: validProvider,
                  message: getProviderErrorInfo(err).message,
                });
              }
            } finally {
              if (!cancelled && !controller.signal.aborted) {
                setProviderLoading(false);
              }
            }
          }
        }
      } catch {
        // No mapping stored yet or aborted.
      } finally {
        if (!cancelled && !controller.signal.aborted) {
          setMappingResolvedForId(currentDataId);
        }
      }
    };

    void resolveMapping();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [data?.id, dataSource]);

  useEffect(() => {
    if (!data) return;
    if (!isProviderSource(dataSource)) return;

    const providerId = activeProviderSeries?.id || data.id;
    const activeProviderSource = activeProviderSeries?.source;
    const inferredProvider = detectProviderFromSeriesId(providerId);
    const provider =
      activeProviderSource && isProviderSource(activeProviderSource)
        ? activeProviderSource
        : inferredProvider ?? dataSource;
    const controller = new AbortController();
    let cancelled = false;

    api
      .getProviderMappingByProviderId(providerId, provider, { signal: controller.signal })
      .then((mapping) => {
        if (cancelled || controller.signal.aborted) return;
        if (mapping.anilist) {
          const title = mapping.anilist.title_english || mapping.anilist.title_romaji;
          setLinkedAniList({
            id: mapping.anilist.id.toString(),
            title,
            image: mapping.anilist.cover_large || mapping.anilist.cover_medium || undefined,
          });
        } else {
          setLinkedAniList(null);
        }
      })
      .catch(() => {
        if (cancelled || controller.signal.aborted) return;
        setLinkedAniList(null);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [data, activeProviderSeries]);

  useEffect(() => {
    if (!data) return;
    let match =
      dataSource === 'AniList'
        ? history.getItem({ seriesId: data.id, anilistId: data.id, title: data.title })
        : history.getItem({ seriesId: data.id, providerSeriesId: data.id, title: data.title });
    if (!match && data.title) {
      match = history.getItem({ title: data.title });
    }
    setHistoryMatch(match);

    const providerIdFallback =
      activeProviderSeries?.id ||
      match?.providerSeriesId ||
      (match && !/^\d+$/.test(match.seriesId) ? match.seriesId : undefined) ||
      (isProviderSource(dataSource) ? data.id : undefined);
    const readIds = new Set(
      history.getReadChapters({
        seriesId: data.id,
        anilistId: dataSource === 'AniList' ? data.id : undefined,
        providerSeriesId: providerIdFallback,
        title: data.title,
      }),
    );

    const remoteProgress = data?.mediaListEntry?.progress;
    if (
      activeProviderSeries?.chapters?.length &&
      typeof remoteProgress === 'number' &&
      remoteProgress > 0
    ) {
      const remoteIds = getReadIdsForProgress(activeProviderSeries.chapters, remoteProgress);
      remoteIds.forEach((id) => readIds.add(id));
    }

    setReadChapterIds(readIds);
  }, [data, activeProviderSeries, data?.mediaListEntry?.progress]);

  const { findJob, refreshQueue, cancelJob } = useDownloadQueue({ notify });

  const activeProviderMangaId = activeProviderSeries?.providerMangaId;
  const downloadedChaptersQuery = useQuery({
    queryKey: ['downloaded-chapters', activeProviderMangaId],
    queryFn: ({ signal }) => api.listDownloadedChapters(activeProviderMangaId!, { signal }),
    enabled: Boolean(activeProviderMangaId),
    staleTime: 30_000,
  });

  const downloadedChaptersByNumber = useMemo(() => {
    const byNumber: Record<string, DownloadedChapter> = {};
    for (const chapter of downloadedChaptersQuery.data ?? []) {
      byNumber[chapter.chapterNumber] = chapter;
    }
    return byNumber;
  }, [downloadedChaptersQuery.data]);

  const downloadedChapterIds = useMemo(() => {
    const downloadedIds = new Set<string>();
    if (activeProviderSeries?.chapters) {
      activeProviderSeries.chapters.forEach((chapter) => {
        if (downloadedChaptersByNumber[chapter.number]) {
          downloadedIds.add(chapter.id);
        }
      });
    }
    return downloadedIds;
  }, [activeProviderSeries?.chapters, downloadedChaptersByNumber]);

  const refreshDownloadedChapters = async (providerMangaId?: number) => {
    if (!providerMangaId) return;
    await queryClient.invalidateQueries({ queryKey: ['downloaded-chapters', providerMangaId] });
    await queryClient.invalidateQueries({ queryKey: ['offline-library'] });
    await queryClient.invalidateQueries({ queryKey: ['downloaded-series', providerMangaId] });
  };

  useEffect(() => {
    setActiveScoreIndex(null);
  }, [seriesId]);

  useEffect(() => {
    setSelectionMode(false);
    setSelectedChapterIds(new Set());
  }, [activeProviderSeries?.id]);

  const resolveScraperCapabilities = async (
    signal?: AbortSignal,
  ): Promise<ScraperCapabilities | null> => {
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
  };

  const searchOneProvider = async (providerId: ProviderType, terms: string[]) => {
    if (!data || !providerBaseUrl(providerId)) return;

    const searchToken = ++providerSearchTokenRef.current;
    providerSearchAbortRef.current?.abort();
    tryOtherNamesAbortRef.current.forEach((ctrl) => ctrl.abort());
    tryOtherNamesAbortRef.current.clear();
    const controller = new AbortController();
    providerSearchAbortRef.current = controller;
    setShowProviderMenu(false);
    setSelectedProvider(providerId);
    setProviderSearchScope('single');
    setProviderResults([]);
    setProviderTried({});
    setProviderCacheHit(false);
    setProviderRefreshing(false);
    setMappedLoadError(null);
    setProviderLoading(true);
    setProviderSearchStatuses({ [providerId]: 'pending' });
    setProviderSearchErrors({});

    const capabilities = await resolveScraperCapabilities(controller.signal);
    if (controller.signal.aborted || providerSearchTokenRef.current !== searchToken) {
      return;
    }
    const unavailableCap = capabilities?.providers?.find(
      (entry) => entry.provider === providerId && !entry.available,
    );
    if (unavailableCap) {
      setProviderSearchStatuses({ [providerId]: 'failed' });
      setProviderSearchErrors({ [providerId]: getUnavailableProviderError(unavailableCap) });
      setProviderLoading(false);
      return;
    }

    const { results, tried, usedCache, aborted, failed, errorInfo } = await searchProviderByNames(
      providerId,
      terms,
      controller.signal,
    );
    if (controller.signal.aborted || aborted || providerSearchTokenRef.current !== searchToken) {
      return;
    }
    setProviderResults(rankProviderResults(results, terms));
    setProviderCacheHit(usedCache);
    triedOn(providerId, tried);
    setProviderSearchStatuses({ [providerId]: failed ? 'failed' : 'success' });
    setProviderSearchErrors(errorInfo ? { [providerId]: errorInfo } : {});
    setProviderLoading(false);
  };

  /** Asks one provider for the series, trying the given names in turn until one finds it. */
  const searchProviderByNames = async (providerId: ProviderType, terms: string[], signal?: AbortSignal) => {
    let usedCache = false;
    const names = Array.from(new Set([...terms, ...buildProviderSearchTerms(data)]));
    const outcome = await searchByNames(
      async (term) => {
        if (signal?.aborted) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
        const cached = api.peekProviderSearchCache(term, providerId);
        if (cached) {
          usedCache = usedCache || cached.results.length > 0;
          return cached.results;
        }
        return api.searchProviderSeries(term, providerId, 1, { signal });
      },
      terms,
      names,
      signal,
    );
    const aborted = Boolean(signal?.aborted || outcome.aborted || isAbortError(outcome.error));
    const failed = !aborted && Boolean(outcome.error) && outcome.tried.length === 0;
    return {
      results: outcome.results,
      tried: outcome.tried,
      usedCache,
      aborted,
      failed,
      errorInfo: failed ? getProviderErrorInfo(outcome.error) : undefined,
    };
  };

  const triedOn = (providerId: ProviderType, terms: string[]) =>
    setProviderTried((previous) => ({
      ...previous,
      [providerId]: Array.from(new Set([...(previous[providerId] ?? []), ...terms])),
    }));

  /** Goes through a series' other names on one provider, keeping what the others found. */
  const tryOtherNames = async (providerId: ProviderType) => {
    if (!data) return;
    const token = providerSearchTokenRef.current;
    tryOtherNamesAbortRef.current.get(providerId)?.abort();
    const controller = new AbortController();
    tryOtherNamesAbortRef.current.set(providerId, controller);
    setProviderSearchStatuses((previous) => ({ ...previous, [providerId]: 'pending' }));
    try {
      const { results, tried, aborted, failed, errorInfo } = await searchProviderByNames(
        providerId,
        providerFallbackTerms(data),
        controller.signal,
      );
      if (controller.signal.aborted || aborted || providerSearchTokenRef.current !== token) {
        return;
      }
      setProviderResults((previous) => {
        const merged = new Map((previous ?? []).map((series) => [`${series.source}:${series.id}`, series]));
        results.forEach((series) => merged.set(`${series.source}:${series.id}`, series));
        return [...merged.values()];
      });
      triedOn(providerId, tried);
      setProviderSearchErrors((previous) => {
        if (errorInfo) return { ...previous, [providerId]: errorInfo };
        if (!previous[providerId]) return previous;
        const { [providerId]: _, ...rest } = previous;
        return rest;
      });
      setProviderSearchStatuses((previous) => ({ ...previous, [providerId]: failed ? 'failed' : 'success' }));
    } finally {
      if (tryOtherNamesAbortRef.current.get(providerId) === controller) {
        tryOtherNamesAbortRef.current.delete(providerId);
      }
    }
  };

  const searchAllProviders = async (queries: string[]) => {
    if (!data) return;
    const providers = allProviderOptions
      .map((provider) => provider.id)
      .filter((providerId) => providerBaseUrl(providerId));

    const searchToken = ++providerSearchTokenRef.current;
    if (providerSearchAbortRef.current) {
      providerSearchAbortRef.current.abort();
    }
    tryOtherNamesAbortRef.current.forEach((ctrl) => ctrl.abort());
    tryOtherNamesAbortRef.current.clear();
    const controller = new AbortController();
    providerSearchAbortRef.current = controller;
    setProviderLoading(true);
    setProviderRefreshing(false);
    setProviderCacheHit(false);
    setMappedLoadError(null);
    setProviderResults([]);
    setShowProviderMenu(false);
    setProviderSearchScope('all');
    setProviderTried({});

    const capabilities = await resolveScraperCapabilities(controller.signal);
    if (controller.signal.aborted || providerSearchTokenRef.current !== searchToken) {
      return;
    }
    const capabilityByProvider = new Map(
      (capabilities?.providers ?? []).map((entry) => [entry.provider, entry]),
    );
    const availableProviders = providers.filter((providerId) => {
      const cap = capabilityByProvider.get(providerId);
      return !cap || cap.available;
    });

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
    const statusByProvider: Record<ProviderType, ProviderSearchStatus> = {
      ...(initialStatuses as Record<ProviderType, ProviderSearchStatus>),
    };
    setProviderSearchStatuses(initialStatuses);
    setProviderSearchErrors(initialErrors);
    if (availableProviders.length === 0) {
      setProviderLoading(false);
      setProviderRefreshing(false);
      return;
    }

    const mergedResults = new Map<string, Series>();
    let hasCache = false;

    let pending = availableProviders.length;
    const markProviderComplete = () => {
      pending = Math.max(pending - 1, 0);
      setProviderLoading(false);
      setProviderRefreshing(pending > 0);
    };

    await Promise.allSettled(
      availableProviders.map(async (providerId) => {
        const { results, tried, usedCache, aborted, failed, errorInfo } = await searchProviderByNames(
          providerId,
          queries,
          controller.signal,
        );

        if (controller.signal.aborted || aborted || providerSearchTokenRef.current !== searchToken) {
          return;
        }
        if (usedCache) hasCache = true;

        triedOn(providerId, tried);
        const nextStatus: ProviderSearchStatus = failed ? 'failed' : 'success';
        statusByProvider[providerId] = nextStatus;
        setProviderSearchStatuses((prev) => ({
          ...prev,
          [providerId]: nextStatus,
        }));
        if (failed && errorInfo) {
          setProviderSearchErrors((prev) => ({
            ...prev,
            [providerId]: errorInfo,
          }));
        } else {
          setProviderSearchErrors((prev) => {
            if (!prev[providerId]) return prev;
            const { [providerId]: _, ...rest } = prev;
            return rest;
          });
        }
        results.forEach((series) => {
          mergedResults.set(`${providerId}:${series.id}`, series);
        });

        const mergedList = rankProviderResults(Array.from(mergedResults.values()), queries);
        setProviderResults(mergedList);
        setProviderCacheHit(hasCache);
        markProviderComplete();
      }),
    );

    if (controller.signal.aborted || providerSearchTokenRef.current !== searchToken) return;
    setProviderCacheHit(hasCache);
    setProviderLoading(false);
    setProviderRefreshing(false);
    if (mergedResults.size === 0) {
      const statuses = Object.values(statusByProvider);
      const allFailed = statuses.length > 0 && statuses.every((status) => status === 'failed');
      if (allFailed) {
        notify('All providers failed to respond. Try again.', 'warning');
      }
    }
  };

  useEffect(() => {
    if (!data || dataSource !== 'AniList') return;
    if (mappingResolvedForId !== data.id) return;
    if (activeProviderSeries?.chapters?.length) return;
    if (mappedLoadError) return;
    if (providerResults !== null || providerLoading) return;
    if (autoProviderSearchRef.current === data.id) return;

    const terms = buildProviderSearchTerms(data);
    const searchTerms = terms.length > 0 ? terms.slice(0, 1) : data.title ? [data.title] : [];
    if (searchTerms.length === 0) return;

    autoProviderSearchRef.current = data.id;
    searchAllProviders(searchTerms).catch(() => {});
  }, [
    data?.id,
    dataSource,
    mappingResolvedForId,
    activeProviderSeries?.chapters?.length,
    mappedLoadError,
    providerResults,
    providerLoading,
  ]);

  const cancelProviderSelection = () => {
    providerSelectTokenRef.current += 1;
    if (providerSelectAbortRef.current) {
      providerSelectAbortRef.current.abort();
      providerSelectAbortRef.current = null;
    }
    setLoadingSelection(null);
    setProviderLoading(false);
  };

  const retryMappedProvider = async () => {
    if (!data || !mappedLoadError) return;
    const targetProvider = mappedLoadError.provider;
    providerSelectAbortRef.current?.abort();
    const controller = new AbortController();
    providerSelectAbortRef.current = controller;
    const selectToken = ++providerSelectTokenRef.current;

    setMappedLoadError(null);
    setLoadingSelection({ id: data.id, provider: targetProvider });
    setProviderLoading(true);
    try {
      const details = await api.getMappedProviderDetails(data.id, targetProvider, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || providerSelectTokenRef.current !== selectToken) return;
      if (!details.chapters || details.chapters.length === 0) {
        setMappedLoadError({
          provider: targetProvider,
          message: `No chapters were returned by ${providerLabel(targetProvider)}.`,
        });
        return;
      }
      queryClient.setQueryData(['details-provider-series', seriesId], details);
      setActiveProviderSeries(details);
      setProviderResults(null);
      setMappedLoadError(null);
    } catch (err) {
      if (controller.signal.aborted || providerSelectTokenRef.current !== selectToken || isAbortError(err)) {
        return;
      }
      setMappedLoadError({
        provider: targetProvider,
        message: getProviderErrorInfo(err).message,
      });
    } finally {
      if (providerSelectTokenRef.current === selectToken) {
        if (providerSelectAbortRef.current === controller) {
          providerSelectAbortRef.current = null;
        }
        setLoadingSelection(null);
        setProviderLoading(false);
      }
    }
  };

  const handleSearchOnProvider = async (providerId: ProviderType) => {
    if (!data) return;
    setShowProviderMenu(false);
    setProviderSearchScope('single');
    setProviderSearchStatuses({});
    setMappedLoadError(null);
    if (!showProviderRemap) {
      if (activeProviderSeries?.chapters?.length) {
        notify('Provider already linked.', 'info');
        return;
      }
      providerSelectAbortRef.current?.abort();
      const controller = new AbortController();
      providerSelectAbortRef.current = controller;
      const selectToken = ++providerSelectTokenRef.current;
      try {
        setProviderLoading(true);
        setProviderResults(null);
        setSelectedProvider(providerId);
        const mapped = await api.getMappedProviderDetails(data.id, providerId, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || providerSelectTokenRef.current !== selectToken) return;
        if (mapped?.chapters?.length) {
          setActiveProviderSeries(mapped);
          setProviderResults(null);
          notify('Using existing provider mapping.', 'success');
          return;
        }
      } catch (err) {
        if (controller.signal.aborted || providerSelectTokenRef.current !== selectToken || isAbortError(err)) {
          return;
        }
        // No mapping found; continue with search.
      } finally {
        if (providerSelectTokenRef.current === selectToken) {
          if (providerSelectAbortRef.current === controller) {
            providerSelectAbortRef.current = null;
          }
          setProviderLoading(false);
        }
      }
    }
    const terms = providerFallbackTerms(data);
    await searchOneProvider(providerId, terms.length > 0 ? terms : [data.title]);
  };

  const handleSearchAllProviders = async () => {
    if (!data) return;
    setShowProviderMenu(false);
    const terms = providerFallbackTerms(data);
    await searchAllProviders(terms.length > 0 ? terms : [data.title]);
  };

  const handleSelectProviderSeries = async (id: string, providerId: ProviderType = selectedProvider) => {
    if (providerId !== selectedProvider) {
      setSelectedProvider(providerId);
    }

    // Stop any trailing searches immediately so they cannot overwrite results or keep polling alive.
    providerSearchTokenRef.current += 1;
    if (providerSearchAbortRef.current) {
      providerSearchAbortRef.current.abort();
      providerSearchAbortRef.current = null;
    }
    tryOtherNamesAbortRef.current.forEach((ctrl) => ctrl.abort());
    tryOtherNamesAbortRef.current.clear();
    setProviderRefreshing(false);

    providerSelectAbortRef.current?.abort();
    const controller = new AbortController();
    providerSelectAbortRef.current = controller;
    const selectToken = ++providerSelectTokenRef.current;

    setLoadingSelection({ id, provider: providerId });
    setProviderLoading(true);
    setMappedLoadError(null);
    const normalizedId = normalizeProviderInput(providerId, id);
    try {
      const details = await api.getSeriesDetails(normalizedId, providerId, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || providerSelectTokenRef.current !== selectToken) return;

      if (!details.chapters || details.chapters.length === 0) {
        notify(
          `No chapters were found on ${providerLabel(providerId)}. Try another provider or retry.`,
          'warning',
        );
        return;
      }

      queryClient.setQueryData(['details-provider-series', seriesId], details);
      setActiveProviderSeries(details);
      setProviderResults(null); // Clear list to show chapters
      setMappedLoadError(null);

      const isProviderSwap =
        data?.source === 'AniList' &&
        previousProviderSeries &&
        previousProviderSeries.id !== details.id;

      if (data?.source === 'AniList' && isProviderSwap) {
        const localProgress = getLocalProgress(previousProviderSeries?.id ?? details.id);
        const remoteProgress = data.mediaListEntry?.progress ?? null;
        setReconcileChoice('higher');
        setReconcileContext({
          swapType: 'provider',
          anilistId: data.id,
          anilistTitle: data.title,
          anilistImage: data.image,
          providerId: normalizedId,
          providerMangaId: details.providerMangaId,
          providerDetails: details,
          localProgress,
          remoteProgress,
        });
        return;
      }

      setShowProviderRemap(false);
      setPreviousProviderSeries(null);

      if (data?.source === 'AniList') {
        try {
          await api.mapProviderSeries(
            data.id,
            normalizedId,
            {
              title: details.title,
              image: details.image,
              status: details.status,
              rating: details.rating,
            },
            details.providerMangaId,
            providerId,
            { signal: controller.signal },
          );
          if (controller.signal.aborted || providerSelectTokenRef.current !== selectToken) return;
          history.attachAnilistId({
            providerSeriesId: normalizedId,
            title: data.title,
            anilistId: data.id,
          });

          const localMatch = history.getItem({ providerSeriesId: normalizedId, title: data.title });
          const localProgressRaw = localMatch?.chapterNumber;
          const localProgress = localProgressRaw
            ? parseFloat(localProgressRaw.replace(/[^0-9.]/g, ''))
            : NaN;
          const remoteProgress = data.mediaListEntry?.progress ?? 0;
          if (
            !Number.isNaN(localProgress) &&
            localProgress > 0 &&
            localProgress > remoteProgress
          ) {
            await anilistApi.updateProgress(parseInt(data.id, 10), Math.floor(localProgress));
          }
        } catch (e) {
          if (controller.signal.aborted || providerSelectTokenRef.current !== selectToken || isAbortError(e)) {
            return;
          }
          console.warn('Failed to persist provider mapping', e);
        }
      }
    } catch (e) {
      if (controller.signal.aborted || providerSelectTokenRef.current !== selectToken || isAbortError(e)) {
        return;
      }
      console.error(e);
      notify("Failed to load chapters.", 'error');
    } finally {
      if (providerSelectTokenRef.current === selectToken) {
        if (providerSelectAbortRef.current === controller) {
          providerSelectAbortRef.current = null;
        }
        setLoadingSelection(null);
        setProviderLoading(false);
      }
    }
  };

  const handleManualSearch = async () => {
    if (!manualQuery.trim()) {
      notify('Enter a title to search the provider.', 'warning');
      return;
    }
    if (providerSearchScope === 'all') {
      await searchAllProviders([manualQuery.trim()]);
      return;
    }
    await searchOneProvider(selectedProvider, [manualQuery.trim()]);
  };

  const handleManualUrlMap = async () => {
    const raw = manualProviderUrl.trim();
    if (!raw) {
      notify('Paste a provider series URL.', 'warning');
      return;
    }
    const inferredProvider = detectProviderFromSeriesId(raw);
    const providerId =
      providerSearchScope === 'all' ? inferredProvider : inferredProvider ?? selectedProvider;
    if (!providerId) {
      notify('Select a provider for this URL.', 'warning');
      return;
    }
    const normalized = normalizeProviderInput(providerId, raw);
    if (!normalized) {
      notify(`Paste a valid ${providerLabel(providerId)} series URL.`, 'warning');
      return;
    }
    await handleSelectProviderSeries(normalized, providerId);
  };

  const handleAniListSearch = async () => {
    if (!anilistQuery.trim()) {
      notify('Enter a title to search AniList.', 'warning');
      return;
    }

    setAnilistSearchLoading(true);
    setAnilistResults([]);
    try {
      const results = await anilistApi.search(anilistQuery.trim(), 1);
      setAnilistResults(results.slice(0, 10));
    } catch (e) {
      console.error(e);
      notify('Failed to search AniList.', 'error');
    } finally {
      setAnilistSearchLoading(false);
    }
  };

  const handleLinkAniList = async (anilistId: string, series?: Series) => {
    if (!data) return;

    const providerId = activeProviderSeries?.id || data.id;
    const activeProviderSource = activeProviderSeries?.source;
    const providerSource =
      activeProviderSource && isProviderSource(activeProviderSource)
        ? activeProviderSource
        : isProviderSource(dataSource)
          ? dataSource
          : selectedProvider;
    const normalizedProviderId = normalizeProviderInput(providerSource, providerId);

    if (!normalizedProviderId) {
      notify('Provider series is missing. Load a provider series first.', 'warning');
      return;
    }

    const isAniListSwap = linkedAniList && linkedAniList.id !== anilistId;
    if (isAniListSwap) {
      const localProgress = getLocalProgress(normalizedProviderId);
      const remoteProgress = await resolveRemoteProgress(anilistId);
      setReconcileChoice('higher');
      setReconcileContext({
        swapType: 'anilist',
        anilistId,
        anilistTitle: series?.title,
        anilistImage: series?.image,
        providerId: normalizedProviderId,
        providerMangaId: activeProviderSeries?.providerMangaId,
        providerDetails: activeProviderSeries,
        localProgress,
        remoteProgress,
      });
      return;
    }

    setLinkingAniList(true);
    try {
      await api.mapProviderSeries(
        anilistId,
        normalizedProviderId,
        {
          title: data.title,
          image: data.image,
          status: data.status,
          rating: data.rating,
        },
        activeProviderSeries?.providerMangaId,
        providerSource,
      );

      history.attachAnilistId({
        providerSeriesId: normalizedProviderId,
        title: data.title,
        anilistId,
      });

      if (series) {
        setLinkedAniList({
          id: series.id,
          title: series.title,
          image: series.image,
        });
      } else {
        const details = await anilistApi.getDetails(parseInt(anilistId, 10));
        setLinkedAniList({
          id: details.id,
          title: details.title,
          image: details.image,
        });
      }

      notify('Linked to AniList successfully.', 'success');
      const localProgressRaw = historyMatch?.chapterNumber;
      const localProgress = localProgressRaw
        ? parseFloat(localProgressRaw.replace(/[^0-9.]/g, ''))
        : NaN;
      const remoteProgress = data.mediaListEntry?.progress ?? 0;
      if (
        !Number.isNaN(localProgress) &&
        localProgress > 0 &&
        localProgress > remoteProgress
      ) {
        await anilistApi.updateProgress(parseInt(anilistId, 10), Math.floor(localProgress));
      }
      setShowAniListRemap(false);
    } catch (e) {
      console.error(e);
      notify('Failed to link AniList entry.', 'error');
    } finally {
      setLinkingAniList(false);
    }
  };

  const handleManualAniListLink = async () => {
    const anilistId = parseAniListId(anilistManualInput);
    if (!anilistId) {
      notify('Paste a valid AniList manga URL or ID.', 'warning');
      return;
    }
    await handleLinkAniList(anilistId);
  };

  const closeReconcile = () => {
    if (reconcileContext?.swapType === 'provider' && previousProviderSeries) {
      setActiveProviderSeries(previousProviderSeries);
    }
    setReconcileContext(null);
    setReconcileLoading(false);
  };

  const applyReconcile = async (choiceOverride?: ReconcileChoice) => {
    if (!reconcileContext || !data) return;
    const choice = choiceOverride ?? reconcileChoice;
    setReconcileLoading(true);

    try {
      const mappingDetails = reconcileContext.providerDetails
        ? {
            title: reconcileContext.providerDetails.title,
            image: reconcileContext.providerDetails.image,
            status: reconcileContext.providerDetails.status,
            rating: reconcileContext.providerDetails.rating,
          }
        : {
            title: data.title,
            image: data.image,
            status: data.status,
            rating: data.rating,
          };

      const reconcileSource = reconcileContext.providerDetails?.source;
      const reconcileProvider =
        reconcileSource && isProviderSource(reconcileSource)
          ? reconcileSource
          : selectedProvider;
      await api.mapProviderSeries(
        reconcileContext.anilistId,
        reconcileContext.providerId,
        mappingDetails,
        reconcileContext.providerMangaId,
        reconcileProvider,
      );

      history.attachAnilistId({
        providerSeriesId: reconcileContext.providerId,
        title: data.title,
        anilistId: reconcileContext.anilistId,
      });

      if (reconcileContext.swapType === 'anilist') {
        if (reconcileContext.anilistTitle || reconcileContext.anilistImage) {
          setLinkedAniList({
            id: reconcileContext.anilistId,
            title: reconcileContext.anilistTitle ?? data.title,
            image: reconcileContext.anilistImage,
          });
        } else {
          const details = await anilistApi.getDetails(parseInt(reconcileContext.anilistId, 10));
          setLinkedAniList({
            id: details.id,
            title: details.title,
            image: details.image,
          });
        }
        setShowAniListRemap(false);
      } else {
        setShowProviderRemap(false);
        setPreviousProviderSeries(null);
      }

      const localValue = reconcileContext.localProgress ?? 0;
      const remoteValue = reconcileContext.remoteProgress ?? 0;
      let resolvedChoice = choice;
      if (choice === 'higher') {
        resolvedChoice = localValue >= remoteValue ? 'provider' : 'anilist';
      }

      if (resolvedChoice === 'provider' && localValue > 0) {
        await anilistApi.updateProgress(parseInt(reconcileContext.anilistId, 10), Math.floor(localValue));
      }

      if (resolvedChoice === 'anilist' && remoteValue > 0 && reconcileContext.providerDetails) {
        const targetChapter =
          getChapterByProgress(reconcileContext.providerDetails.chapters, remoteValue) ||
          getLatestChapter(reconcileContext.providerDetails.chapters);
        const readIds = getReadIdsForProgress(reconcileContext.providerDetails.chapters, remoteValue);

        history.add({
          seriesId: reconcileContext.anilistId,
          anilistId: reconcileContext.anilistId,
          providerSeriesId: reconcileContext.providerId,
          seriesTitle: data.title,
          seriesImage: data.image,
          chapterId: targetChapter.id,
          chapterNumber: targetChapter.number,
          chapterTitle: targetChapter.title,
          source: reconcileContext.providerDetails.source || selectedProvider,
          readChapters: readIds,
        });

        setReadChapterIds(new Set(readIds));
      }

      notify('Mapping updated.', 'success');
    } catch (error) {
      console.error(error);
      notify('Failed to update mapping.', 'error');
    } finally {
      setReconcileLoading(false);
      setReconcileContext(null);
    }
  };

  const getLocalProgress = (providerId?: string) => {
    if (!providerId) return null;
    const match = history.getItem({ providerSeriesId: providerId, title: data?.title });
    if (!match) return null;
    const parsed = parseChapterNumber(match.chapterNumber);
    return parsed;
  };

  const resolveRemoteProgress = async (anilistId: string) => {
    if (data?.source === 'AniList' && data.id === anilistId) {
      return data.mediaListEntry?.progress ?? null;
    }
    try {
      const details = await anilistApi.getDetails(parseInt(anilistId, 10));
      return details.mediaListEntry?.progress ?? null;
    } catch (error) {
      console.warn('Failed to fetch AniList progress for remap:', error);
      return null;
    }
  };

  const startProviderRemap = () => {
    if (!data) return;
    cancelProviderSelection();
    setMappedLoadError(null);
    if (activeProviderSeries) {
      setPreviousProviderSeries(activeProviderSeries);
    }
    setShowProviderRemap(true);
    setProviderSearchScope('all');
    setManualQuery('');
    setManualProviderUrl('');
    setShowProviderMenu(false);
    const terms = providerFallbackTerms(data);
    void searchAllProviders(terms.length > 0 ? terms : [data.title]);
  };

  const cancelProviderRemap = () => {
    if (previousProviderSeries) {
      setActiveProviderSeries(previousProviderSeries);
    }
    setPreviousProviderSeries(null);
    setShowProviderRemap(false);
    setProviderResults(null);
    setManualQuery('');
    setManualProviderUrl('');
  };

  const navigateToReader = (chapter: Chapter, downloadIdOverride?: number) => {
    if (!activeProviderSeries) return;

    // We preserve the main view seriesId for back navigation.
    // We pass the AniList ID if the main view was from AniList.
    const isAniListSource = data?.source === 'AniList';
    const linkedAnilistId = !isAniListSource ? linkedAniList?.id : undefined;
    
    // Attempt to parse chapter number
    const chapterNum = parseFloat(chapter.number.replace(/[^0-9.]/g, ''));
    const resolvedDownloadId =
      downloadIdOverride ?? downloadedChaptersByNumber[chapter.number]?.id;

    onNavigate('reader', {
      chapterId: chapter.id,
      seriesId: seriesId, // Back navigation ID
      anilistId: isAniListSource ? data?.id : linkedAnilistId,
      providerSeriesId: activeProviderSeries.id,
      providerMangaId: activeProviderSeries.providerMangaId,
      downloadId: resolvedDownloadId,
      chapterNumber: !isNaN(chapterNum) ? chapterNum : undefined,
      chapters: activeProviderSeries.chapters, // Pass the full chapter list for navigation
      seriesTitle: data?.title,
      seriesImage: data?.image,
      source: activeProviderSeries.source || selectedProvider,
      seriesStatus: activeProviderSeries.status,
    });
  };

  const resumeChapter = useMemo(() => {
    if (!activeProviderSeries) return null;

    const progress = data?.mediaListEntry?.progress;
    const remoteProgress = typeof progress === 'number' && progress > 0 ? progress : 0;
    const localProgress = historyMatch?.chapterNumber
      ? parseChapterNumber(historyMatch.chapterNumber)
      : null;

    // Cross-device sync: if AniList progress is strictly ahead of device-local history,
    // resume from AniList instead of stale local storage.
    if (historyMatch && (remoteProgress === 0 || (localProgress !== null && localProgress >= remoteProgress))) {
      const byId = activeProviderSeries.chapters.find(ch => ch.id === historyMatch.chapterId);
      if (byId) return byId;
      const byNumber = activeProviderSeries.chapters.find(
        ch => ch.number === historyMatch.chapterNumber || ch.title === historyMatch.chapterTitle,
      );
      if (byNumber) return byNumber;
    }

    if (remoteProgress > 0) {
      const target = remoteProgress + 1;
      const byNext = activeProviderSeries.chapters.find(
        ch => parseFloat(ch.number) === target,
      );
      if (byNext) return byNext;
      const byCurrent = activeProviderSeries.chapters.find(
        ch => parseFloat(ch.number) === remoteProgress,
      );
      return byCurrent || null;
    }

    return null;
  }, [activeProviderSeries, historyMatch, data?.mediaListEntry?.progress]);

  const resumeProviderId = useMemo(() => {
    if (!historyMatch) return null;
    if (historyMatch.providerSeriesId) return historyMatch.providerSeriesId;
    if (/^\d+$/.test(historyMatch.seriesId)) return null;
    return historyMatch.seriesId;
  }, [historyMatch]);

  const handleToggleChapterRead = (chapter: Chapter) => {
    if (!data || !activeProviderSeries) return;
    const updated = history.toggleRead({
      seriesId: dataSource === 'AniList' ? data.id : activeProviderSeries.id,
      anilistId: dataSource === 'AniList' ? data.id : linkedAniList?.id,
      providerSeriesId: activeProviderSeries.id,
      seriesTitle: data.title,
      seriesImage: data.image,
      chapterId: chapter.id,
      chapterNumber: chapter.number,
      chapterTitle: chapter.title,
      source: activeProviderSeries.source || selectedProvider,
    });
    setReadChapterIds(new Set(updated));
  };

  const handleMarkReadUpTo = async (chapter: Chapter, messageOverride?: string) => {
    if (!data || !activeProviderSeries) return;
    const chapters = activeProviderSeries.chapters;
    if (chapters.length === 0) return;

    const targetProgress = parseChapterNumber(chapter.number);
    let ids: string[] = [];

    if (targetProgress !== null) {
      ids = getReadIdsForProgress(chapters, targetProgress);
    } else {
      const index = chapters.findIndex((item) => item.id === chapter.id);
      if (index >= 0) {
        const order = getChapterOrder(chapters);
        ids = order === 'desc'
          ? chapters.slice(index).map((item) => item.id)
          : chapters.slice(0, index + 1).map((item) => item.id);
      }
    }

    if (ids.length === 0) {
      ids = [chapter.id];
    }

    setReadChapterIds(new Set(ids));

    const seriesId = dataSource === 'AniList' ? data.id : activeProviderSeries.id;
    const anilistId = dataSource === 'AniList' ? data.id : linkedAniList?.id;

    history.add({
      seriesId,
      anilistId,
      providerSeriesId: activeProviderSeries.id,
      seriesTitle: data.title,
      seriesImage: data.image,
      chapterId: chapter.id,
      chapterNumber: chapter.number,
      chapterTitle: chapter.title,
      source: activeProviderSeries.source || selectedProvider,
      readChapters: ids,
    });

    if (anilistId && targetProgress !== null) {
      await anilistApi.updateProgress(parseInt(anilistId, 10), Math.floor(targetProgress));
      void queryClient.invalidateQueries({ queryKey: ['library'] });
      void queryClient.invalidateQueries({ queryKey: ['reading-list'] });
      void queryClient.invalidateQueries({ queryKey: ['user-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['anilist-activity'] });
      void queryClient.invalidateQueries({ queryKey: ['anilist-media', seriesId] });
    }

    notify(messageOverride ?? `Marked up to chapter ${chapter.number} as read.`, 'success');
  };

  const handleMarkReadRange = async () => {
    if (!data || !activeProviderSeries) return;
    if (!rangeStart || !rangeEnd) {
      notify('Enter a start and end chapter.', 'error');
      return;
    }

    const startValue = parseChapterNumber(rangeStart);
    const endValue = parseChapterNumber(rangeEnd);
    if (startValue === null || endValue === null) {
      notify('Enter valid chapter numbers.', 'error');
      return;
    }

    const from = Math.min(startValue, endValue);
    const to = Math.max(startValue, endValue);
    const chapters = activeProviderSeries.chapters;
    const ids = chapters
      .filter((chapter) => {
        const num = parseChapterNumber(chapter.number);
        return num !== null && num >= from && num <= to;
      })
      .map((chapter) => chapter.id);

    if (ids.length === 0) {
      notify('No chapters found in that range.', 'error');
      return;
    }

    setRangeMarking(true);
    try {
      const merged = new Set<string>(readChapterIds);
      ids.forEach((id) => merged.add(id));
      setReadChapterIds(new Set(merged));

      const targetChapter =
        getChapterByProgress(chapters, to) || chapters.find((chapter) => ids.includes(chapter.id));
      const seriesId = dataSource === 'AniList' ? data.id : activeProviderSeries.id;
      const anilistId = dataSource === 'AniList' ? data.id : linkedAniList?.id;

      history.add({
        seriesId,
        anilistId,
        providerSeriesId: activeProviderSeries.id,
        seriesTitle: data.title,
        seriesImage: data.image,
        chapterId: targetChapter?.id || ids[ids.length - 1],
        chapterNumber: targetChapter?.number || rangeEnd,
        chapterTitle: targetChapter?.title ?? '',
        source: activeProviderSeries.source || selectedProvider,
        readChapters: Array.from(merged),
      });

      if (anilistId) {
        const existingProgress = data.mediaListEntry?.progress ?? 0;
        const updatedProgress = Math.max(existingProgress, Math.floor(to));
        await anilistApi.updateProgress(parseInt(anilistId, 10), updatedProgress);
        void queryClient.invalidateQueries({ queryKey: ['library'] });
        void queryClient.invalidateQueries({ queryKey: ['reading-list'] });
        void queryClient.invalidateQueries({ queryKey: ['user-stats'] });
        void queryClient.invalidateQueries({ queryKey: ['anilist-activity'] });
        void queryClient.invalidateQueries({ queryKey: ['anilist-media', seriesId] });
      }

      notify(`Marked chapters ${from} - ${to} as read.`, 'success');
    } finally {
      setRangeMarking(false);
    }
  };

  const handleCatchUpToLatest = async () => {
    if (!activeProviderSeries) return;
    const latest = getLatestChapter(activeProviderSeries.chapters);
    if (!latest) return;
    await handleMarkReadUpTo(latest, 'Caught up to latest chapter.');
  };

  const handleClearReadHistory = () => {
    if (!data || !activeProviderSeries) return;
    const confirmed = window.confirm('Clear read history for this series?');
    if (!confirmed) return;
    history.clearSeries({
      seriesId: dataSource === 'AniList' ? data.id : activeProviderSeries.id,
      anilistId: dataSource === 'AniList' ? data.id : linkedAniList?.id,
      providerSeriesId: activeProviderSeries.id,
      title: data.title,
    });
    setReadChapterIds(new Set());
    setHistoryMatch(null);
    notify('Read history cleared.', 'success');
  };

  const handleDownloadChapter = async (chapter: Chapter, options?: { force?: boolean }) => {
    if (!activeProviderSeries) return;
    setQueuedChapterIds((prev) => new Set(prev).add(chapter.id));
    const downloadProvider = isProviderSource(activeProviderSeries.source)
      ? activeProviderSeries.source
      : selectedProvider;
    try {
      const job = await api.queueDownload({
        provider: downloadProvider,
        providerSeriesId: activeProviderSeries.id,
        chapterId: chapter.id,
        chapterUrl: chapter.url,
        chapterNumber: chapter.number,
        chapterTitle: chapter.title,
        seriesTitle: activeProviderSeries.title,
        seriesImage: activeProviderSeries.image,
        seriesStatus: activeProviderSeries.status,
        seriesRating: activeProviderSeries.rating,
        seriesChapters: activeProviderSeries.chapters?.length
          ? String(activeProviderSeries.chapters.length)
          : undefined,
        force: options?.force,
      });
      await refreshQueue();
      if (job.status === 'completed') {
        await refreshDownloadedChapters(activeProviderSeries.providerMangaId ?? job.providerMangaId);
      }
      notify(
        job.status === 'completed'
          ? `Chapter ${chapter.number} is already downloaded.`
          : `Chapter ${chapter.number} added to downloads.`,
        'success',
      );
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'Failed to queue download',
        'error',
      );
    } finally {
      setQueuedChapterIds((prev) => {
        const next = new Set(prev);
        next.delete(chapter.id);
        return next;
      });
    }
  };

  const handleSavePdf = async (downloadId: number, chapter?: DownloadedChapter) => {
    const desktopDownloads = desktopApi as typeof desktopApi & {
      revealDownloadFile?: (pathOrId: string | number) => Promise<void>;
    };
    if (desktopApi.isAvailable && typeof desktopDownloads.revealDownloadFile === 'function') {
      const target = chapter?.relativePath || chapter?.filePath || String(downloadId);
      try {
        await desktopDownloads.revealDownloadFile(target);
        return;
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Failed to open downloaded file', 'error');
        return;
      }
    }
    try {
      const { ticket } = await api.createDownloadTicket(downloadId);
      await openExternal(api.buildDownloadFileUrl(downloadId, ticket, { download: true }));
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Failed to export PDF', 'error');
    }
  };

  const handleDeleteDownloadedChapter = async (downloadId: number) => {
    setDeletingDownloadId(downloadId);
    try {
      await api.deleteDownloadedChapter(downloadId);
      await queryClient.invalidateQueries({ queryKey: ['downloaded-chapters'] });
      await queryClient.invalidateQueries({ queryKey: ['offline-library'] });
      await queryClient.invalidateQueries({ queryKey: ['downloaded-series'] });
      notify('Deleted downloaded chapter.', 'success');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Failed to delete downloaded chapter', 'error');
    } finally {
      setDeletingDownloadId((prev) => (prev === downloadId ? null : prev));
    }
  };

  const handleCancelDownloadJob = async (jobId: string) => {
    setCancelingJobId(jobId);
    try {
      await cancelJob(jobId);
      notify('Download canceled.', 'info');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Failed to cancel download', 'error');
    } finally {
      setCancelingJobId((prev) => (prev === jobId ? null : prev));
    }
  };

  const toggleChapterSelection = (chapterId: string) => {
    setSelectedChapterIds((prev) => {
      const next = new Set(prev);
      if (next.has(chapterId)) {
        next.delete(chapterId);
      } else {
        next.add(chapterId);
      }
      return next;
    });
  };

  const handleBatchDownload = async () => {
    if (!activeProviderSeries || batchDownloading) return;
    const selectedChapters = activeProviderSeries.chapters.filter((chapter) =>
      selectedChapterIds.has(chapter.id),
    );
    if (selectedChapters.length === 0) {
      notify('Select chapters to download.', 'error');
      return;
    }

    setBatchDownloading(true);
    let queued = 0;
    let skipped = 0;
    let failed = 0;

    for (const chapter of selectedChapters) {
      if (downloadedChapterIds.has(chapter.id) || queuedChapterIds.has(chapter.id)) {
        skipped += 1;
        continue;
      }

      const downloadProvider = isProviderSource(activeProviderSeries.source)
        ? activeProviderSeries.source
        : selectedProvider;
      setQueuedChapterIds((prev) => new Set(prev).add(chapter.id));
      try {
        await api.queueDownload({
          provider: downloadProvider,
          providerSeriesId: activeProviderSeries.id,
          chapterId: chapter.id,
          chapterUrl: chapter.url,
          chapterNumber: chapter.number,
          chapterTitle: chapter.title,
          seriesTitle: activeProviderSeries.title,
          seriesImage: activeProviderSeries.image,
          seriesStatus: activeProviderSeries.status,
          seriesRating: activeProviderSeries.rating,
          seriesChapters: activeProviderSeries.chapters?.length
            ? String(activeProviderSeries.chapters.length)
            : undefined,
        });
        queued += 1;
      } catch (error) {
        failed += 1;
      } finally {
        setQueuedChapterIds((prev) => {
          const next = new Set(prev);
          next.delete(chapter.id);
          return next;
        });
      }
    }

    await refreshQueue();
    await refreshDownloadedChapters(activeProviderSeries.providerMangaId);
    setBatchDownloading(false);
    setSelectedChapterIds(new Set());
    setSelectionMode(false);

    if (queued > 0) {
      notify(`Queued ${queued} chapters for download.`, 'success');
    }
    if (skipped > 0) {
      notify(`${skipped} chapters already queued or downloaded.`, 'info');
    }
    if (failed > 0) {
      notify(`Failed to queue ${failed} chapters.`, 'error');
    }
  };

  const handleStatusUpdate = async (status: string) => {
    if (!data) return;

    setUpdatingStatus(true);
    setShowStatusMenu(false);
    try {
       const success = await anilistApi.updateStatus(parseInt(data.id), status);
       if (success) {
         setUserStatus(status);
         void queryClient.invalidateQueries({ queryKey: ['library'] });
         void queryClient.invalidateQueries({ queryKey: ['reading-list'] });
         void queryClient.invalidateQueries({ queryKey: ['user-stats'] });
         void queryClient.invalidateQueries({ queryKey: ['anilist-activity'] });
         void queryClient.invalidateQueries({ queryKey: ['anilist-media', seriesId] });
         notify(`Added to ${STATUS_LABELS[status]} list`, 'success');
       } else {
         notify("Failed to update status. Please try again.", 'error');
       }
    } catch (e) {
       console.error(e);
       notify("Your library could not be updated. Try again.", 'error');
    } finally {
       setUpdatingStatus(false);
    }
  };

  // Filter chapters based on search query
  const filteredChapters = useMemo(() => {
    if (!activeProviderSeries) return [];
    if (!chapterSearchQuery) return activeProviderSeries.chapters;
    
    const lowerQuery = chapterSearchQuery.toLowerCase();
    
    // 1. Filter
    const filtered = activeProviderSeries.chapters.filter(ch => 
      ch.number.toLowerCase().includes(lowerQuery) || 
      ch.title.toLowerCase().includes(lowerQuery)
    );

    // 2. Sort by relevance if searching
    const queryNum = parseFloat(chapterSearchQuery);
    
    return filtered.sort((a, b) => {
        // Exact string match on number gets highest priority
        if (a.number === chapterSearchQuery) return -1;
        if (b.number === chapterSearchQuery) return 1;

        // If query is a number, sort by proximity to that number (asc order of distance)
        const aNum = parseFloat(a.number);
        const bNum = parseFloat(b.number);

        if (!isNaN(queryNum) && !isNaN(aNum) && !isNaN(bNum)) {
             const distA = Math.abs(aNum - queryNum);
             const distB = Math.abs(bNum - queryNum);
             if (distA !== distB) return distA - distB;
        }

        return 0; // Maintain original order (Descending date/number)
    });
  }, [activeProviderSeries, chapterSearchQuery]);

  // Reset pagination when search query changes
  useEffect(() => {
     if (chapterSearchQuery) {
         setVisibleChapters(10000); 
     } else {
         setVisibleChapters(100);
     }
  }, [chapterSearchQuery]);

  const handleLoadMore = () => {
    setVisibleChapters(prev => prev + 100);
  };

  const activeProviderIds = useMemo(() => {
    if (providerSearchScope === 'all') {
      return allProviderOptions
        .map((provider) => provider.id)
        .filter((providerId) => providerBaseUrl(providerId));
    }
    if (providerBaseUrl(selectedProvider)) {
      return [selectedProvider];
    }
    return [];
  }, [providerSearchScope, selectedProvider]);
  const providerNames = useMemo(() => buildProviderSearchTerms(data), [data]);
  const fallbackTerms = useMemo(() => providerFallbackTerms(data), [data]);

  if (loading) {
    const cover = knownCover(seriesId);
    // Nested exactly like the loaded page below, so the cover stays one element throughout.
    // Replacing it would cancel its flight from the previous page (lib/cover-travel.ts).
    return (
      <div className="min-h-app relative pb-20" aria-busy="true">
        {null}

        <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 pt-5 sm:pt-8">
          <div className="flex flex-col md:flex-row gap-10 items-start">
            <div className={`mx-auto aspect-[2/3] w-48 flex-shrink-0 sm:w-64 md:mx-0 ${cover ? '' : 'skeleton'}`}>
              {cover && <img src={cover.image} alt="" decoding="async" data-cover={seriesId} className="book h-full w-full object-cover" />}
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-6 pt-1">
              <div className="text-center md:text-left">
                {cover && <h1 className="title text-4xl sm:text-6xl">{cover.title}</h1>}
                <p className="arrive-late mt-4 text-[0.9375rem] text-gray-400">Loading...</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-app flex flex-col items-center justify-center gap-4 px-6 text-center">
        <h2 className="text-xl font-bold text-white">Series details unavailable</h2>
        <p className="text-sm text-gray-400">
          Could not load details for this series. Please check your connection and try again.
        </p>
        <button
          onClick={onBack}
          className="btn btn-quiet"
        >
          Go Back
        </button>
      </div>
    );
  }

  const isAniListSource = dataSource === 'AniList';
  const providerDisplay =
    providerSearchScope === 'all' ? 'All Providers' : providerLabel(selectedProvider);
  const providerShort =
    providerSearchScope === 'all' ? 'Providers' : providerShortLabel(selectedProvider);
  const providerBase = providerBaseUrl(selectedProvider).replace(/\/+$/, '');
  const providerPathHint =
    selectedProvider === Providers.Toonily
      ? 'serie'
      : selectedProvider === Providers.MangaGG
        ? 'comic'
        : selectedProvider === Providers.MangaFire
          ? 'title'
        : 'series';
  const providerUrlHint =
    providerSearchScope === 'all'
      ? 'Paste provider URL...'
      : providerBase
        ? `${providerBase}/${providerPathHint}/...`
        : 'Provider URL';
  const providerBadge = isProviderSource(dataSource)
    ? providerShortLabel(dataSource)
    : providerShort;
  const countryLabel = formatCountryLabel(data.countryOfOrigin);
  const formatLabel = data.format ? formatEnumLabel(data.format) : 'Unknown';
  const formatDisplay = countryLabel ? `${formatLabel} (${countryLabel})` : formatLabel;
  const sourceLabel = data.sourceMaterial ? formatEnumLabel(data.sourceMaterial) : 'Unknown';
  const statusLabel = formatEnumLabel(data.status);
  const startDateLabel = formatFuzzyDate(data.startDate ?? null);
  const averageScoreLabel = data.averageScore !== null && data.averageScore !== undefined ? `${data.averageScore}%` : '—';
  const meanScoreLabel = data.meanScore !== null && data.meanScore !== undefined ? `${data.meanScore}%` : '—';
  const popularityLabel = formatNumber(data.popularity);
  const favouritesLabel = formatNumber(data.favourites);
  const rankings = (data.rankings ?? []).filter((rank) => rank.allTime).slice(0, 2);
  const displayTags = (data.tags ?? [])
    .filter((tag) => !tag.isMediaSpoiler)
    .sort((a, b) => b.rank - a.rank);
  const topCharacters = (data.characters ?? []).slice(0, 6);
  const topStaff = (data.staffMembers ?? []).slice(0, 6);
  const scoreDistribution = (data.scoreDistribution ?? []).slice().sort((a, b) => a.score - b.score);
  const statusDistribution = data.statusDistribution ?? [];
  const statusTotal = statusDistribution.reduce((sum, item) => sum + item.amount, 0);
  const scoreMax = scoreDistribution.reduce((max, item) => Math.max(max, item.amount), 0);
  const showChapters = activeProviderSeries && activeProviderSeries.chapters.length > 0;
  const hasRecommendations = data.recommendations && data.recommendations.length > 0;
  const showProviderSelection = providerResults !== null && (!showChapters || showProviderRemap);
  const providerList = providerResults ?? [];

  const STATUS_LABELS: Record<string, string> = {
      'CURRENT': 'Reading',
      'PLANNING': 'Planning',
      'COMPLETED': 'Completed',
      'DROPPED': 'Dropped',
      'PAUSED': 'Paused',
      'REPEATING': 'Rereading'
  };

  return (
    <div className="min-h-app relative pb-20">
      {data.bannerImage && (
        <div aria-hidden className="arrive mask-gradient-b absolute left-0 top-0 h-[340px] w-full overflow-hidden">
          <img src={data.bannerImage} decoding="async" className="h-full w-full object-cover opacity-25" alt="" />
        </div>
      )}

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 pt-5 sm:pt-8">
        <div className="flex flex-col md:flex-row gap-10 items-start">
          <div className="mx-auto aspect-[2/3] w-48 flex-shrink-0 sm:w-64 md:mx-0">
            <img src={data.image} alt={`Cover of ${data.title}`} decoding="async" data-cover={seriesId} className="book h-full w-full object-cover" />
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-6 pt-1">
            <div className="text-center md:text-left">
              <h1 className="title text-4xl sm:text-6xl">{data.title}</h1>
              <p key="facts" className="arrive mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[0.9375rem] text-gray-300 md:justify-start">
                <span className="flex items-center gap-1.5 font-semibold text-white">
                  <StarIcon className="h-4 w-4" fill />
                  {data.rating}
                </span>
                {!(isProviderSource(dataSource) && data.status?.toLowerCase() === 'unknown') && <span>{statusLabel}</span>}
                <span>{data.author}</span>
                <span className="text-gray-500">{isAniListSource ? 'AniList' : providerBadge}</span>
              </p>
              <p className="arrive mt-2 text-[0.9375rem] text-gray-400">{data.genres.join(', ')}</p>
            </div>

            {/* Ordered last, so the reading buttons stay in view. */}
            <div className="arrive order-last max-w-3xl">
              <p className={`whitespace-pre-line text-[0.9375rem] leading-7 text-gray-300 ${descriptionOpen ? '' : 'line-clamp-4'}`}>
                {data.description}
              </p>
              {data.description.length > 260 && (
                <button
                  type="button"
                  onClick={() => setDescriptionOpen((open) => !open)}
                  className="mt-2 text-sm font-semibold text-white underline underline-offset-4"
                >
                  {descriptionOpen ? 'Show less' : 'Read more'}
                </button>
              )}
            </div>

            {/* Primary Actions Area */}
            <div className="arrive flex flex-col gap-4 items-center md:items-start">
              {showChapters && resumeChapter && (
                <div>
                  <button type="button" onClick={() => navigateToReader(resumeChapter)} className="btn btn-primary h-12 px-6 text-base">
                    {historyMatch ? 'Resume' : 'Continue'} chapter {resumeChapter.number}
                  </button>
                  {(historyMatch?.timestamp || data?.mediaListEntry?.progress) && (
                    <p className="mt-2 text-sm text-gray-500">
                      {historyMatch?.timestamp ? `Last read ${formatTimeAgo(historyMatch.timestamp)}` : (user ? 'From your AniList progress' : 'From your library')}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap justify-center md:justify-start gap-3 w-full">
                  {showChapters ? (
                    <>
                      <button 
                        onClick={() => navigateToReader(activeProviderSeries!.chapters[activeProviderSeries!.chapters.length - 1])}
                        className="btn btn-quiet min-w-[140px]"
                      >
                        Read First
                      </button>
                      <button 
                        onClick={() => navigateToReader(activeProviderSeries!.chapters[0])}
                        className="btn btn-quiet min-w-[140px]"
                      >
                        Read Latest
                      </button>
                    </>
                  ) : (
                    <div className="flex flex-wrap gap-3 w-full md:w-auto">
                      <button 
                        onClick={handleSearchAllProviders}
                        className="btn btn-primary flex-1 md:flex-none min-w-[200px] h-12"
                      >
                        {providerLoading && providerSearchScope === 'all' ? (
                          <span className="animate-spin w-5 h-5 border-2 border-black/40 border-t-black rounded-full" />
                        ) : (
                          <SearchIcon className="w-5 h-5" />
                        )}
                        <span>Find on Providers</span>
                      </button>
                      <div className="relative flex-1 md:flex-none min-w-[200px]">
                        <button 
                          onClick={() => setShowProviderMenu(!showProviderMenu)}
                          className="btn btn-quiet w-full h-12"
                        >
                          <span>Choose Provider</span>
                          <ChevronDown className={`w-4 h-4 transition-transform ${showProviderMenu ? 'rotate-180' : ''}`} />
                        </button>

                        {showProviderMenu && (
                          <div className="absolute top-full left-0 mt-2 w-full md:w-64 glass-popover z-30 overflow-hidden animate-fade-in ">
                            <button
                              onClick={handleSearchAllProviders}
                              className="w-full text-left px-4 py-3.5 text-sm font-bold transition-colors flex items-center justify-between border-b border-white/10 hover:bg-white/10 text-white"
                            >
                              Search all providers
                              <ChevronLeft className="w-4 h-4 rotate-180 text-gray-500" />
                            </button>
                            <div className="px-4 py-2 text-[10px] font-bold text-gray-500  bg-surfaceHighlight/50">
                              Select Source
                            </div>
                            {PROVIDERS.map(p => (
                              <button
                                key={p.id}
                                onClick={() => p.enabled && handleSearchOnProvider(p.id)}
                                className={`w-full text-left px-4 py-3.5 text-sm font-bold transition-colors flex items-center justify-between border-b border-white/5 last:border-0 ${
                                  !p.enabled ? 'opacity-50 cursor-not-allowed bg-black/20' : 'hover:bg-white/10 text-white'
                                }`}
                              >
                                {p.name}
                                {p.enabled && <ChevronLeft className="w-4 h-4 rotate-180 text-gray-500" />}
                              </button>
                            ))}
                            {EXPERIMENTAL_PROVIDERS.length > 0 && (
                              <>
                                <div className="px-4 py-2 text-[10px] font-bold text-amber-400/80  bg-surfaceHighlight/50">
                                  Experimental
                                </div>
                                {EXPERIMENTAL_PROVIDERS.map((p) => (
                                  <button
                                    key={p.id}
                                    onClick={() => p.enabled && handleSearchOnProvider(p.id)}
                                    className={`w-full text-left px-4 py-3.5 text-sm font-bold transition-colors flex items-center justify-between border-b border-white/5 last:border-0 ${
                                      !p.enabled
                                        ? 'opacity-50 cursor-not-allowed bg-black/20'
                                        : 'hover:bg-white/10 text-white'
                                    }`}
                                  >
                                    {p.name}
                                    {p.enabled && <ChevronLeft className="w-4 h-4 rotate-180 text-gray-500" />}
                                  </button>
                                ))}
                              </>
                            )}
                          </div>
                        )}
                        
                        {showProviderMenu && <div className="fixed inset-0 z-20" onClick={() => setShowProviderMenu(false)} />}
                      </div>
                    </div>
                  )}

                  {/* Library Status Button - Prominently Placed */}
                  {isAniListSource && (
                      <div className="relative w-full md:w-auto flex-1 md:flex-none">
                         <button
                            onClick={() => setShowStatusMenu(!showStatusMenu)}
                            disabled={updatingStatus}
                            className={`btn w-full md:min-w-[190px] h-12 ${userStatus ? 'btn-primary' : 'btn-quiet'}`}
                         >
                            {updatingStatus ? (
                                <span className="animate-spin w-5 h-5 border-2 border-current border-t-transparent rounded-full" />
                            ) : (
                                <>
                                    <LibraryIcon className="w-5 h-5" />
                                    <span>{userStatus ? STATUS_LABELS[userStatus] : 'Add to Library'}</span>
                                    <ChevronDown className={`w-4 h-4 transition-transform ${showStatusMenu ? 'rotate-180' : ''}`} />
                                </>
                            )}
                         </button>
                         
                         {showStatusMenu && (
                            <div className="absolute top-full left-0 mt-2 w-full md:w-56 glass-popover z-50 overflow-hidden animate-fade-in ">
                                {Object.entries(STATUS_LABELS).map(([statusKey, label]) => (
                                    <button
                                       key={statusKey}
                                       onClick={() => handleStatusUpdate(statusKey)}
                                       className={`w-full text-left px-5 py-3.5 text-sm font-bold hover:bg-white/10 transition-colors flex items-center justify-between border-b border-white/5 last:border-0 ${
                                          userStatus === statusKey ? 'text-primary bg-primary/10' : 'text-gray-300'
                                       }`}
                                    >
                                        {label}
                                        {userStatus === statusKey && <div className="w-2 h-2 rounded-full bg-primary" />}
                                    </button>
                                ))}
                            </div>
                         )}
                         {showStatusMenu && <div className="fixed inset-0 z-40" onClick={() => setShowStatusMenu(false)} />}
                      </div>
                  )}
              </div>
            </div>

            {!isAniListSource && (
              <div className="card p-6 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-bold text-white">Link to AniList</h3>
                    <p className="text-sm text-gray-400">
                      Attach this provider series to AniList so we can sync progress and stats.
                    </p>
                  </div>
                  {linkedAniList && (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => onNavigate('details', linkedAniList.id)}
                        className="btn btn-quiet"
                      >
                        Open AniList
                      </button>
                      <button
                        onClick={() => setShowAniListRemap((prev) => !prev)}
                        className="btn btn-quiet"
                      >
                        {showAniListRemap ? 'Cancel' : 'Change Link'}
                      </button>
                    </div>
                  )}
                </div>

                {linkedAniList && (
                  <div className="flex items-center gap-4 rounded-xl bg-black/30 border border-white/10 p-4">
                    {linkedAniList.image && (
                      <img
                        src={linkedAniList.image}
                        alt={linkedAniList.title}
                        loading="lazy"
                        decoding="async"
                        className="w-16 h-24 object-cover rounded-lg"
                      />
                    )}
                    <div>
                      <div className="text-sm font-bold text-white">{linkedAniList.title}</div>
                      <div className="text-xs text-green-400 font-semibold mt-1">Linked</div>
                      {showAniListRemap && (
                        <div className="text-[11px] text-yellow-300 mt-1">
                          Remapping will replace the current link.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {(!linkedAniList || showAniListRemap) && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="rounded-xl border border-white/10 bg-black/30 p-4 space-y-3">
                      <div>
                        <h4 className="text-sm font-bold text-white">Search AniList</h4>
                        <p className="text-xs text-gray-400">Find the official entry and link it.</p>
                      </div>
                      <div className="flex gap-2">
                        <input
                          value={anilistQuery}
                          onChange={(e) => setAnilistQuery(e.target.value)}
                          placeholder="Search AniList title..."
                          className="field min-w-0 w-full flex-1"
                        />
                        <button
                          onClick={handleAniListSearch}
                          disabled={anilistSearchLoading}
                          className="btn btn-primary"
                        >
                          {anilistSearchLoading ? '...' : 'Search'}
                        </button>
                      </div>
                      {anilistResults.length > 0 && (
                        <div className="max-h-56 overflow-y-auto space-y-2">
                          {anilistResults.map((result) => (
                            <div
                              key={result.id}
                              className="flex items-center gap-3 rounded-lg border border-white/10 bg-black/40 p-2"
                            >
                              <img
                                src={result.image}
                                alt={result.title}
                                loading="lazy"
                                decoding="async"
                                className="w-10 h-14 object-cover rounded-md"
                              />
                              <div className="flex-1 min-w-0">
                                <div className="text-xs font-semibold text-white truncate">{result.title}</div>
                                <div className="text-[10px] text-gray-500">ID {result.id}</div>
                              </div>
                              <button
                                onClick={() => handleLinkAniList(result.id, result)}
                                disabled={linkingAniList}
                                className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
                              >
                                Link
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-white/10 bg-black/30 p-4 space-y-3">
                      <div>
                        <h4 className="text-sm font-bold text-white">Paste AniList URL or ID</h4>
                        <p className="text-xs text-gray-400">Example: https://anilist.co/manga/30013</p>
                      </div>
                      <div className="flex gap-2">
                        <input
                          value={anilistManualInput}
                          onChange={(e) => setAnilistManualInput(e.target.value)}
                          placeholder="AniList URL or ID"
                          className="field min-w-0 w-full flex-1"
                        />
                        <button
                          onClick={handleManualAniListLink}
                          disabled={linkingAniList}
                          className="btn btn-quiet"
                        >
                          Link
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

          </div>
        </div>

        {/* --- Tab Navigation --- */}
        <div className="mt-20 border-b border-white/10 flex gap-8">
           <button 
             onClick={() => setActiveTab('Chapters')}
             className={`pb-4 text-lg font-bold transition-all border-b-2 ${activeTab === 'Chapters' ? 'border-primary text-white' : 'border-transparent text-gray-400 hover:text-white'}`}
           >
             Chapters
           </button>
           {isAniListSource && (
             <button 
               onClick={() => setActiveTab('Info')}
               className={`pb-4 text-lg font-bold transition-all border-b-2 ${activeTab === 'Info' ? 'border-primary text-white' : 'border-transparent text-gray-400 hover:text-white'}`}
             >
               Info
             </button>
           )}
           {hasRecommendations && (
             <button 
               onClick={() => setActiveTab('Recommendations')}
               className={`pb-4 text-lg font-bold transition-all border-b-2 ${activeTab === 'Recommendations' ? 'border-primary text-white' : 'border-transparent text-gray-400 hover:text-white'}`}
             >
               Recommendations
             </button>
           )}
        </div>

        {/* --- Content Area --- */}
        <div className="mt-10 min-h-[400px]">
          
          {/* TAB: CHAPTERS */}
          {activeTab === 'Chapters' && (
            <>
              {loadingSelection && !providerResults && !showChapters && (
                <div className="card p-6 mb-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4" role="status" aria-live="polite">
                  <div className="flex items-center gap-3">
                    <span className="spinner h-4 w-4 flex-none" aria-hidden="true" />
                    <span className="text-sm font-medium text-gray-200">
                      Loading chapters from {providerLabel(loadingSelection.provider)}…
                    </span>
                  </div>
                  <button type="button" onClick={cancelProviderSelection} className="btn btn-quiet">
                    Cancel
                  </button>
                </div>
              )}

              {providerLoading && !providerResults && !loadingSelection && (
                <div className="space-y-8">
                  <div className="text-center py-8 text-gray-400 font-medium animate-pulse text-lg">
                    Searching {providerDisplay} repository...
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6">
                    {Array.from({ length: 10 }).map((_, index) => (
                      <div
                        key={`provider-skeleton-${index}`}
                        className="card overflow-hidden"
                      >
                        <div className="aspect-[2/3] bg-white/5" />
                        <div className="p-4 space-y-3">
                          <div className="h-3 bg-white/10 rounded w-4/5" />
                          <div className="h-3 bg-white/10 rounded w-2/3" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!showChapters && !showProviderSelection && !providerLoading && mappedLoadError && (
                <div className="card p-6 mb-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <h4 className="text-base font-bold text-white">
                      Could not load chapters from {providerLabel(mappedLoadError.provider)}
                    </h4>
                    <p className="text-sm text-gray-400 mt-1 break-words">
                      {mappedLoadError.message}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2 flex-none">
                    <button
                      type="button"
                      onClick={() => void retryMappedProvider()}
                      className="btn btn-primary"
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={startProviderRemap}
                      className="btn btn-quiet"
                    >
                      Change Provider
                    </button>
                  </div>
                </div>
              )}

              {!showChapters && resumeProviderId && (
                <div className="card p-6 mb-8 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
                  <div>
                    <h4 className="text-lg font-bold text-white">Resume from your last read</h4>
                    <p className="text-sm text-gray-400 mt-1">
                      We found your progress on {providerShort}. Attach once and skip future searches.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <button
                      onClick={() => handleSelectProviderSeries(resumeProviderId, selectedProvider)}
                      className="btn btn-primary"
                    >
                      Resume Ch {historyMatch?.chapterNumber}
                    </button>
                    <button
                      onClick={() => handleSearchOnProvider(selectedProvider)}
                      className="btn btn-quiet"
                    >
                      Search Again
                    </button>
                  </div>
                </div>
              )}

              {/* Provider Search Results / Remap */}
              {showProviderSelection && (
                <div className="animate-fade-in">
                  <h3 className="title mb-1 text-2xl">{showProviderRemap ? 'Change where you read this' : 'Where to read'}</h3>
                  <p className="mb-5 text-sm text-gray-400" aria-live="polite">
                    {providerLoading || providerRefreshing
                      ? 'Still asking some providers.'
                      : showProviderRemap
                        ? 'Pick the right series, search under another name, or paste its address.'
                        : providerCacheHit
                          ? 'From a recent search.'
                          : 'Pick where to load the chapters from.'}
                  </p>
                  {activeProviderIds.length > 0 && (
                    <WhereToRead
                      providers={activeProviderIds}
                      results={providerList}
                      names={providerNames}
                      statuses={providerSearchStatuses}
                      errors={providerSearchErrors}
                      tried={providerTried}
                      fallbackTerms={fallbackTerms}
                      loadingSelection={loadingSelection}
                      onOpen={(id, provider) => void handleSelectProviderSeries(id, provider)}
                      onCancelLoad={cancelProviderSelection}
                      onTryNames={(provider) => void tryOtherNames(provider)}
                    />
                  )}

                  <div className="mt-8 grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className="card p-5">
                      <div className="flex flex-wrap items-center gap-2 mb-4">
                        <span className="text-[10px] font-bold  text-gray-500">
                          Search scope
                        </span>
                        <button
                          onClick={() => setProviderSearchScope('all')}
                          className={`min-h-[36px] px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                            providerSearchScope === 'all'
                              ? 'bg-primary text-black border-primary'
                              : 'bg-white/5 text-gray-300 border-white/10 hover:bg-white/10'
                          }`}
                        >
                          All providers
                        </button>
                        <button
                          onClick={() => setProviderSearchScope('single')}
                          className={`min-h-[36px] px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                            providerSearchScope === 'single'
                              ? 'bg-primary text-black border-primary'
                              : 'bg-white/5 text-gray-300 border-white/10 hover:bg-white/10'
                          }`}
                        >
                          Only {providerLabel(selectedProvider)}
                        </button>
                        {providerSearchScope === 'single' && (
                          <Picker
                            label="Provider"
                            value={selectedProvider}
                            onChange={(value) => setSelectedProvider(value as ProviderType)}
                            className="w-full sm:w-auto sm:ml-auto"
                            options={[
                              ...PROVIDERS.map((provider) => ({ value: provider.id, label: provider.name })),
                              ...EXPERIMENTAL_PROVIDERS.map((provider) => ({
                                value: provider.id,
                                label: `${provider.name} (Experimental)`,
                              })),
                            ]}
                          />
                        )}
                      </div>
                      <h4 className="text-sm font-bold text-white mb-2">Search with a different name</h4>
                      <p className="text-xs text-gray-400 mb-4">
                        Try the provider's official title or an alternate name.
                      </p>
                      <div className="flex gap-2">
                        <input
                          value={manualQuery}
                          onChange={(e) => setManualQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleManualSearch();
                            }
                          }}
                          placeholder={
                            providerSearchScope === 'all'
                              ? 'Search across providers...'
                              : `Search ${providerShort} by title...`
                          }
                          className="field min-w-0 w-full flex-1"
                        />
                        <button
                          onClick={handleManualSearch}
                          className="btn btn-primary"
                        >
                          Search
                        </button>
                      </div>
                    </div>

                    <div className="card p-5">
                      <h4 className="text-sm font-bold text-white mb-2">Paste the exact series URL</h4>
                      <p className="text-xs text-gray-400 mb-4">
                        We’ll detect the provider and load it directly.
                      </p>
                      <div className="flex gap-2">
                        <input
                          value={manualProviderUrl}
                          onChange={(e) => setManualProviderUrl(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleManualUrlMap();
                            }
                          }}
                          placeholder={providerUrlHint}
                          className="field min-w-0 w-full flex-1"
                        />
                        <button
                          onClick={handleManualUrlMap}
                          className="btn btn-quiet"
                        >
                          Load
                        </button>
                      </div>
                    </div>
                  </div>
                  {showProviderHealth && (
                    <ProviderHealthPanel health={scraperHealth} queue={scraperQueue} className="mt-8" />
                  )}
                </div>
              )}

              {/* 1. Show Chapters if available */}
              {showChapters && (
                <div>
                  <div className="flex flex-col gap-4 mb-8">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex flex-wrap items-center gap-3">
                        <h3 className="title text-3xl">{activeProviderSeries?.chapters.length} chapters</h3>
                        {isAniListSource && (
                          <div className="flex items-center gap-2">
                            <button
                              onClick={startProviderRemap}
                              className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
                            >
                              Change Provider
                            </button>
                            {showProviderRemap && (
                              <button
                                onClick={cancelProviderRemap}
                                className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="relative w-full sm:w-72 group ml-auto">
                        <div className="absolute inset-y-0 left-3.5 flex items-center pointer-events-none text-gray-500 group-focus-within:text-primary transition-colors">
                          <SearchIcon className="w-5 h-5" />
                        </div>
                        <input 
                          type="text" 
                          placeholder="Search chapter..." 
                          className="field pl-10 pr-4 w-full min-w-0"
                          value={chapterSearchQuery}
                          onChange={(e) => setChapterSearchQuery(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        onClick={handleCatchUpToLatest}
                        title="Marks all chapters up to the newest as read."
                        className="btn btn-quiet"
                      >
                        Mark Latest Read
                      </button>
                      <button
                        onClick={handleClearReadHistory}
                        title="Clears local read history for this series."
                        className="btn btn-quiet"
                      >
                        Clear History
                      </button>
                      <div className="flex flex-wrap items-center gap-2 px-0 sm:px-2">
                        <span className="text-sm text-gray-400">Chapters</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          pattern="[0-9.]*"
                          placeholder="1"
                          value={rangeStart}
                          onChange={(event) => setRangeStart(event.target.value)}
                          className="field h-10 min-h-0 w-16 px-2 text-center text-sm"
                        />
                        <span className="text-xs text-gray-500">to</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          pattern="[0-9.]*"
                          placeholder="10"
                          value={rangeEnd}
                          onChange={(event) => setRangeEnd(event.target.value)}
                          className="field h-10 min-h-0 w-16 px-2 text-center text-sm"
                        />
                        <button
                          onClick={handleMarkReadRange}
                          disabled={rangeMarking || !rangeStart || !rangeEnd}
                          className="btn btn-quiet h-10 min-h-0 disabled:opacity-40"
                        >
                          {rangeMarking ? 'Marking...' : 'Mark read'}
                        </button>
                      </div>
                      <button
                        onClick={() => {
                          setSelectionMode((prev) => !prev);
                          setSelectedChapterIds(new Set());
                        }}
                        title="Select chapters to download in a batch."
                        className={`btn ${selectionMode ? 'btn-primary' : 'btn-quiet'}`}
                      >
                        {selectionMode
                          ? `Selecting (${selectedChapterIds.size})`
                          : 'Select Chapters'}
                      </button>
                      {selectionMode && (
                        <>
                          <button
                            onClick={handleBatchDownload}
                            disabled={batchDownloading || selectedChapterIds.size === 0}
                            className={`px-4 py-2.5 rounded-xl text-sm font-semibold border transition-colors ${
                              batchDownloading || selectedChapterIds.size === 0
                                ? 'bg-white/5 text-gray-500 border-white/10'
                                : 'bg-primary/90 text-black border-primary hover:brightness-110'
                            }`}
                          >
                            {batchDownloading
                              ? 'Queueing...'
                              : `Download Selected (${selectedChapterIds.size})`}
                          </button>
                          <button
                            onClick={() => setSelectedChapterIds(new Set())}
                            className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  
                  {filteredChapters.length > 0 ? (
                    <>
                      <div className="grid grid-cols-1 gap-x-12 lg:grid-cols-2">
                        {filteredChapters.slice(0, visibleChapters).map((chapter) => {
                          const isRead = readChapterIds.has(chapter.id);
                          const chapterProvider = isProviderSource(activeProviderSeries?.source)
                            ? activeProviderSeries!.source
                            : selectedProvider;
                          const queueJob = activeProviderSeries
                            ? findJob(activeProviderSeries.id, chapter.number, chapterProvider)
                            : undefined;
                          const downloadedMeta = downloadedChaptersByNumber[chapter.number];
                          const resolvedDownloadId =
                            downloadedMeta?.id ??
                            (queueJob?.status === 'completed' ? queueJob.downloadId : undefined);
                          const isDownloaded =
                            downloadedChapterIds.has(chapter.id) ||
                            (queueJob?.status === 'completed' && Boolean(queueJob.downloadId));
                          const isJobDownloading = queueJob?.status === 'downloading';
                          const isJobQueued = queuedChapterIds.has(chapter.id) || queueJob?.status === 'queued';
                          const isJobFailed = queueJob?.status === 'failed';
                          const isSelected = selectedChapterIds.has(chapter.id);
                          return (
                            <div
                              key={chapter.id}
                              onClick={() => {
                                if (selectionMode) {
                                  toggleChapterSelection(chapter.id);
                                  return;
                                }
                                navigateToReader(chapter, resolvedDownloadId);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  if (selectionMode) {
                                    toggleChapterSelection(chapter.id);
                                    return;
                                  }
                                  navigateToReader(chapter, resolvedDownloadId);
                                }
                              }}
                              role="button"
                              tabIndex={0}
                              aria-label={`Open ${chapter.title}`}
                              className={`group flex cursor-pointer flex-col gap-2.5 border-b border-white/10 py-3.5 text-left hover:border-white/40 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
                                selectionMode && isSelected ? 'bg-primary/10' : ''
                              }`}
                            >
                              <div className="flex-1 min-w-0 sm:pr-4">
                              <div className="flex items-center gap-2">
                                {selectionMode && (
                                  <div
                                    className={`h-4 w-4 flex-none rounded border ${
                                      isSelected
                                        ? 'bg-primary border-primary'
                                        : 'border-white/20'
                                    }`}
                                  />
                                )}
                              <h4 className={`truncate text-[0.9375rem] font-semibold ${isRead ? 'text-gray-500' : 'text-white'}`}>
                                {chapter.title.toLowerCase().includes('chapter') || chapter.title.toLowerCase().includes('episode') 
                                  ? chapter.title 
                                  : `Chapter ${chapter.number}${chapter.title ? ` - ${chapter.title}` : ''}`}
                              </h4>
                              </div>
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium text-gray-500">
                                {chapter.date && <span>{chapter.date}</span>}
                                {isRead && <span className="text-gray-400">read</span>}
                                {isDownloaded && <span className="text-primary">downloaded</span>}
                                {!isDownloaded && isJobDownloading && (
                                  <span className="text-sky-300 tabular-nums">
                                    {queueJob?.progress?.total
                                      ? `Downloading ${queueJob.progress.current}/${queueJob.progress.total}`
                                      : 'Downloading...'}
                                  </span>
                                )}
                                {!isDownloaded && !isJobDownloading && isJobQueued && (
                                  <span className="text-amber-300">Queued</span>
                                )}
                                {!isDownloaded && isJobFailed && (
                                  <span className="text-rose-300" title={queueJob?.error}>
                                    Failed
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center justify-end gap-2 flex-shrink-0 sm:justify-start">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleChapterRead(chapter);
                                }}
                                className="btn h-8 min-h-0 px-2.5 text-xs text-gray-400 hover:bg-white/10 hover:text-white"
                              >
                                {isRead ? 'Unmark' : 'Mark read'}
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMarkReadUpTo(chapter);
                                }}
                                title="Mark this and previous chapters as read"
                                className="btn h-8 min-h-0 px-2.5 text-xs text-gray-400 hover:bg-white/10 hover:text-white"
                              >
                                Up to
                              </button>
                              {isDownloaded && resolvedDownloadId ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      navigateToReader(chapter, resolvedDownloadId);
                                    }}
                                    className="btn h-8 min-h-0 px-2.5 text-xs text-primary hover:bg-primary/15"
                                  >
                                    Read
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleSavePdf(resolvedDownloadId, downloadedMeta);
                                    }}
                                    title="Save or reveal downloaded PDF"
                                    className="btn h-8 min-h-0 px-2.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white"
                                  >
                                    Save PDF
                                  </button>
                                  <button
                                    type="button"
                                    disabled={deletingDownloadId === resolvedDownloadId}
                                    aria-label={`Delete chapter ${chapter.number}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleDeleteDownloadedChapter(resolvedDownloadId);
                                    }}
                                    className="btn h-8 min-h-0 px-2.5 text-xs text-rose-300 hover:bg-rose-500/15 disabled:opacity-50"
                                  >
                                    {deletingDownloadId === resolvedDownloadId ? 'Deleting...' : 'Delete'}
                                  </button>
                                </>
                              ) : (isJobQueued || isJobDownloading) && queueJob ? (
                                <button
                                  type="button"
                                  disabled={cancelingJobId === queueJob.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleCancelDownloadJob(queueJob.id);
                                  }}
                                  className="btn h-8 min-h-0 px-2.5 text-xs text-amber-200 hover:bg-amber-500/15 disabled:opacity-50"
                                >
                                  {cancelingJobId === queueJob.id ? 'Canceling...' : 'Cancel'}
                                </button>
                              ) : isJobQueued ? (
                                <button
                                  type="button"
                                  disabled
                                  className="btn h-8 min-h-0 px-2.5 text-xs text-amber-300 opacity-75"
                                >
                                  Queued
                                </button>
                              ) : isJobFailed ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDownloadChapter(chapter, { force: true });
                                  }}
                                  title={queueJob?.error || 'Retry download'}
                                  className="btn h-8 min-h-0 px-2.5 text-xs text-rose-200 hover:bg-rose-500/15"
                                >
                                  Retry
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDownloadChapter(chapter);
                                  }}
                                  title="Download for offline reading"
                                  className="btn h-8 min-h-0 px-2.5 text-xs text-gray-400 hover:bg-white/10 hover:text-white"
                                >
                                  Download
                                </button>
                              )}
                            </div>
                          </div>
                        );
                        })}
                      </div>
                      
                      {visibleChapters < filteredChapters.length && !chapterSearchQuery && (
                        <div className="mt-10 flex justify-center">
                           <button 
                             onClick={handleLoadMore}
                             className="btn btn-quiet"
                           >
                             Load More Chapters
                           </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="py-16 text-center text-gray-500">
                      <p className="text-lg">No chapters found matching "{chapterSearchQuery}"</p>
                    </div>
                  )}
                </div>
              )}

              {/* 3. Empty State for AniList View (Before clicking search) */}
              {!showChapters && !providerResults && !providerLoading && !mappedLoadError && isAniListSource && (
                 <div className="arrive-late p-12 text-center">
                    <p className="text-gray-400 text-lg font-medium">Select a provider to find chapters for this series.</p>
                 </div>
              )}
            </>
          )}

          {/* TAB: INFO */}
          {activeTab === 'Info' && isAniListSource && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="card p-5 space-y-4">
                  <h3 className="text-base font-bold text-gray-300 ">Overview</h3>
                  {rankings.length > 0 && (
                    <div className="space-y-2">
                      {rankings.map((rank) => (
                        <div key={rank.id} className="flex items-center gap-2 text-xs text-gray-300">
                          <span className="text-primary font-bold">#{rank.rank}</span>
                          <span>{rank.context || (rank.type === 'POPULAR' ? 'Most Popular All Time' : 'Highest Rated All Time')}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-4 text-[14px]">
                    <div>
                      <div className="text-[11px] uppercase text-gray-500">Format</div>
                      <div className="text-white font-semibold text-[15px]">{formatDisplay}</div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-gray-500">Status</div>
                      <div className="text-white font-semibold text-[15px]">{statusLabel}</div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-gray-500">Start Date</div>
                      <div className="text-white font-semibold text-[15px]">{startDateLabel}</div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-gray-500">Average Score</div>
                      <div className="text-white font-semibold text-[15px]">{averageScoreLabel}</div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-gray-500">Mean Score</div>
                      <div className="text-white font-semibold text-[15px]">{meanScoreLabel}</div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-gray-500">Popularity</div>
                      <div className="text-white font-semibold text-[15px]">{popularityLabel}</div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-gray-500">Favorites</div>
                      <div className="text-white font-semibold text-[15px]">{favouritesLabel}</div>
                    </div>
                    <div>
                      <div className="text-[11px] uppercase text-gray-500">Source</div>
                      <div className="text-white font-semibold text-[15px]">{sourceLabel}</div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-[11px] uppercase text-gray-500">Genres</div>
                      <div className="text-white font-semibold text-[15px]">{data.genres.join(', ')}</div>
                    </div>
                  </div>
                  {data.mediaListEntry?.status && (
                    <div className="rounded-xl bg-black/30 border border-white/10 px-3 py-2 text-xs text-gray-300 flex items-center justify-between">
                      <span>Your Status</span>
                      <span className="text-primary font-bold">
                        {STATUS_LABELS[data.mediaListEntry.status] ?? formatEnumLabel(data.mediaListEntry.status)}
                      </span>
                    </div>
                  )}
                </div>

                <div className="card p-5 space-y-3">
                  <h3 className="text-base font-bold text-gray-300 ">Titles</h3>
                  <div className="space-y-3 text-[13px] text-gray-300">
                    {data.titles?.romaji && (
                      <div>
                        <span className="text-gray-500 uppercase tracking-wide text-[11px]">Romaji</span>
                        <div className="text-white font-semibold text-[15px]">{data.titles.romaji}</div>
                      </div>
                    )}
                    {data.titles?.english && (
                      <div>
                        <span className="text-gray-500 uppercase tracking-wide text-[11px]">English</span>
                        <div className="text-white font-semibold text-[15px]">{data.titles.english}</div>
                      </div>
                    )}
                    {data.titles?.native && (
                      <div>
                        <span className="text-gray-500 uppercase tracking-wide text-[11px]">Native</span>
                        <div className="text-white font-semibold text-[15px]">{data.titles.native}</div>
                      </div>
                    )}
                    {data.synonyms && data.synonyms.length > 0 && (
                      <div>
                        <span className="text-gray-500 uppercase tracking-wide text-[11px]">Synonyms</span>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {data.synonyms.map((synonym, index) => (
                            <span
                              key={`${synonym}-${index}`}
                              className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
                            >
                              {synonym}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {displayTags.length > 0 && (
                  <div className="card p-5 space-y-3">
                    <h3 className="text-base font-bold text-gray-300 ">Tags</h3>
                    <div className="space-y-2">
                      {displayTags.slice(0, 10).map((tag) => (
                        <div key={tag.id} className="space-y-1">
                          <div className="flex items-center justify-between text-sm text-gray-200">
                            <span>{tag.name}</span>
                            <span className="text-primary font-semibold">{tag.rank}%</span>
                          </div>
                          <div className="h-1.5 rounded-full bg-black/40 overflow-hidden">
                            <div className="h-full bg-primary" style={{ width: `${tag.rank}%` }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="card p-5 space-y-4">
                  <h3 className="text-base font-bold text-gray-300 ">Status Distribution</h3>
                  {statusDistribution.length > 0 ? (
                    <div className="space-y-3">
                      {statusDistribution.map((item) => {
                        const pct = statusTotal > 0 ? Math.round((item.amount / statusTotal) * 100) : 0;
                        const colorMap: Record<string, string> = {
                          CURRENT: 'bg-green-500',
                          PLANNING: 'bg-blue-500',
                          COMPLETED: 'bg-purple-500',
                          PAUSED: 'bg-yellow-500',
                          DROPPED: 'bg-red-500',
                          REPEATING: 'bg-emerald-500',
                        };
                        const barColor = colorMap[item.status] ?? 'bg-gray-500';
                        return (
                          <div key={item.status} className="space-y-1">
                            <div className="flex items-center justify-between text-sm text-gray-200">
                              <span>{formatEnumLabel(item.status)}</span>
                              <span>{formatNumber(item.amount)}</span>
                            </div>
                            <div className="h-2 rounded-full bg-black/40 overflow-hidden">
                              <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-sm text-gray-500">No status data available.</div>
                  )}
                </div>

                <div className="card p-5 space-y-4 lg:col-span-2">
                  <h3 className="text-base font-bold text-gray-300 ">Score Distribution</h3>
                  {scoreDistribution.length > 0 && scoreMax > 0 ? (() => {
                    const peakIndex = scoreDistribution.findIndex((item) => item.amount === scoreMax);
                    const safeIndex =
                      activeScoreIndex !== null && activeScoreIndex < scoreDistribution.length
                        ? activeScoreIndex
                        : peakIndex;
                    const shownScore = scoreDistribution[safeIndex];
                    return (
                      <div>
                        <p className="mb-3 text-xs text-gray-400">
                          <span className="text-gray-500">
                            {activeScoreIndex === null ? 'Peak' : 'Selected'}:{' '}
                          </span>
                          Score {shownScore.score},{' '}
                          <span className="font-semibold text-white">
                            {formatNumber(shownScore.amount)}
                          </span>{' '}
                          {shownScore.amount === 1 ? 'user' : 'users'}
                        </p>
                        <div
                          aria-hidden
                          className="flex h-36 items-stretch gap-2"
                          onPointerLeave={() => setActiveScoreIndex(null)}
                        >
                          {scoreDistribution.map((item, index) => {
                            const height = Math.max(6, (item.amount / scoreMax) * 100);
                            const hue = Math.round((item.score / 100) * 120);
                            const dimmed =
                              activeScoreIndex !== null && activeScoreIndex !== index;
                            return (
                              <div
                                key={item.score}
                                className="flex h-full flex-1 flex-col items-center gap-1.5 cursor-pointer"
                                onPointerEnter={() => setActiveScoreIndex(index)}
                                onClick={() =>
                                  setActiveScoreIndex((prev) => (prev === index ? null : index))
                                }
                              >
                                <div className="flex w-full flex-1 items-end">
                                  {item.amount > 0 ? (
                                    <div
                                      className={`w-full rounded-t-md transition-opacity ${
                                        dimmed ? 'opacity-45' : 'opacity-100'
                                      }`}
                                      style={{
                                        height: `${height}%`,
                                        backgroundColor: `hsl(${hue}, 70%, 50%)`,
                                      }}
                                    />
                                  ) : (
                                    <div className="w-full h-[2px] rounded-full bg-white/10" />
                                  )}
                                </div>
                                <span className="text-[11px] tabular-nums text-gray-400">
                                  {item.score}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                        <ul className="sr-only">
                          {scoreDistribution.map((item) => (
                            <li key={item.score}>
                              {`Score ${item.score}: ${formatNumber(item.amount)} users`}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })() : (
                    <div className="text-sm text-gray-500">No score data available.</div>
                  )}
                </div>

                {topCharacters.length > 0 && (
                  <div className="card p-6 space-y-4 lg:col-span-2">
                    <h3 className="text-base font-bold text-gray-300 ">Characters</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {topCharacters.map((character) => (
                        <div key={character.id} className="flex items-center gap-4 rounded-2xl bg-black/40 border border-white/10 p-4 min-h-[96px]">
                          {character.image ? (
                            <img
                              src={character.image}
                              alt={character.name}
                              loading="lazy"
                              decoding="async"
                              className="w-14 h-20 object-cover rounded-xl"
                            />
                          ) : (
                            <div className="w-14 h-20 rounded-xl bg-white/5 flex items-center justify-center text-[10px] text-gray-500">
                              NO IMAGE
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-[16px] font-semibold text-white leading-snug break-words">
                              {character.name}
                            </div>
                            {character.role && <div className="text-[13px] text-gray-400">{formatEnumLabel(character.role)}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {topStaff.length > 0 && (
                  <div className="card p-6 space-y-4 lg:col-span-2">
                    <h3 className="text-base font-bold text-gray-300 ">Staff</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {topStaff.map((member) => (
                        <div key={member.id} className="flex items-center gap-4 rounded-2xl bg-black/40 border border-white/10 p-4 min-h-[96px]">
                          {member.image ? (
                            <img
                              src={member.image}
                              alt={member.name}
                              loading="lazy"
                              decoding="async"
                              className="w-14 h-20 object-cover rounded-xl"
                            />
                          ) : (
                            <div className="w-14 h-20 rounded-xl bg-white/5 flex items-center justify-center text-[10px] text-gray-500">
                              NO IMAGE
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-[16px] font-semibold text-white leading-snug break-words">
                              {member.name}
                            </div>
                            {member.role && <div className="text-[13px] text-gray-400">{member.role}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB: RECOMMENDATIONS */}
          {activeTab === 'Recommendations' && hasRecommendations && (
            <div className="animate-fade-in grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6">
              {data.recommendations!.map((item, index) => (
                 <SeriesCard 
                   key={item.id} 
                   series={item} 
                   onClick={() => onNavigate('details', item.id)} 
                 />
              ))}
            </div>
          )}

        </div>
      </div>

      <AnimatePresence>
        {reconcileContext && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={closeReconcile} />

            <m.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              className="relative w-full max-w-lg bg-[#151515] rounded-xl shadow-2xl border border-white/10 overflow-hidden"
            >
            <div className="p-6 border-b border-white/10">
              <h3 className="text-xl font-bold text-white">
                {reconcileContext.swapType === 'anilist' ? 'Change AniList Link' : 'Change Provider'}
              </h3>
              <p className="text-sm text-gray-400 mt-1">
                Choose how progress should be reconciled after this mapping change.
              </p>
            </div>

            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="rounded-lg border border-white/10 bg-black/30 p-4">
                  <div className="text-xs text-gray-500 font-semibold uppercase">Provider</div>
                  <div className="text-lg font-bold text-white mt-1">
                    {reconcileContext.localProgress && reconcileContext.localProgress > 0
                      ? `Ch ${reconcileContext.localProgress}`
                      : '—'}
                  </div>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/30 p-4">
                  <div className="text-xs text-gray-500 font-semibold uppercase">AniList</div>
                  <div className="text-lg font-bold text-white mt-1">
                    {reconcileContext.remoteProgress && reconcileContext.remoteProgress > 0
                      ? `Ch ${reconcileContext.remoteProgress}`
                      : '—'}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {([
                  { id: 'higher', label: 'Use higher progress (recommended)' },
                  { id: 'provider', label: 'Keep provider progress and sync AniList' },
                  { id: 'anilist', label: 'Use AniList progress and update local history' },
                  { id: 'none', label: 'Don’t sync now' },
                ] as Array<{ id: ReconcileChoice; label: string }>).map((option) => (
                  <button
                    key={option.id}
                    onClick={() => setReconcileChoice(option.id)}
                    className={`w-full text-left px-4 py-3 rounded-lg border transition-colors text-sm font-semibold ${
                      reconcileChoice === option.id
                        ? 'border-primary bg-primary/10 text-white'
                        : 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="p-5 border-t border-white/10 flex items-center justify-end gap-3">
              <button
                onClick={closeReconcile}
                className="px-4 py-2 rounded-lg text-sm font-semibold text-gray-300 hover:text-white hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                onClick={() => applyReconcile()}
                disabled={reconcileLoading}
                className="btn btn-primary"
              >
                {reconcileLoading ? 'Updating...' : 'Apply Mapping'}
              </button>
            </div>
            </m.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default Details;

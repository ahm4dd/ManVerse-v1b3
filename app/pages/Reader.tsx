import { readingLog } from '../lib/reading-log';
import ComfortSlider from '../components/ComfortSlider';
import { openExternal } from '../lib/external';
import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { usePageVirtualizer } from '../hooks/usePageVirtualizer';
import { onPageScroll, pageScroll, pageScroller, scrollPageTo } from '../lib/scroller';
import { AnimatePresence, m } from 'framer-motion';
import { clearCoverAtmosphere } from '../lib/cover-atmosphere';
import { Chapter, ChapterPage } from '../types';
import { api, type DownloadedChapter } from '../lib/api';
import { anilistApi } from '../lib/anilist';
import { history } from '../lib/history';
import { Providers, type Source, isProviderSource, providerLabel } from '../lib/providers';
import { desktopApi } from '../lib/desktop';
import { useMediaQuery } from '../lib/useMediaQuery';
import { getProviderErrorInfo, type ProviderErrorInfo } from '../lib/provider-status';
import { queryClient } from '../lib/query-client';
import type { View } from '../lib/navigation';
import { ChevronLeft, ChevronRight, ChevronDown, SearchIcon } from '../components/Icons';
import { ReaderPageItem } from '../components/ReaderPageItem';

interface ReaderProps {
  data: {
    chapterId: string;
    seriesId: string;
    anilistId?: string;
    providerSeriesId?: string;
    providerMangaId?: number;
    downloadId?: number;
    chapterNumber?: number;
    chapters?: Chapter[];
    seriesTitle?: string;
    seriesImage?: string;
    source?: Source;
    seriesStatus?: string;
  };
  onBack: () => void;
  onNavigate: (view: View, data?: unknown, options?: { replace?: boolean }) => void;
}

const MAX_WIDTH_OPTIONS = ['100%', '75%', '50%'] as const;
type ReaderMaxWidth = (typeof MAX_WIDTH_OPTIONS)[number];
const PAGE_GAP_OPTIONS = ['0px', '8px', '24px'] as const;
type ReaderPageGap = (typeof PAGE_GAP_OPTIONS)[number];

const isReaderMaxWidth = (value: string): value is ReaderMaxWidth =>
  MAX_WIDTH_OPTIONS.includes(value as ReaderMaxWidth);

const isReaderPageGap = (value: string): value is ReaderPageGap =>
  PAGE_GAP_OPTIONS.includes(value as ReaderPageGap);

const CHAPTER_STALE_TIME_MS = 20 * 60 * 1000;
const ESTIMATED_PAGE_HEIGHT = 1100;

const GearIcon = ({ className }: { className?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

function parseChapterNumberValue(value?: string | number): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const cleaned = value.replace(/[^0-9.]/g, '');
  if (!cleaned) return null;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function decodeChapterId(value?: string): string {
  if (!value) return '';
  try {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    return atob(`${normalized}${padding}`);
  } catch {
    return '';
  }
}

const DIM_MAX = 60;
const WARMTH_MAX = 50;

function readLevel(key: string, max: number): number {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0;
  } catch {
    return 0;
  }
}

const Reader: React.FC<ReaderProps> = ({ data: readerData, onBack, onNavigate }) => {
  const getCachedChapters = useCallback((): Chapter[] => {
    if (readerData.chapters && readerData.chapters.length > 0) {
      return readerData.chapters;
    }
    const cachedBySeries = queryClient.getQueryData<{ chapters?: Chapter[] }>([
      'details-provider-series',
      readerData.seriesId,
    ]);
    if (cachedBySeries?.chapters?.length) return cachedBySeries.chapters;
    if (readerData.providerSeriesId) {
      const cachedByProvider = queryClient.getQueryData<{ chapters?: Chapter[] }>([
        'details-provider-series',
        readerData.providerSeriesId,
      ]);
      if (cachedByProvider?.chapters?.length) return cachedByProvider.chapters;
    }
    return [];
  }, [readerData.chapters, readerData.seriesId, readerData.providerSeriesId]);

  const [pages, setPages] = useState<ChapterPage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ProviderErrorInfo | null>(null);
  const [chapterList, setChapterList] = useState<Chapter[]>(() => getCachedChapters());
  const [resolvedTitle, setResolvedTitle] = useState<string | undefined>(readerData.seriesTitle);
  const [resolvedImage, setResolvedImage] = useState<string | undefined>(readerData.seriesImage);
  const [resolvedSource, setResolvedSource] = useState<Source | undefined>(readerData.source);
  const [resolvedStatus, setResolvedStatus] = useState<string | undefined>(readerData.seriesStatus);
  const [resolvedProviderMangaId, setResolvedProviderMangaId] = useState<number | undefined>(
    readerData.providerMangaId,
  );
  const [downloadedChapters, setDownloadedChapters] = useState<DownloadedChapter[]>([]);
  const [isReadingOffline, setIsReadingOffline] = useState(false);

  // Controls Visibility State
  const [controlsVisible, setControlsVisible] = useState(true);
  const [chapterListAnchor, setChapterListAnchor] = useState<'top' | 'bottom' | 'dock' | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const lastScrollY = useRef(0);
  const isDesktop =
    desktopApi.isAvailable &&
    !(typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac'));
  const isPhoneLayout = useMediaQuery('(max-width: 767px)');
  const isMobileReader = isPhoneLayout && !isDesktop;
  const showChapterList = chapterListAnchor !== null;

  useEffect(() => {
    clearCoverAtmosphere();
  }, []);
  const providerSource = readerData.source ?? resolvedSource ?? 'AniList';
  const activeProvider = isProviderSource(providerSource) ? providerSource : null;

  // Settings (Persisted)
  const [maxWidth, setMaxWidth] = useState<ReaderMaxWidth>(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('reader_maxWidth');
      if (stored && isReaderMaxWidth(stored)) return stored;
    }
    return '50%';
  });

  const [dim, setDim] = useState(() => readLevel('reader_dim', DIM_MAX));
  const [warmth, setWarmth] = useState(() => readLevel('reader_warmth', WARMTH_MAX));
  const [pageGap, setPageGap] = useState<ReaderPageGap>(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('reader_pageGap');
      if (stored && isReaderPageGap(stored)) return stored;
    }
    return '0px';
  });

  const [prefetchEnabled, setPrefetchEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('reader_prefetch_enabled') === 'true';
    }
    return false;
  });

  const [prefetchCount, setPrefetchCount] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem('reader_prefetch_count');
      const parsed = raw ? Number.parseInt(raw, 10) : 2;
      return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 5) : 2;
    }
    return 2;
  });

  useEffect(() => {
    localStorage.setItem('reader_maxWidth', maxWidth);
  }, [maxWidth]);

  useEffect(() => {
    localStorage.setItem('reader_pageGap', pageGap);
  }, [pageGap]);

  useEffect(() => {
    localStorage.setItem('reader_dim', String(dim));
    localStorage.setItem('reader_warmth', String(warmth));
  }, [dim, warmth]);

  useEffect(() => {
    localStorage.setItem('reader_prefetch_enabled', String(prefetchEnabled));
  }, [prefetchEnabled]);

  useEffect(() => {
    localStorage.setItem('reader_prefetch_count', String(prefetchCount));
  }, [prefetchCount]);

  // Chapter Menu State
  const [chapterSearchQuery, setChapterSearchQuery] = useState('');
  const [visibleChapterCount, setVisibleChapterCount] = useState(50);
  const [readChapters, setReadChapters] = useState<Set<string>>(new Set());

  // Progress State
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [trackStatus, setTrackStatus] = useState<'idle' | 'synced' | 'error' | 'syncing'>('idle');
  const activeSaveRef = useRef<string | null>(null);

  // Refs
  const listRef = useRef<HTMLDivElement | null>(null);
  const [listOffsetTop, setListOffsetTop] = useState(0);
  const shouldScrollRef = useRef<number | null>(null);
  const lastSeriesIdRef = useRef(readerData.seriesId);
  const activeChapterRef = useRef<HTMLButtonElement | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const loadTokenRef = useRef(0);
  const prefetchedNextRef = useRef<Set<string>>(new Set());
  const prewarmedPagesRef = useRef<Set<string>>(new Set());

  // Calculate Navigation
  const currentChapterIndex = useMemo(() => {
    if (chapterList.length === 0) return -1;

    const byId = chapterList.findIndex((chapter) => chapter.id === readerData.chapterId);
    if (byId >= 0) return byId;

    const decodedCurrentId = decodeChapterId(readerData.chapterId);
    if (decodedCurrentId) {
      const byDecoded = chapterList.findIndex(
        (chapter) => decodeChapterId(chapter.id) === decodedCurrentId,
      );
      if (byDecoded >= 0) return byDecoded;
    }

    const targetNumber = parseChapterNumberValue(readerData.chapterNumber);
    if (targetNumber !== null) {
      const byNumber = chapterList.findIndex((chapter) => {
        const candidate = parseChapterNumberValue(chapter.number);
        return candidate !== null && Math.abs(candidate - targetNumber) < 0.01;
      });
      if (byNumber >= 0) return byNumber;
    }

    return -1;
  }, [chapterList, readerData.chapterId, readerData.chapterNumber]);

  const currentChapter = currentChapterIndex !== -1 ? chapterList[currentChapterIndex] : null;
  const resolvedChapterNumber = Number.isFinite(readerData.chapterNumber)
    ? (readerData.chapterNumber as number)
    : parseChapterNumberValue(currentChapter?.number);
  const currentChapterLabel =
    currentChapter?.number ??
    (readerData.chapterNumber !== undefined ? String(readerData.chapterNumber) : null);
  const activeChapterId = currentChapter?.id || readerData.chapterId;
  const historyKey = readerData.anilistId ?? readerData.seriesId;
  const historyMatch = {
    seriesId: historyKey,
    anilistId: readerData.anilistId,
    providerSeriesId: readerData.providerSeriesId,
    title: resolvedTitle,
  };

  const nextChapter = currentChapterIndex > 0 ? chapterList[currentChapterIndex - 1] : null;
  const prevChapter =
    currentChapterIndex !== -1 && currentChapterIndex < chapterList.length - 1
      ? chapterList[currentChapterIndex + 1]
      : null;

  // Offline chapter match
  const offlineChapter = useMemo(() => {
    if (readerData.downloadId) {
      const byId = downloadedChapters.find((entry) => entry.id === readerData.downloadId);
      if (byId) return byId;
    }
    if (!downloadedChapters.length || !currentChapterLabel) return null;
    const targetNum = parseChapterNumberValue(currentChapterLabel);
    return (
      downloadedChapters.find((entry) => {
        if (entry.chapterNumber === currentChapterLabel) return true;
        const entryNum = parseChapterNumberValue(entry.chapterNumber);
        return targetNum !== null && entryNum !== null && Math.abs(entryNum - targetNum) < 0.01;
      }) ?? null
    );
  }, [downloadedChapters, currentChapterLabel, readerData.downloadId]);
  const offlineChapterRef = useRef<DownloadedChapter | null>(null);
  offlineChapterRef.current = offlineChapter;
  const pdfDownloadId = readerData.downloadId ?? offlineChapter?.id;

  const gapPx = pageGap === '24px' ? 24 : pageGap === '8px' ? 8 : 0;

  const virtualizer = usePageVirtualizer({
    count: pages.length,
    estimateSize: () => ESTIMATED_PAGE_HEIGHT,
    overscan: 3,
    gap: gapPx,
    scrollMargin: listOffsetTop,
  });

  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    const measureOffset = () => {
      const next = node.offsetTop;
      setListOffsetTop((prev) => (prev === next ? prev : next));
    };
    measureOffset();
    window.addEventListener('resize', measureOffset);
    return () => window.removeEventListener('resize', measureOffset);
  }, [isMobileReader, pages.length]);

  const measureElement = virtualizer.measureElement;
  const handlePageMeasured = useCallback(
    (node: HTMLElement | null) => {
      if (node) measureElement(node);
    },
    [measureElement],
  );

  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    setChapterList(getCachedChapters());

    if (readerData.seriesId !== lastSeriesIdRef.current) {
      lastSeriesIdRef.current = readerData.seriesId;
      setResolvedTitle(readerData.seriesTitle);
      setResolvedImage(readerData.seriesImage);
      setResolvedSource(readerData.source);
      setResolvedStatus(readerData.seriesStatus);
      setResolvedProviderMangaId(readerData.providerMangaId);
      setDownloadedChapters([]);
      return;
    }

    if (readerData.seriesTitle) setResolvedTitle(readerData.seriesTitle);
    if (readerData.seriesImage) setResolvedImage(readerData.seriesImage);
    if (readerData.source) setResolvedSource(readerData.source);
    if (readerData.seriesStatus) setResolvedStatus(readerData.seriesStatus);
    if (readerData.providerMangaId) setResolvedProviderMangaId(readerData.providerMangaId);
  }, [
    readerData.seriesId,
    readerData.chapters,
    readerData.seriesTitle,
    readerData.seriesImage,
    readerData.source,
    readerData.seriesStatus,
    readerData.providerMangaId,
  ]);

  // Check offline downloaded chapters if providerMangaId is available
  useEffect(() => {
    if (!resolvedProviderMangaId) return;
    let cancelled = false;
    queryClient
      .fetchQuery({
        queryKey: ['downloaded-chapters', resolvedProviderMangaId],
        queryFn: ({ signal }) => api.listDownloadedChapters(resolvedProviderMangaId, { signal }),
        staleTime: 60 * 1000,
      })
      .then((list) => {
        if (!cancelled) setDownloadedChapters(list);
      })
      .catch(() => {
        // Offline metadata check is optional and should never block reading.
      });
    return () => {
      cancelled = true;
    };
  }, [resolvedProviderMangaId]);

  useEffect(() => {
    if (chapterList.length > 0) return;
    const controller = new AbortController();
    let cancelled = false;

    const loadChapters = async () => {
      try {
        if (readerData.downloadId) {
          if (resolvedProviderMangaId) {
            const localSeries = await api.getDownloadedSeries(resolvedProviderMangaId, {
              signal: controller.signal,
            });
            if (!cancelled && !controller.signal.aborted) {
              const sorted = [...localSeries.chapters].sort((a, b) =>
                a.chapterNumber.localeCompare(b.chapterNumber, undefined, { numeric: true }),
              );
              setChapterList(
                sorted.map((item) => ({
                  id: item.fileName || `download-${item.id}`,
                  number: item.chapterNumber,
                  title: item.chapterTitle || `Chapter ${item.chapterNumber}`,
                  date: '',
                  url: '',
                })),
              );
              setDownloadedChapters(localSeries.chapters);
              setResolvedTitle((prev) => prev || localSeries.title);
              setResolvedImage((prev) => prev || localSeries.image || undefined);
            }
          }
          return;
        }

        let details = null;
        const pSource = readerData.source ?? resolvedSource ?? 'AniList';
        const provider = isProviderSource(pSource) ? pSource : Providers.AsuraScans;
        if (readerData.providerSeriesId) {
          details = await api.getSeriesDetails(readerData.providerSeriesId, provider, {
            signal: controller.signal,
          });
        } else if (readerData.anilistId) {
          details = await api.getMappedProviderDetails(readerData.anilistId, provider, {
            signal: controller.signal,
          });
        } else if (readerData.seriesId) {
          const isAniListId = /^\d+$/.test(readerData.seriesId);
          details = isAniListId
            ? await api.getMappedProviderDetails(readerData.seriesId, provider, {
                signal: controller.signal,
              })
            : await api.getSeriesDetails(readerData.seriesId, provider, {
                signal: controller.signal,
              });
        }

        if (!cancelled && !controller.signal.aborted && details) {
          setChapterList(details.chapters || []);
          setResolvedTitle((prev) => prev || details.title);
          setResolvedImage((prev) => prev || details.image);
          setResolvedSource((prev) => prev || details.source);
          setResolvedStatus((prev) => prev || details.status);
          setResolvedProviderMangaId((prev) => prev || details.providerMangaId);
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        console.warn('Failed to hydrate chapters for reader', e);
      }
    };

    void loadChapters();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    chapterList.length,
    readerData.downloadId,
    readerData.providerSeriesId,
    readerData.anilistId,
    readerData.seriesId,
    readerData.source,
    resolvedProviderMangaId,
    resolvedSource,
  ]);

  const loadChapter = useCallback(
    async (forceRefresh = false) => {
      if (loadAbortRef.current) {
        loadAbortRef.current.abort();
      }
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const token = ++loadTokenRef.current;

      setLoading(true);
      setLoadError(null);
      setIsReadingOffline(false);
      setPages([]);
      setCurrentPage(1);
      setTotalPages(0);
      setTrackStatus('idle');
      activeSaveRef.current = null;
      setControlsVisible(true);
      setChapterListAnchor(null);
      setShowSettings(false);
      shouldScrollRef.current = null;

      const provider = activeProvider ?? Providers.AsuraScans;
      const queryKey = ['chapter-pages', provider, readerData.chapterId] as const;
      const matchedOffline = offlineChapterRef.current;
      const localDownloadId =
        readerData.downloadId ??
        (!forceRefresh && matchedOffline?.hasLocalPages ? matchedOffline.id : undefined);

      try {
        let data: ChapterPage[] = [];
        let loadedOffline = false;

        if (localDownloadId) {
          const offlineKey = ['downloaded-chapter-pages', localDownloadId] as const;
          if (forceRefresh) {
            await queryClient.invalidateQueries({ queryKey: offlineKey });
          }
          controller.signal.addEventListener(
            'abort',
            () => void queryClient.cancelQueries({ queryKey: offlineKey, exact: true }),
            { once: true },
          );
          try {
            const offlineResponse = await queryClient.fetchQuery({
              queryKey: offlineKey,
              queryFn: ({ signal }) => api.getDownloadedChapterPages(localDownloadId, { signal }),
              staleTime: forceRefresh ? 0 : CHAPTER_STALE_TIME_MS,
            });
            if (offlineResponse.pages.length > 0) {
              data = offlineResponse.pages.map((entry) => ({
                page: entry.pageNumber,
                src: entry.url,
              }));
              loadedOffline = true;
            }
          } catch (offlineError) {
            if (
              controller.signal.aborted ||
              (offlineError instanceof Error && offlineError.name === 'AbortError')
            ) {
              throw offlineError;
            }
            if (readerData.downloadId && readerData.chapterId.startsWith('download-')) {
              throw offlineError;
            }
          }
        }

        if (!loadedOffline) {
          if (forceRefresh) {
            await queryClient.invalidateQueries({ queryKey });
          }

          // Leaving the chapter cancels its request. The signal must not be tied to the shared
          // query itself: a second load would join a request the first one is cancelling.
          controller.signal.addEventListener(
            'abort',
            () => void queryClient.cancelQueries({ queryKey, exact: true }),
            { once: true },
          );
          data = await queryClient.fetchQuery({
            queryKey,
            queryFn: ({ signal }) =>
              api.getChapterImages(readerData.chapterId, provider, {
                refresh: forceRefresh,
                signal,
              }),
            staleTime: forceRefresh ? 0 : CHAPTER_STALE_TIME_MS,
          });
        }

        if (loadTokenRef.current !== token || controller.signal.aborted) return;

        // A locked or unreleased chapter comes back empty; say so instead of showing nothing.
        if (data.length === 0) {
          setLoadError({
            ...getProviderErrorInfo(new Error('empty chapter')),
            label: 'This chapter has no pages yet',
            message: `${providerLabel(provider)} may be keeping it for early access.`,
          });
          return;
        }

        setIsReadingOffline(loadedOffline);
        setPages(data);
        setTotalPages(data.length);

        const savedPage = history.getPage(historyKey, readerData.chapterId);
        if (savedPage > 1 && savedPage <= data.length) {
          setCurrentPage(savedPage);
          shouldScrollRef.current = savedPage;
        } else {
          shouldScrollRef.current = 1;
        }

        const readIds = new Set(history.getReadChapters(historyMatch));
        setReadChapters(readIds);
      } catch (e) {
        if (
          loadTokenRef.current !== token ||
          controller.signal.aborted ||
          (e instanceof Error && e.name === 'AbortError')
        ) {
          return;
        }
        console.error(e);
        const errorInfo = getProviderErrorInfo(e);
        setLoadError({
          ...errorInfo,
          message: `${providerLabel(provider)}: ${errorInfo.message}`,
        });
      } finally {
        if (loadTokenRef.current === token && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [activeProvider, historyKey, readerData.chapterId, readerData.downloadId],
  );

  useEffect(() => {
    void loadChapter();
    return () => {
      if (loadAbortRef.current) {
        loadAbortRef.current.abort();
        loadAbortRef.current = null;
      }
    };
  }, [loadChapter]);

  // Restore saved page scroll position via virtualizer
  useEffect(() => {
    if (!loading && pages.length > 0 && shouldScrollRef.current !== null) {
      const pageToScroll = shouldScrollRef.current;
      shouldScrollRef.current = null;
      const targetIndex = Math.max(0, Math.min(pageToScroll - 1, pages.length - 1));
      if (targetIndex === 0) {
        scrollPageTo(0);
      } else {
        requestAnimationFrame(() => {
          try {
            virtualizer.scrollToIndex(targetIndex, { align: 'start' });
          } catch {
            // Safe fallback if virtualizer layout is not yet measured (e.g. jsdom).
          }
        });
      }
    }
  }, [loading, pages, virtualizer]);

  // Derive currentPage from virtualizer visible items
  useEffect(() => {
    if (loading || pages.length === 0 || virtualItems.length === 0) return;
    const viewportMid =
      typeof window !== 'undefined' ? pageScroll() + window.innerHeight * 0.35 : 0;
    const hit =
      virtualItems.find((item) => item.start <= viewportMid && item.end >= viewportMid) ??
      virtualItems[0];
    if (!hit) return;
    const pageObj = pages[hit.index];
    if (pageObj && pageObj.page !== currentPage) {
      setCurrentPage(pageObj.page);
    }
  }, [virtualItems, pages, loading, currentPage]);

  // Pre-warm the next 3 images ahead of currentPage.
  useEffect(() => {
    if (loading || pages.length === 0 || typeof Image === 'undefined') return;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
      ?.saveData;
    if (saveData) return;

    const startIndex = Math.max(0, currentPage);
    const endIndex = Math.min(pages.length, startIndex + 3);
    for (let i = startIndex; i < endIndex; i++) {
      const src = pages[i]?.src;
      if (!src || prewarmedPagesRef.current.has(src)) continue;
      prewarmedPagesRef.current.add(src);
      if (prewarmedPagesRef.current.size > 200) {
        const oldest = prewarmedPagesRef.current.values().next().value;
        if (oldest !== undefined) prewarmedPagesRef.current.delete(oldest);
      }
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
    }
  }, [loading, pages, currentPage]);

  const pendingHistoryRef = useRef<Parameters<typeof history.add>[0] | null>(null);
  const historyTimerRef = useRef<number | null>(null);

  const flushPendingHistory = useCallback(() => {
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current);
      historyTimerRef.current = null;
    }
    const payload = pendingHistoryRef.current;
    if (payload) {
      pendingHistoryRef.current = null;
      history.add(payload);
    }
  }, []);

  const scheduleHistorySave = useCallback(
    (payload: Parameters<typeof history.add>[0], immediate = false) => {
      pendingHistoryRef.current = payload;
      if (immediate) {
        flushPendingHistory();
        return;
      }
      if (historyTimerRef.current !== null) {
        window.clearTimeout(historyTimerRef.current);
      }
      historyTimerRef.current = window.setTimeout(() => {
        historyTimerRef.current = null;
        const latest = pendingHistoryRef.current;
        if (latest) {
          pendingHistoryRef.current = null;
          history.add(latest);
        }
      }, 300);
    },
    [flushPendingHistory],
  );

  useEffect(() => {
    return () => {
      flushPendingHistory();
    };
  }, [readerData.chapterId, flushPendingHistory]);

  // Unified Progress Saving (Local + AniList)
  const flushAniListSync = useCallback(
    (anilistIdStr: string, chapterNum: number) => {
      setTrackStatus('syncing');
      const save = `${anilistIdStr}:${chapterNum}`;
      activeSaveRef.current = save;
      const numericId = parseInt(anilistIdStr, 10);
      // A save can finish after the next chapter opened; its result must not mark that one.
      const report = (status: 'synced' | 'error') => {
        if (activeSaveRef.current === save) setTrackStatus(status);
      };
      void anilistApi
        .updateProgress(numericId, chapterNum, { onlyAdvance: true })
        .then((success) => {
          report(success ? 'synced' : 'error');
          if (success) {
            void queryClient.invalidateQueries({ queryKey: ['library'] });
            void queryClient.invalidateQueries({ queryKey: ['reading-list'] });
            void queryClient.invalidateQueries({ queryKey: ['user-stats'] });
            void queryClient.invalidateQueries({ queryKey: ['anilist-activity'] });
            void queryClient.invalidateQueries({ queryKey: ['anilist-media', anilistIdStr] });
            if (Number.isFinite(numericId)) {
              void queryClient.invalidateQueries({ queryKey: ['anilist-media', numericId] });
            }
          }
        })
        .catch(() => report('error'));
    },
    [],
  );

  const saveProgress = useCallback(
    (forceSync = false) => {
      if (loading && !forceSync) return;

      const chapterLabel =
        currentChapter?.number ??
        (resolvedChapterNumber !== null ? String(resolvedChapterNumber) : null);

      if (resolvedTitle && chapterLabel) {
        scheduleHistorySave(
          {
            seriesId: historyKey,
            anilistId: readerData.anilistId,
            providerSeriesId: readerData.providerSeriesId,
            seriesTitle: resolvedTitle,
            seriesImage: resolvedImage || '',
            chapterId: readerData.chapterId,
            chapterNumber: chapterLabel,
            chapterTitle: currentChapter?.title ?? '',
            source: resolvedSource || Providers.AsuraScans,
            page: currentPage,
          },
          forceSync,
        );

        setReadChapters((prev) => {
          if (!prev.has(readerData.chapterId)) {
            const next = new Set(prev);
            next.add(readerData.chapterId);
            return next;
          }
          return prev;
        });
      }

      // Chapter 0 is a real chapter: many series open with a prologue.
      if (readerData.anilistId && resolvedChapterNumber !== null) {
        const shouldSync = forceSync || (totalPages > 0 && currentPage > totalPages * 0.8);
        if (!shouldSync || trackStatus === 'synced' || trackStatus === 'syncing') return;

        // Sent at once: a delayed save is lost if the reader or the app closes first.
        flushAniListSync(readerData.anilistId, resolvedChapterNumber);
      }
    },
    [
      currentPage,
      totalPages,
      readerData,
      currentChapter,
      resolvedChapterNumber,
      loading,
      trackStatus,
      resolvedTitle,
      resolvedImage,
      resolvedSource,
      historyKey,
      flushAniListSync,
      scheduleHistorySave,
    ],
  );

  const isNearChapterBottom = useCallback(() => {
    if (typeof window === 'undefined') return false;
    const scroller = pageScroller();
    const scrollTop = scroller ? scroller.scrollTop : window.scrollY;
    const viewportHeight = scroller ? scroller.clientHeight : window.innerHeight;
    const scrollHeight = scroller
      ? scroller.scrollHeight
      : document.documentElement.scrollHeight;
    return scrollHeight > 0 && scrollTop + viewportHeight >= scrollHeight - 80;
  }, []);

  useEffect(() => {
    saveProgress(false);
  }, [currentPage, saveProgress]);

  useEffect(() => {
    if (!loading && pages.length > 0 && isNearChapterBottom()) {
      saveProgress(true);
    }
  }, [loading, pages.length, isNearChapterBottom, saveProgress]);

  const handleBackPress = useCallback(() => {
    const reachedEnd =
      (totalPages > 0 && currentPage >= Math.max(1, totalPages - 1)) || isNearChapterBottom();
    saveProgress(reachedEnd);
    flushPendingHistory();
    onBack();
  }, [currentPage, flushPendingHistory, isNearChapterBottom, onBack, saveProgress, totalPages]);

  // How long this chapter was actually on screen, for the reading statistics.
  useEffect(() => {
    const chapterId = readerData.chapterId;
    let since = document.hidden ? 0 : Date.now();
    let seconds = 0;
    const pause = () => {
      if (since) seconds += (Date.now() - since) / 1000;
      since = 0;
    };
    const onVisibility = () => {
      if (document.hidden) pause();
      else since = Date.now();
    };
    const flush = () => {
      pause();
      // A window left open on one chapter is not an hour of reading.
      readingLog.addTime(chapterId, Math.min(seconds, 45 * 60));
      seconds = 0;
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [readerData.chapterId]);

  // Lightweight next-chapter query prefetch (NO heavy PDF download queueing)
  useEffect(() => {
    if (!prefetchEnabled || loading || !nextChapter) return;
    if (totalPages > 0 && currentPage < Math.ceil(totalPages * 0.5)) return;
    const provider = activeProvider ?? Providers.AsuraScans;
    const prefetchKey = `${provider}:${nextChapter.id}`;
    if (prefetchedNextRef.current.has(prefetchKey)) return;
    prefetchedNextRef.current.add(prefetchKey);

    void queryClient
      .fetchQuery({
        queryKey: ['chapter-pages', provider, nextChapter.id],
        queryFn: ({ signal }) => api.getChapterImages(nextChapter.id, provider, { signal }),
        staleTime: CHAPTER_STALE_TIME_MS,
      })
      .then((nextPages) => {
        if (typeof Image === 'undefined') return;
        nextPages.slice(0, 2).forEach((p) => {
          const img = new Image();
          img.src = p.src;
        });
      })
      .catch(() => {
        prefetchedNextRef.current.delete(prefetchKey);
      });
  }, [prefetchEnabled, loading, nextChapter, totalPages, currentPage, activeProvider]);

  const handleNavigateChapter = useCallback(
    (chapter: Chapter) => {
      const chapterNum = parseFloat(chapter.number.replace(/[^0-9.]/g, ''));
      // Moving on to a later chapter counts this one as read; going back or elsewhere does not.
      const movingOn =
        resolvedChapterNumber !== null
          ? chapterNum > resolvedChapterNumber
          : chapterNum > Number(readerData.chapterNumber);
      saveProgress(movingOn);
      flushPendingHistory();

      const matchedOfflineChapter = downloadedChapters.find((entry) => {
        if (entry.chapterNumber === chapter.number) return true;
        const entryNum = parseChapterNumberValue(entry.chapterNumber);
        return Number.isFinite(chapterNum) && entryNum !== null && Math.abs(entryNum - chapterNum) < 0.01;
      });

      setChapterListAnchor(null);
      onNavigate(
        'reader',
        {
          ...readerData,
          chapters: chapterList,
          seriesTitle: resolvedTitle ?? readerData.seriesTitle,
          seriesImage: resolvedImage ?? readerData.seriesImage,
          source: resolvedSource ?? readerData.source,
          seriesStatus: resolvedStatus ?? readerData.seriesStatus,
          providerMangaId: resolvedProviderMangaId ?? readerData.providerMangaId,
          downloadId: matchedOfflineChapter?.id,
          chapterId: chapter.id,
          chapterNumber: !isNaN(chapterNum) ? chapterNum : undefined,
        },
        { replace: true },
      );
    },
    [
      chapterList,
      downloadedChapters,
      flushPendingHistory,
      onNavigate,
      readerData,
      resolvedChapterNumber,
      resolvedImage,
      resolvedProviderMangaId,
      resolvedSource,
      resolvedStatus,
      resolvedTitle,
      saveProgress,
    ],
  );

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (e.key.toLowerCase() === 'n' && nextChapter) {
        handleNavigateChapter(nextChapter);
      }
      if (e.key.toLowerCase() === 'p' && prevChapter) {
        handleNavigateChapter(prevChapter);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [nextChapter, prevChapter, handleNavigateChapter]);

  // Reset chapter menu state when opened
  useEffect(() => {
    if (showChapterList) {
      setChapterSearchQuery('');
      setShowSettings(false);
    }
  }, [showChapterList]);

  useEffect(() => {
    if (!showChapterList) return;
    const timeout = window.setTimeout(() => {
      activeChapterRef.current?.scrollIntoView({ block: 'center' });
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [showChapterList, visibleChapterCount, currentChapterIndex]);

  const [mobileScrolledPastHeader, setMobileScrolledPastHeader] = useState(false);

  const scrollStateRef = useRef({
    isMobileReader,
    canCheckBottom: false,
    isNearChapterBottom,
    saveProgress,
  });
  scrollStateRef.current = {
    isMobileReader,
    canCheckBottom: !loading && pages.length > 0,
    isNearChapterBottom,
    saveProgress,
  };

  // Single rAF-throttled page scroll listener for mobile back pill, desktop HUD, and bottom sync.
  useEffect(() => {
    if (!isMobileReader) {
      setMobileScrolledPastHeader(false);
    }
    let rafId = 0;
    const processScroll = () => {
      const {
        isMobileReader: mobile,
        canCheckBottom,
        isNearChapterBottom: nearBottom,
        saveProgress: save,
      } = scrollStateRef.current;

      const currentScrollY = pageScroll();

      if (mobile) {
        const passed = currentScrollY > 120;
        setMobileScrolledPastHeader((prev) => (prev === passed ? prev : passed));
      }
      {
        const lastY = lastScrollY.current;
        lastScrollY.current = currentScrollY;
        if (Math.abs(currentScrollY - lastY) >= 10) {
          if (currentScrollY > lastY) {
            setControlsVisible(false);
            setChapterListAnchor(null);
            setShowSettings(false);
          } else {
            setControlsVisible(true);
          }
        }
      }

      if (canCheckBottom && nearBottom()) {
        save(true);
      }
    };

    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        processScroll();
      });
    };

    processScroll();
    const unsubscribe = onPageScroll(onScroll);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      unsubscribe();
    };
  }, [isMobileReader]);

  const toggleControls = () => {
    // On a phone, a tap beside an open panel only closes it.
    if (isMobileReader && (showSettings || showChapterList)) {
      setShowSettings(false);
      setChapterListAnchor(null);
      return;
    }
    setControlsVisible((prev) => {
      const next = !prev;
      if (next) {
        setChapterListAnchor(null);
        setShowSettings(false);
      }
      return next;
    });
  };

  const toggleChapterList = (anchor: 'top' | 'bottom' | 'dock') => {
    setChapterListAnchor((prev) => (prev === anchor ? null : anchor));
    setShowSettings(false);
  };

  const filteredChapters = useMemo(() => {
    if (!chapterSearchQuery) return chapterList;
    const lowerQuery = chapterSearchQuery.toLowerCase();
    const filtered = chapterList.filter(
      (ch) =>
        ch.number.toLowerCase().includes(lowerQuery) ||
        ch.title.toLowerCase().includes(lowerQuery),
    );
    const queryNum = parseFloat(chapterSearchQuery);
    return filtered.sort((a, b) => {
      if (a.number === chapterSearchQuery) return -1;
      if (b.number === chapterSearchQuery) return 1;

      const aNum = parseFloat(a.number);
      const bNum = parseFloat(b.number);

      if (!isNaN(queryNum) && !isNaN(aNum) && !isNaN(bNum)) {
        const distA = Math.abs(aNum - queryNum);
        const distB = Math.abs(bNum - queryNum);
        if (distA !== distB) return distA - distB;
      }
      return 0;
    });
  }, [chapterList, chapterSearchQuery]);

  const chaptersToRender = filteredChapters.slice(0, visibleChapterCount);

  useEffect(() => {
    if (!showChapterList) return;
    if (chapterSearchQuery) {
      setVisibleChapterCount(Math.max(1, filteredChapters.length));
      return;
    }
    const baseCount = isMobileReader ? 24 : 50;
    const buffer = isMobileReader ? 6 : 10;
    setVisibleChapterCount(Math.max(baseCount, currentChapterIndex + buffer));
  }, [
    chapterSearchQuery,
    currentChapterIndex,
    filteredChapters.length,
    isMobileReader,
    showChapterList,
  ]);

  const handleChapterListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    if (scrollHeight - scrollTop - clientHeight < 200) {
      if (visibleChapterCount < filteredChapters.length) {
        setVisibleChapterCount((prev) => prev + 50);
      }
    }
  };

  const openOfflinePdf = async () => {
    if (!pdfDownloadId) return;
    try {
      const { ticket } = await api.createDownloadTicket(pdfDownloadId);
      await openExternal(api.buildDownloadFileUrl(pdfDownloadId, ticket, { download: true }));
    } catch (error) {
      console.warn('Failed to open offline PDF', error);
    }
  };

  const topHeaderContent = (
    <div className="max-w-4xl mx-auto flex items-center justify-between relative">
      <button
        onClick={handleBackPress}
        className="flex min-h-[2.75rem] items-center gap-1 rounded-xl py-1 pl-1.5 pr-3 text-white transition-colors hover:bg-white/5 md:min-h-0 md:gap-2 md:px-2 md:text-gray-300 md:hover:text-white"
      >
        <ChevronLeft className="h-6 w-6 md:h-5 md:w-5" />
        <span className="font-medium">Back</span>
      </button>

      <div className="flex flex-col items-center absolute left-1/2 -translate-x-1/2 pointer-events-none">
        <div className="text-sm font-bold text-white max-w-[120px] sm:max-w-xs truncate">
          {currentChapterLabel ? `Chapter ${currentChapterLabel}` : ''}
        </div>
        <div className="text-xs text-gray-400">
          Page {currentPage}/{totalPages}
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2">
        {isReadingOffline && (
          <span className="inline-flex items-center rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 whitespace-nowrap">
            Offline
          </span>
        )}
        {pdfDownloadId && (
          <button
            type="button"
            onClick={() => void openOfflinePdf()}
            className="inline-flex items-center gap-1 rounded-full bg-primary/15 border border-primary/30 px-2.5 py-1 text-[10px] font-semibold text-primary hover:bg-primary/25 transition whitespace-nowrap"
            title="Save downloaded offline PDF"
          >
            Save PDF
          </button>
        )}

        {trackStatus === 'syncing' && (
          <span className="inline-flex items-center rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] text-blue-300 font-medium tracking-wide animate-pulse whitespace-nowrap">
            {anilistApi.token ? 'Syncing...' : 'Saving...'}
          </span>
        )}
        {trackStatus === 'synced' && (
          <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300 font-medium tracking-wide whitespace-nowrap">
            {anilistApi.token ? 'Synced' : 'Saved'}
          </span>
        )}
        {trackStatus === 'error' && (
          <span className="inline-flex items-center rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] text-red-300 font-medium tracking-wide whitespace-nowrap">
            {anilistApi.token ? 'Sync Fail' : 'Not saved'}
          </span>
        )}

        {/* Settings Toggle */}
        <div className="relative">
          <button
            onClick={() => {
              setShowSettings(!showSettings);
              setChapterListAnchor(null);
            }}
            aria-label="Reading settings"
            aria-expanded={showSettings}
            className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors md:h-9 md:w-9 ${
              showSettings
                ? 'bg-white/10 text-white'
                : 'text-gray-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <GearIcon className="w-5 h-5" />
          </button>

          {showSettings && (
            <div className="glass-popover absolute right-0 top-full mt-3 w-72 p-4 animate-fade-in flex flex-col gap-4 z-50">
              <ComfortSlider label="Dim" value={dim} max={DIM_MAX} onChange={setDim} />
              <ComfortSlider label="Warmth" value={warmth} max={WARMTH_MAX} onChange={setWarmth} />
              <div>
                <label className="text-xs font-semibold text-gray-400 mb-2 block">
                  Image Width
                </label>
                <div className="segmented flex w-full">
                  {MAX_WIDTH_OPTIONS.map((w) => (
                    <button
                      key={w}
                      onClick={() => setMaxWidth(w)}
                      className={`segment flex-1 justify-center h-8 ${
                        maxWidth === w
                          ? 'bg-white/15 text-white'
                          : ''
                      }`}
                    >
                      {w === '100%' ? 'Full' : w}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-xs font-semibold text-gray-400 mb-2 block">
                  Page Gap
                </label>
                <div className="segmented flex w-full">
                  {PAGE_GAP_OPTIONS.map((g) => (
                    <button
                      key={g}
                      onClick={() => setPageGap(g)}
                      className={`segment flex-1 justify-center h-8 ${
                        pageGap === g
                          ? 'bg-white/15 text-white'
                          : ''
                      }`}
                    >
                      {g === '0px' ? 'None' : g === '8px' ? 'S' : 'L'}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-xs font-semibold text-gray-400 mb-2 block">
                  Smart Prefetch
                </label>
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => setPrefetchEnabled((prev) => !prev)}
                    className={`btn min-h-0 h-10 px-3 text-xs ${
                      prefetchEnabled
                        ? 'btn-primary'
                        : 'btn-quiet'
                    }`}
                  >
                    {prefetchEnabled ? 'On' : 'Off'}
                  </button>
                  <div className="segmented flex w-full flex-1">
                    {[1, 2, 3, 5].map((count) => (
                      <button
                        key={count}
                        onClick={() => setPrefetchCount(count)}
                        className={`segment flex-1 justify-center h-8 ${
                          prefetchCount === count
                            ? 'bg-white/15 text-white'
                            : ''
                        }`}
                      >
                        {count}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="mt-2 text-[10px] text-gray-500">
                  Prefetches the next chapter pages lightly while you read.
                </p>
              </div>
              <div className="pt-2 border-t border-white/5 text-[10px] text-gray-500 text-center">
                Keys: N next chapter · P previous
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const renderChapterNav = (placement: 'top' | 'bottom', variant: 'fixed' | 'inline' | 'dock') => {
    const isFixed = variant === 'fixed';
    const isDock = variant === 'dock';
    const isTop = placement === 'top';
    const anchor = isDock ? 'dock' : placement;
    const isListOpen = chapterListAnchor === anchor;
    const wrapperClass = isDock
      ? 'reader-dock-nav dock-glass'
      : isFixed
      ? `reader-hud fixed bottom-3 left-1/2 z-50 w-[min(32rem,calc(100%-1.5rem))] -translate-x-1/2 glass-surface rounded-[26px] px-3 py-2.5 transition-[transform,opacity,visibility] ${
          controlsVisible
            ? 'duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] translate-y-0 opacity-100 visible'
            : 'duration-150 ease-in translate-y-[140%] opacity-0 invisible pointer-events-none'
        }`
      : `w-full bg-surface ${isTop ? 'border-b' : 'border-t'} border-white/10 px-4 py-4`;
    const wrapperStyle = !isDesktop && !isDock
      ? isFixed
        ? {
            paddingBottom: 'calc(var(--safe-bottom) + 0.5rem)',
            paddingLeft: 'var(--safe-left)',
            paddingRight: 'var(--safe-right)',
          }
        : {
            paddingLeft: 'max(var(--safe-left), 0.75rem)',
            paddingRight: 'max(var(--safe-right), 0.75rem)',
            ...(isTop ? {} : { paddingBottom: 'calc(var(--safe-bottom) + 0.5rem)' }),
          }
      : undefined;
    const popupX = isDock ? 0 : '-50%';
    const popupOffset = isTop ? -10 : 10;
    const popupPosition = isTop ? 'top-full mt-4' : 'bottom-full mb-4';

    return (
      <div className={wrapperClass} style={wrapperStyle} onClick={(e) => e.stopPropagation()}>
        <div className={`mx-auto flex max-w-2xl items-center justify-between ${isDock ? 'h-full gap-1 px-1.5' : 'gap-4'}`}>
          <button
            onClick={() => prevChapter && handleNavigateChapter(prevChapter)}
            disabled={!prevChapter}
            aria-label="Previous chapter"
            className={`btn h-11 w-11 flex-none px-0 disabled:opacity-30 ${isDock ? 'rounded-full' : 'btn-quiet'}`}
          >
            <ChevronLeft className="w-6 h-6" />
          </button>

          <div className={isDock ? 'min-w-0 flex-1' : 'relative max-w-xs flex-1'}>
            <div aria-hidden className={`${isDock ? 'mx-2 mb-0.5' : 'mb-2'} h-1 overflow-hidden rounded-full bg-white/10`}>
              <div
                className="h-full w-full rounded-full bg-primary transition-transform duration-200"
                style={{
                  transform: `scaleX(${totalPages ? currentPage / totalPages : 0})`,
                  transformOrigin: 'left',
                }}
              />
            </div>
            <button
              onClick={() => toggleChapterList(anchor)}
              aria-expanded={isListOpen}
              className={isDock ? 'btn min-h-0 h-10 w-full px-1' : 'btn btn-quiet w-full'}
            >
              <span className="truncate max-w-[150px] sm:max-w-[200px]">
                {currentChapterLabel ? `Chapter ${currentChapterLabel}` : 'Select Chapter'}
              </span>
              <ChevronDown
                className={`w-4 h-4 transition-transform duration-300 ${
                  isListOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            <AnimatePresence>
              {showChapterList && isListOpen && (
                <m.div
                  initial={{ opacity: 0, y: popupOffset, x: popupX }}
                  animate={{ opacity: 1, y: 0, x: popupX }}
                  exit={{ opacity: 0, y: popupOffset, x: popupX }}
                  transition={{ duration: 0.2 }}
                  className={`absolute ${popupPosition} ${isDock ? 'right-0 w-72 max-w-[calc(100vw-1.5rem)]' : 'left-1/2 w-64 xs:w-72'} max-h-[45vh] sm:max-h-[60vh] flex flex-col glass-popover z-50 overflow-hidden`}
                >
                  <div className="p-3 border-b border-white/10 z-20">
                    <div className="relative group">
                      <div className="absolute inset-y-0 left-3 flex items-center pointer-events-none text-gray-500">
                        <SearchIcon className="w-3.5 h-3.5" />
                      </div>
                      <input
                        autoFocus={!isMobileReader}
                        type="text"
                        placeholder="Search chapter..."
                        className="field w-full pl-9 text-[16px] sm:text-xs placeholder-gray-500"
                        value={chapterSearchQuery}
                        onChange={(e) => setChapterSearchQuery(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        inputMode="search"
                        autoCorrect="off"
                        spellCheck={false}
                      />
                    </div>
                  </div>

                  <div className="overflow-y-auto flex-1 min-h-0" onScroll={handleChapterListScroll}>
                    <div className="py-1">
                      {chaptersToRender.length > 0 ? (
                        chaptersToRender.map((ch) => {
                          const isRead = readChapters.has(ch.id);
                          const isCurrent = ch.id === activeChapterId;
                          return (
                            <button
                              key={ch.id}
                              ref={isCurrent ? activeChapterRef : undefined}
                              onClick={() => handleNavigateChapter(ch)}
                              className={`w-full text-left px-4 py-3 text-sm hover:bg-white/5 transition-colors border-l-2 ${
                                isCurrent
                                  ? 'border-primary text-primary bg-primary/10 font-semibold'
                                  : 'border-transparent text-gray-300'
                              }`}
                            >
                              <div className="flex justify-between items-baseline">
                                <span className={isRead ? 'opacity-50' : ''}>
                                  Chapter {ch.number}
                                  {isCurrent && (
                                    <span className="ml-2 text-[9px] uppercase tracking-wider text-primary">
                                      Current
                                    </span>
                                  )}
                                  {isRead && (
                                    <span className="ml-2 text-[9px] uppercase tracking-wider text-gray-500">
                                      Read
                                    </span>
                                  )}
                                </span>
                                <span className="text-[10px] text-gray-600 ml-2">{ch.date}</span>
                              </div>
                            </button>
                          );
                        })
                      ) : (
                        <div className="py-6 text-center text-gray-500 text-sm">
                          No chapters found.
                        </div>
                      )}
                    </div>
                  </div>
                </m.div>
              )}
            </AnimatePresence>
          </div>

          <button
            onClick={() => nextChapter && handleNavigateChapter(nextChapter)}
            disabled={!nextChapter}
            aria-label="Next chapter"
            className={`btn h-11 w-11 flex-none px-0 disabled:opacity-30 ${isDock ? 'rounded-full' : 'btn-quiet'}`}
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="min-h-[100dvh] min-h-app bg-background flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-gray-400" role="status">
          <span className="spinner" aria-hidden />
          Loading chapter…
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="min-h-[100dvh] min-h-app bg-background flex items-center justify-center px-6">
        <div className="card max-w-xl w-full p-6 text-center">
          <div className="text-sm font-medium text-gray-400">
            Chapter load failed
          </div>
          <div className="mt-3 text-xl font-bold text-white">{loadError.label}</div>
          <p className="mt-3 text-sm text-gray-300">{loadError.message}</p>
          <p className="mt-2 text-xs text-gray-500">
            If the provider is busy or blocked, wait a moment and try again.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            {pdfDownloadId && (
              <button
                type="button"
                onClick={() => void openOfflinePdf()}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-500"
              >
                Save PDF
              </button>
            )}
            <button
              onClick={() => void loadChapter(true)}
              className="btn btn-primary"
            >
              Retry
            </button>
            <button
              onClick={handleBackPress}
              className="btn btn-quiet"
            >
              Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Fallback for jsdom / zero-height initial measurement so first 3 pages always render eagerly.
  const renderedItems =
    virtualItems.length > 0
      ? virtualItems
      : pages.slice(0, Math.min(3, pages.length)).map((_, index) => ({
          key: index,
          index,
          start: index * (ESTIMATED_PAGE_HEIGHT + gapPx),
          end: index * (ESTIMATED_PAGE_HEIGHT + gapPx) + ESTIMATED_PAGE_HEIGHT,
          size: ESTIMATED_PAGE_HEIGHT,
          lane: 0,
        }));

  return (
    <div className="min-h-[100dvh] min-h-app bg-[#08080a] flex flex-col items-center relative">
      {/* Above the pages, below the controls; never takes clicks. */}
      {warmth > 0 && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-30 bg-[#ff9a3c] mix-blend-multiply"
          style={{ opacity: warmth / 100 }}
        />
      )}
      {dim > 0 && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-30 bg-[#000]"
          style={{ opacity: dim / 100 }}
        />
      )}
      {!isDesktop && !isMobileReader && (
        <>
          <div
            className={`fixed top-0 left-0 right-0 z-40 bg-background transition-opacity duration-300 pointer-events-none ${
              controlsVisible ? 'opacity-100' : 'opacity-0'
            }`}
            style={{ height: controlsVisible ? 'var(--safe-top)' : '0px' }}
          />
          <div
            className={`fixed bottom-0 left-0 right-0 z-40 bg-background transition-opacity duration-300 pointer-events-none ${
              controlsVisible ? 'opacity-100' : 'opacity-0'
            }`}
            style={{ height: controlsVisible ? 'var(--safe-bottom)' : '0px' }}
          />
        </>
      )}

      {!isMobileReader && (
        <div
          className={`fixed ${
            isDesktop ? 'top-11' : 'top-2'
          } left-1/2 z-50 w-[min(56rem,calc(100%-1.5rem))] -translate-x-1/2 px-3 py-2 reader-hud transition-[transform,opacity,visibility] glass-surface rounded-[22px] ${
            controlsVisible
              ? 'duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] translate-y-0 opacity-100 visible'
              : 'duration-150 ease-in -translate-y-[140%] opacity-0 invisible pointer-events-none'
          }`}
          style={
            isDesktop
              ? undefined
              : {
                  paddingTop: 'calc(var(--safe-top) + 0.5rem)',
                  paddingLeft: 'var(--safe-left)',
                  paddingRight: 'var(--safe-right)',
                }
          }
          onClick={(e) => e.stopPropagation()}
        >
          {topHeaderContent}
        </div>
      )}

      {!isMobileReader && renderChapterNav('bottom', 'fixed')}

      {/* Where the dock is on every other phone page. While reading down, only Back is left. */}
      {isMobileReader && mobileScrolledPastHeader && (
        <div
          className="phone-dock reader-dock fixed z-50"
          data-open={controlsVisible || chapterListAnchor === 'dock'}
          onClick={(event) => event.stopPropagation()}
        >
          <button type="button" aria-label="Back" onClick={handleBackPress} className="dock-glass dock-back">
            <ChevronLeft className="h-6 w-6 flex-none" />
            <span>Back</span>
          </button>
          {renderChapterNav('bottom', 'dock')}
        </div>
      )}

      {/* Stays when the bars are hidden. */}
      {!isMobileReader && !controlsVisible && (
        <button
          type="button"
          aria-label="Back"
          title="Back (Alt + Left)"
          onClick={(event) => {
            event.stopPropagation();
            handleBackPress();
          }}
          className={`fixed left-3 z-50 flex h-10 w-10 items-center justify-center rounded-full border border-[#ffffff1f] bg-[#08080ab3] text-[#f3f0eb] opacity-60 hover:opacity-100 ${
            isDesktop ? 'top-11' : 'top-3'
          }`}
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
      )}

      <div
        className="w-full min-h-[100dvh] min-h-app flex flex-col items-center"
        onClick={toggleControls}
      >
        {isMobileReader && (
          <div className="w-full">
            <div
              className="w-full bg-surface border-b border-white/10 px-4 py-3"
              style={{
                paddingTop: 'calc(var(--safe-top) + 0.5rem)',
                paddingLeft: 'max(var(--safe-left), 0.5rem)',
                paddingRight: 'max(var(--safe-right), 0.5rem)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {topHeaderContent}
            </div>
            {renderChapterNav('top', 'inline')}
          </div>
        )}

        <div
          ref={listRef}
          className="w-full relative"
          style={{
            maxWidth: isMobileReader
              ? '100%'
              : maxWidth === '100%'
                ? '100%'
                : maxWidth === '75%'
                  ? '1000px'
                  : '700px',
            height: `${virtualizer.getTotalSize()}px`,
          }}
        >
          {renderedItems.map((virtualItem) => {
            const page = pages[virtualItem.index];
            if (!page) return null;
            return (
              <div
                key={virtualItem.key}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${virtualItem.start - virtualizer.options.scrollMargin}px)`,
                }}
              >
                <ReaderPageItem
                  page={page}
                  index={virtualItem.index}
                  dataIndex={virtualItem.index}
                  measureRef={measureElement}
                  onMeasured={handlePageMeasured}
                />
              </div>
            );
          })}
        </div>

        {isMobileReader && renderChapterNav('bottom', 'inline')}

        <div className="w-full px-4 pt-12 pb-32 flex flex-col items-center gap-6 text-center">
          <h3 className="text-white font-medium text-lg">
            {nextChapter ? 'Continue to next chapter?' : 'You have reached the latest chapter.'}
          </h3>

          <div className="flex gap-4">
            {prevChapter && (
              <button
                onClick={() => handleNavigateChapter(prevChapter)}
                className="btn btn-quiet"
              >
                Previous Chapter
              </button>
            )}

            {nextChapter ? (
              <button
                onClick={() => handleNavigateChapter(nextChapter)}
                className="btn btn-primary"
              >
                Next Chapter
              </button>
            ) : (
              <button
                onClick={handleBackPress}
                className="btn btn-quiet"
              >
                Return to Series
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Reader;

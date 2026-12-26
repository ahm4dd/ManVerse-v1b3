import { rememberCover } from '../lib/cover-travel';
import { startAniListSignIn } from '../lib/connect';
import { buildRedirectUri, normalizeRedirectUriForCompare } from '../lib/anilist-redirect';
import { getApiUrl } from '../lib/api-client';
import { desktopApi } from '../lib/desktop';
import { openExternal } from '../lib/external';
import { useDownloadQueue } from '../hooks/useDownloadQueue';
import React, { useState, useMemo, useDeferredValue } from 'react';
import DOMPurify from 'dompurify';
import logoUrl from '../assets/logo.png';
import { anilistApi } from '../lib/anilist';
import { api, type DownloadedChapter, type DownloadedSeries } from '../lib/api';
import { SearchIcon, StarIcon, FilterIcon, ChevronLeft } from '../components/Icons';
import EditEntryModal from '../components/EditEntryModal';
import SearchFilters, { FilterState } from '../components/SearchFilters';
import LiquidPill from '../components/LiquidPill';
import { AnimatePresence } from 'framer-motion';
import type { View } from '../lib/navigation';
import { allProviderOptions, providerShortLabel, type ProviderType, type Source } from '../lib/providers';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Overview from './library/Overview';
import SavedHere from './library/SavedHere';
import Stats from './library/Stats';
import type {
  ActivityFeedItem,
  LibraryCollection,
  LibraryEntry,
  LibraryStats,
  UserStatsResponse,
} from './library/types';

interface LibraryProps {
  onNavigate: (view: View, data?: unknown) => void;
  user: LibraryUser | null;
}

type LibraryUser = {
  id?: number;
  name?: string;
  about?: string | null;
  bannerImage?: string | null;
  avatar?: {
    large?: string | null;
  };
};

type LibraryMedia = LibraryEntry['media'];

type ListFilter = 'Reading' | 'Planning' | 'Completed' | 'Paused' | 'Dropped';
type ActiveTab = 'Overview' | 'Manga List' | 'Stats' | 'Downloads';
const LIST_FILTERS: ListFilter[] = ['Reading', 'Planning', 'Completed', 'Paused', 'Dropped'];
const NAV_TABS: ActiveTab[] = ['Overview', 'Manga List', 'Stats', 'Downloads'];

type DesktopDownloadsBridge = typeof desktopApi & {
  openDownloadsFolder?: () => Promise<void>;
  revealDownloadFile?: (pathOrId: string | number) => Promise<void>;
};

function formatTimeAgo(timestamp?: number | null): string {
  if (!timestamp) return 'Unknown';
  const seconds = Math.floor(Date.now() / 1000) - timestamp;
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks === 1) return 'last week';
  if (days < 30) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(months / 12);
  return `${years}y ago`;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function buildStatsFromEntries(entries: LibraryEntry[]): LibraryStats {
  const scores: number[] = [];
  const genres = new Map<string, { count: number; scoreTotal: number; scoreCount: number; chaptersRead: number }>();
  const statuses = new Map<
    string,
    { count: number; scoreTotal: number; scoreCount: number; chaptersRead: number }
  >();
  const formats = new Map<string, number>();
  const countries = new Map<string, number>();

  let chaptersRead = 0;
  let volumesRead = 0;

  for (const entry of entries) {
    const media = entry.media;
    if (!media) continue;
    const score = entry.score || null; // 0 means not rated, as on AniList
    const progress = entry.progress ?? 0;
    const progressVolumes = entry.progressVolumes ?? 0;
    chaptersRead += progress;
    volumesRead += progressVolumes;

    if (typeof score === 'number') {
      scores.push(score);
    }

    const status = entry.status ?? 'UNKNOWN';
    const statusBucket = statuses.get(status) ?? {
      count: 0,
      scoreTotal: 0,
      scoreCount: 0,
      chaptersRead: 0,
    };
    statusBucket.count += 1;
    statusBucket.chaptersRead += progress;
    if (typeof score === 'number') {
      statusBucket.scoreTotal += score;
      statusBucket.scoreCount += 1;
    }
    statuses.set(status, statusBucket);

    const genreList = media.genres ?? [];
    for (const genre of genreList) {
      const bucket = genres.get(genre) ?? {
        count: 0,
        scoreTotal: 0,
        scoreCount: 0,
        chaptersRead: 0,
      };
      bucket.count += 1;
      bucket.chaptersRead += progress;
      if (typeof score === 'number') {
        bucket.scoreTotal += score;
        bucket.scoreCount += 1;
      }
      genres.set(genre, bucket);
    }

    if (media.format) {
      formats.set(media.format, (formats.get(media.format) ?? 0) + 1);
    }
    if (media.countryOfOrigin) {
      countries.set(media.countryOfOrigin, (countries.get(media.countryOfOrigin) ?? 0) + 1);
    }
  }

  const meanScore =
    scores.length > 0 ? scores.reduce((acc, value) => acc + value, 0) / scores.length : null;
  const standardDeviation =
    scores.length > 1
      ? Math.sqrt(
          scores.reduce((sum, value) => sum + Math.pow(value - (meanScore ?? 0), 2), 0) /
            scores.length,
        )
      : null;

  return {
    count: entries.length,
    chaptersRead,
    volumesRead,
    meanScore,
    standardDeviation,
    minutesRead: chaptersRead * 5,
    genres: Array.from(genres.entries()).map(([genre, bucket]) => ({
      genre,
      count: bucket.count,
      meanScore: bucket.scoreCount ? bucket.scoreTotal / bucket.scoreCount : null,
      minutesRead: bucket.chaptersRead * 5,
      chaptersRead: bucket.chaptersRead,
    })),
    statuses: Array.from(statuses.entries()).map(([status, bucket]) => ({
      status,
      count: bucket.count,
      meanScore: bucket.scoreCount ? bucket.scoreTotal / bucket.scoreCount : null,
      chaptersRead: bucket.chaptersRead,
    })),
    formats: Array.from(formats.entries()).map(([format, count]) => ({ format, count })),
    countries: Array.from(countries.entries()).map(([country, count]) => ({ country, count })),
  };
}

const Library: React.FC<LibraryProps> = ({ onNavigate, user }) => {
  const queryClient = useQueryClient();
  const userId = user?.id ?? 0;
  const libraryKey = ['library', userId];
  // Without an account this is the library kept on this device. While an account is still
  // being loaded it is neither, so nothing is fetched yet.
  const signingIn = !user && Boolean(anilistApi.token);
  // Cached, so coming back to this page shows it at once and refreshes behind the scenes.
  const cached = { enabled: !signingIn, staleTime: 60_000, refetchOnMount: true as const };
  const library = useQuery({
    ...cached,
    queryKey: libraryKey,
    queryFn: async ({ signal }) =>
      (await anilistApi.getFullUserLibrary(userId, { signal })) as LibraryCollection,
  });
  const statsQuery = useQuery({
    ...cached,
    queryKey: ['user-stats', userId],
    queryFn: async ({ signal }) => (await anilistApi.getUserStats(userId, { signal })) as UserStatsResponse,
  });
  const activityQuery = useQuery({
    ...cached,
    enabled: Boolean(user),
    queryKey: ['anilist-activity', userId],
    queryFn: async ({ signal }) =>
      ((await anilistApi.getUserActivity(userId, { signal })) as ActivityFeedItem[]) ?? [],
  });
  const fullLibrary = library.data ?? null;
  const userActivity = activityQuery.data ?? [];
  const loading = library.isPending;

  // Tabs
  const [activeTab, setActiveTab] = useState<ActiveTab>('Overview');
  const [listFilter, setListFilter] = useState<ListFilter>('Reading'); // For Manga List tab

  const [selectedDownloadedSeriesId, setSelectedDownloadedSeriesId] = useState<number | null>(null);
  const [confirmDeleteChapterId, setConfirmDeleteChapterId] = useState<number | null>(null);
  const [confirmDeleteSeriesId, setConfirmDeleteSeriesId] = useState<number | null>(null);
  const [downloadActionBusyId, setDownloadActionBusyId] = useState<string | null>(null);
  const [downloadActionError, setDownloadActionError] = useState<string | null>(null);
  
  // Edit Modal State
  const [editingEntry, setEditingEntry] = useState<{ entry: LibraryEntry; media: LibraryMedia } | null>(null);
  const [localProgress, setLocalProgress] = useState<Record<number, number>>({});
  const [progressUpdating, setProgressUpdating] = useState<Record<number, boolean>>({});

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState<FilterState>({
    format: 'All',
    status: 'All',
    genre: 'All',
    country: 'All',
    sort: 'Last Updated'
  });

  const { jobs: downloadJobs, activeJobs, refreshQueue, cancelJob } = useDownloadQueue({
    enabled: !signingIn,
  });

  const offlineLibraryQuery = useQuery({
    queryKey: ['offline-library'],
    queryFn: ({ signal }) => api.listOfflineLibrary({ signal }),
    enabled: !signingIn,
    staleTime: 30_000,
  });
  const offlineSeries: DownloadedSeries[] = offlineLibraryQuery.data ?? [];
  const offlineLoading = offlineLibraryQuery.isPending;

  const selectedSeriesQuery = useQuery({
    queryKey: ['downloaded-series', selectedDownloadedSeriesId],
    queryFn: ({ signal }) => api.getDownloadedSeries(selectedDownloadedSeriesId!, { signal }),
    enabled: activeTab === 'Downloads' && selectedDownloadedSeriesId !== null,
    staleTime: 30_000,
  });

  const desktopDownloads = desktopApi as DesktopDownloadsBridge;
  const totalDownloadedChapters = useMemo(
    () => offlineSeries.reduce((sum, series) => sum + (series.chapterCount || 0), 0),
    [offlineSeries],
  );
  const totalDownloadedBytes = useMemo(
    () => offlineSeries.reduce((sum, series) => sum + (series.totalSizeBytes || 0), 0),
    [offlineSeries],
  );
  const queueVisibleJobs = useMemo(
    () =>
      downloadJobs.filter(
        (job) =>
          job.status === 'queued' || job.status === 'downloading' || job.status === 'failed',
      ),
    [downloadJobs],
  );
  const sortedDownloadedChapters = useMemo(() => {
    const chapters = selectedSeriesQuery.data?.chapters ?? [];
    return [...chapters].sort((a, b) =>
      a.chapterNumber.localeCompare(b.chapterNumber, undefined, { numeric: true }),
    );
  }, [selectedSeriesQuery.data?.chapters]);

  const handleConnectAniList = async () => {
    if (!desktopApi.isAvailable && typeof window !== 'undefined') {
      const host = window.location.hostname;
      const isLocalHost =
        host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
      if (!isLocalHost) {
        try {
          const status = await anilistApi.getCredentialStatus();
          const configured = normalizeRedirectUriForCompare(status?.redirectUri);
          const expected = normalizeRedirectUriForCompare(buildRedirectUri(getApiUrl()));
          const isLoopbackConfigured =
            !configured ||
            configured.includes('://localhost') ||
            configured.includes('://127.0.0.1') ||
            configured.includes('://[::1]');
          if (!status?.configured || isLoopbackConfigured || configured !== expected) {
            onNavigate('login');
            return;
          }
        } catch {
          onNavigate('login');
          return;
        }
      }
    }
    await startAniListSignIn();
  };

  const handleOpenDownloadsFolder = async () => {
    if (!desktopApi.isAvailable || typeof desktopDownloads.openDownloadsFolder !== 'function') {
      return;
    }
    setDownloadActionError(null);
    try {
      await desktopDownloads.openDownloadsFolder();
    } catch (error) {
      setDownloadActionError(
        error instanceof Error ? error.message : 'Unable to open downloads folder.',
      );
    }
  };

  const handleSaveDownloadedPdf = async (chapter: DownloadedChapter) => {
    setDownloadActionError(null);
    setDownloadActionBusyId(`pdf-${chapter.id}`);
    try {
      const { ticket } = await api.createDownloadTicket(chapter.id);
      await openExternal(api.buildDownloadFileUrl(chapter.id, ticket, { download: true }));
    } catch (error) {
      setDownloadActionError(
        error instanceof Error ? error.message : 'Unable to create PDF download link.',
      );
    } finally {
      setDownloadActionBusyId(null);
    }
  };

  const handleRevealDownloadFile = async (chapter: DownloadedChapter) => {
    if (!desktopApi.isAvailable || typeof desktopDownloads.revealDownloadFile !== 'function') {
      return;
    }
    setDownloadActionError(null);
    try {
      await desktopDownloads.revealDownloadFile(
        chapter.relativePath || chapter.filePath || String(chapter.id),
      );
    } catch (error) {
      setDownloadActionError(
        error instanceof Error ? error.message : 'Unable to reveal file in folder.',
      );
    }
  };

  const handleDeleteDownloadedChapter = async (chapter: DownloadedChapter) => {
    setDownloadActionError(null);
    setDownloadActionBusyId(`del-ch-${chapter.id}`);
    try {
      await api.deleteDownloadedChapter(chapter.id);
      setConfirmDeleteChapterId(null);
      await queryClient.invalidateQueries({ queryKey: ['downloaded-series'] });
      await queryClient.invalidateQueries({ queryKey: ['offline-library'] });
      await queryClient.invalidateQueries({ queryKey: ['downloaded-chapters'] });
    } catch (error) {
      setDownloadActionError(
        error instanceof Error ? error.message : 'Unable to delete downloaded chapter.',
      );
    } finally {
      setDownloadActionBusyId(null);
    }
  };

  const handleDeleteDownloadedSeries = async (providerMangaId: number) => {
    setDownloadActionError(null);
    setDownloadActionBusyId(`del-series-${providerMangaId}`);
    try {
      await api.deleteDownloadedSeries(providerMangaId);
      setConfirmDeleteSeriesId(null);
      setSelectedDownloadedSeriesId(null);
      await queryClient.invalidateQueries({ queryKey: ['offline-library'] });
      await queryClient.invalidateQueries({ queryKey: ['downloaded-series', providerMangaId] });
      await queryClient.invalidateQueries({ queryKey: ['downloaded-chapters'] });
    } catch (error) {
      setDownloadActionError(
        error instanceof Error ? error.message : 'Unable to delete downloaded series.',
      );
    } finally {
      setDownloadActionBusyId(null);
    }
  };

  const handleReadOfflineChapter = (chapter: DownloadedChapter) => {
    const series = selectedSeriesQuery.data;
    if (!series) return;
    const parsedNum = Number.parseFloat(chapter.chapterNumber.replace(/[^0-9.]/g, ''));
    onNavigate('reader', {
      chapterId: chapter.fileName || `download-${chapter.id}`,
      seriesId: series.providerSeriesId,
      providerSeriesId: series.providerSeriesId,
      providerMangaId: series.providerMangaId,
      downloadId: chapter.id,
      chapterNumber: Number.isFinite(parsedNum) ? parsedNum : undefined,
      chapters: sortedDownloadedChapters.map((item) => ({
        id: item.fileName || `download-${item.id}`,
        number: item.chapterNumber,
        title: item.chapterTitle || `Chapter ${item.chapterNumber}`,
        date: formatTimeAgo(item.downloadedAt),
        url: '',
      })),
      seriesTitle: series.title,
      seriesImage: series.image || undefined,
      source: series.provider as Source,
    });
  };

  const flattenedEntries = useMemo(() => {
     if (!fullLibrary?.lists) return [];
     return fullLibrary.lists.flatMap((list) => list.entries ?? []);
  }, [fullLibrary]);

  const derivedStats = useMemo(() => {
     if (flattenedEntries.length === 0) return null;
     return buildStatsFromEntries(flattenedEntries);
  }, [flattenedEntries]);

  // Derive Data
  const apiStats = statsQuery.data?.statistics?.manga;
  const stats = apiStats && (apiStats.count ?? 0) > 0 ? apiStats : derivedStats;
  // An empty list from AniList means "nothing recorded", not "do not draw the map".
  const aniListDays = user
    ? (statsQuery.data?.stats?.mangaActivityHistory ?? statsQuery.data?.stats?.activityHistory ?? [])
    : [];

  // Derive available genres from library
  const availableGenres = useMemo(() => {
     const genres = new Set<string>();
     genres.add('All');
     if (fullLibrary?.lists) {
        fullLibrary.lists.forEach((list) => {
           list.entries.forEach((entry) => {
              entry.media.genres?.forEach((g: string) => genres.add(g));
           });
        });
     }
     return Array.from(genres).sort();
  }, [fullLibrary]);

  // Process Library for List View
  const processedLists = useMemo(() => {
    const lists: Record<ListFilter, LibraryEntry[]> = {
       'Reading': [],
       'Planning': [],
       'Completed': [],
       'Paused': [],
       'Dropped': [],
    };
    if (fullLibrary?.lists) {
       fullLibrary.lists.forEach((list) => {
          const keyName = list.name ?? '';
          let key: ListFilter | null = null;
          if (keyName === 'Current' || keyName === 'Repeating' || keyName === 'Reading') key = 'Reading';
          if (keyName === 'Planning') key = 'Planning';
          if (keyName === 'Completed') key = 'Completed';
          if (keyName === 'Paused') key = 'Paused';
          if (keyName === 'Dropped') key = 'Dropped';
          if (!key) return;
          lists[key] = [...lists[key], ...list.entries];
       });
    }
    return lists;
  }, [fullLibrary]);

  const currentListEntries = useMemo(() => {
     let entries = [...(processedLists[listFilter] || [])];
     
     // 1. Text Search
     if (deferredSearchQuery) {
        const q = deferredSearchQuery.toLowerCase();
        entries = entries.filter((e) => 
           e.media.title.english?.toLowerCase().includes(q) || 
           e.media.title.romaji?.toLowerCase().includes(q)
        );
     }

     // 2. Filters
     if (filters.format !== 'All') {
        entries = entries.filter((e) => e.media.format === filters.format.toUpperCase().replace(' ', '_'));
     }
     if (filters.status !== 'All') {
        entries = entries.filter((e) => e.media.status === filters.status.toUpperCase().replace(' ', '_'));
     }
     if (filters.genre !== 'All') {
        entries = entries.filter((e) => e.media.genres?.includes(filters.genre));
     }
     if (filters.country !== 'All') {
        entries = entries.filter((e) => e.media.countryOfOrigin === filters.country);
     }

     // 3. Sorting
     entries.sort((a, b) => {
        switch (filters.sort) {
           case 'Title':
              const tA = a.media.title.english || a.media.title.romaji || '';
              const tB = b.media.title.english || b.media.title.romaji || '';
              return tA.localeCompare(tB);
           case 'Score':
              return (b.score ?? 0) - (a.score ?? 0);
           case 'Progress':
              return (b.progress ?? 0) - (a.progress ?? 0);
           case 'Last Updated':
              return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
           case 'Last Added':
              // Assuming ID correlates with addition order roughly if createdAt missing in this query scope
              // Ideally use createdAt from API
              return b.id - a.id; 
           case 'Popularity':
              // Not available in user list query usually, fallback to score
              return (b.score ?? 0) - (a.score ?? 0);
           default: // Last Updated default
              return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
        }
     });

     return entries;
  }, [processedLists, listFilter, deferredSearchQuery, filters]);

  const sanitizedAbout = useMemo(
    () => (user?.about ? DOMPurify.sanitize(user.about) : ''),
    [user?.about],
  );

  const openEditModal = (entry: LibraryEntry) => {
     setEditingEntry({
       entry,
       media: entry.media
     });
  };

  const getProgressValue = (entry: LibraryEntry) => {
    const mediaId = entry.media.id;
    return localProgress[mediaId] ?? entry.progress ?? 0;
  };

  const updateProgressValue = async (entry: LibraryEntry, nextProgress: number) => {
    const mediaId = entry.media.id;
    const maxChapters = typeof entry.media.chapters === 'number' ? entry.media.chapters : Infinity;
    const clamped = Math.max(0, Math.min(nextProgress, maxChapters));

    setLocalProgress((prev) => ({ ...prev, [mediaId]: clamped }));
    setProgressUpdating((prev) => ({ ...prev, [mediaId]: true }));

    const success = await anilistApi.updateProgress(mediaId, clamped);
    setProgressUpdating((prev) => ({ ...prev, [mediaId]: false }));

    if (success) {
      queryClient.setQueryData<LibraryCollection>(libraryKey, (prev) => {
        if (!prev?.lists) return prev;
        const updatedLists = prev.lists.map((list) => ({
          ...list,
          entries: list.entries.map((item) => {
            if (item.media.id !== mediaId) return item;
            return {
              ...item,
              progress: clamped,
              updatedAt: Math.floor(Date.now() / 1000),
            };
          }),
        }));
        return { ...prev, lists: updatedLists };
      });
    } else {
      setLocalProgress((prev) => {
        const next = { ...prev };
        delete next[mediaId];
        return next;
      });
    }
  };

  const handleQuickProgress = (entry: LibraryEntry, delta: number) => {
    const current = getProgressValue(entry);
    const next = current + delta;
    if (next < 0) return;
    if (progressUpdating[entry.media.id]) return;
    void updateProgressValue(entry, next);
  };

  const refreshLibrary = () => {
    for (const key of ['library', 'user-stats', 'anilist-activity', 'reading-list']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const filtering =
    Boolean(searchQuery) ||
    [filters.format, filters.status, filters.genre, filters.country].some((value) => value !== 'All');

  return (
    <div className="min-h-app pb-20 max-w-[1600px] mx-auto">
      
      {/* Profile */}
      {user ? (
      <header className="relative h-56 w-full overflow-hidden md:h-72">
        {user.bannerImage ? (
          <img src={user.bannerImage} alt="" decoding="async" className="absolute inset-0 h-full w-full object-cover opacity-60" />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-primary/30 via-surfaceHighlight to-background" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/30 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 flex items-end gap-5 px-4 pb-4 md:px-8">
          <img
            src={user.avatar?.large || logoUrl}
            alt=""
            decoding="async"
            className="h-24 w-24 flex-none rounded-2xl object-cover ring-4 ring-background md:h-36 md:w-36"
          />
          <div className="min-w-0 pb-1">
            <h1 className="title truncate text-4xl md:text-6xl">{user.name}</h1>
            {sanitizedAbout && (
              <div
                className="mt-2 max-w-2xl text-sm text-gray-300 line-clamp-2"
                dangerouslySetInnerHTML={{ __html: sanitizedAbout }}
              />
            )}
          </div>
        </div>
      </header>
      ) : (
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 px-4 pb-2 pt-6 md:px-8 md:pt-10">
          <div>
            <h1 className="title text-4xl md:text-6xl">Your library</h1>
            <p className="mt-2 text-[0.9375rem] text-gray-300">Saved on this device.</p>
          </div>
          <button type="button" onClick={() => void handleConnectAniList()} className="btn btn-quiet">
            Connect AniList
          </button>
        </header>
      )}

      <div className="px-4 pt-4 md:px-8">
        <div className="segmented max-w-full overflow-x-auto" role="tablist" aria-label="Library views">
          {NAV_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              data-active={activeTab === tab}
              onClick={() => {
                setActiveTab(tab);
                if (tab === 'Downloads') {
                  setDownloadActionError(null);
                }
              }}
              className="segment"
            >
              {activeTab === tab && <LiquidPill layoutId="library-tab-pill" />}
              <span className="relative inline-flex items-center gap-1.5">
                <span>{tab}</span>
                {tab === 'Downloads' && offlineSeries.length > 0 && (
                  <span className="text-xs opacity-75 tabular-nums">{offlineSeries.length}</span>
                )}
                {tab === 'Downloads' && activeJobs.length > 0 && (
                  <span className="rounded-full bg-primary/20 px-1.5 py-0.5 text-[10px] font-semibold text-primary tabular-nums">
                    {activeJobs.length}
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>
      </div>

      {user && library.data && <SavedHere entries={flattenedEntries} onAdded={refreshLibrary} />}

      <div className="px-4 md:px-8 py-6">
         
         {/* --- OVERVIEW TAB --- */}
         {activeTab === 'Overview' && (
            <div className="">
              <Overview
                user={user}
                stats={stats}
                entries={flattenedEntries}
                aniListDays={aniListDays}
                activity={userActivity}
                loading={loading}
                onNavigate={onNavigate}
              />
            </div>
         )}

         {/* --- MANGA LIST TAB --- */}
         {activeTab === 'Manga List' && (
            <div className="flex flex-col xl:flex-row gap-6 items-start">
               
               {/* Left: Filter Sidebar (Desktop) or Toggle (Mobile) */}
               <div className={`w-full xl:w-60 flex-shrink-0 ${showFilters ? 'block' : 'hidden xl:block'}`}>
                  <SearchFilters 
                     filters={filters} 
                     onChange={setFilters} 
                     availableGenres={availableGenres}
                     layout="column"
                  />
               </div>

               {/* Right: List Content */}
	               <div className="flex-1 w-full">
	                 {/* Toolbar */}
	                 <div className="flex flex-col md:flex-row justify-between items-center gap-4 mb-6">
	                    <div className="segmented w-full md:w-auto overflow-x-auto">
	                       {LIST_FILTERS.map((key) => (
	                          <button
	                            key={key}
	                            onClick={() => setListFilter(key)}
	                            className={`segment ${listFilter === key ? '!bg-white/10 !text-white' : ''}`}
                          >
                            {key}
                          </button>
                       ))}
                    </div>

                    <div className="flex gap-2 w-full md:w-auto">
                        <div className="relative w-full md:w-64">
                          <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
                          <input 
                            type="text" 
                            placeholder="Filter..." 
                            className="field w-full pl-10"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                          />
                        </div>
                        <button 
                           onClick={() => setShowFilters(!showFilters)}
                           className="xl:hidden btn btn-quiet px-3"
                        >
                           <FilterIcon className="w-5 h-5" />
                        </button>
                    </div>
                 </div>

                 <div className="grid grid-cols-2 gap-x-5 gap-y-9 sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))]">
                    {currentListEntries.map((entry) => {
                       const id = String(entry.media.id);
                       const title = entry.media.title.english || entry.media.title.romaji || 'Untitled';
                       const image = entry.media.coverImage.extraLarge || entry.media.coverImage.large || entry.media.coverImage.medium || '';
                       const latest = entry.media.status === 'FINISHED' ? entry.media.chapters : null;
                       const progress = getProgressValue(entry);
                       const total = typeof entry.media.chapters === 'number' ? entry.media.chapters : null;
                       const isUpdating = progressUpdating[entry.media.id] === true;
                       const step = 'btn h-8 min-h-0 w-8 p-0 text-base text-gray-300 hover:bg-white/10 hover:text-white disabled:opacity-25';
                       return (
                          <article
                            key={entry.id}
                            className="min-w-0"
                            style={
                              currentListEntries.length > 48
                                ? { contentVisibility: 'auto', containIntrinsicSize: '280px' }
                                : undefined
                            }
                          >
                             <button
                               type="button"
                               onClick={() => {
                                 rememberCover(id, { title, image });
                                 onNavigate('details', id);
                               }}
                               className="volume-link block w-full text-left"
                             >
                               <span className="volume block aspect-[2/3]">
                                 <img src={image} alt="" data-cover={id} loading="lazy" decoding="async" className="book" />
                               </span>
                               <span className="mt-3 line-clamp-2 text-[0.9375rem] font-semibold leading-snug text-white">{title}</span>
                             </button>
                             <div className="mt-1 flex items-center justify-between gap-1">
                               <p className="min-w-0 truncate text-sm tabular-nums text-gray-300">
                                 Chapter {progress}
                                 {latest ? <span className="text-gray-500"> of {latest}</span> : null}
                               </p>
                               <div className="-mr-1 flex flex-none">
                                 <button type="button" onClick={() => handleQuickProgress(entry, -1)} disabled={isUpdating || progress <= 0} className={step} aria-label={`One chapter back in ${title}`}>
                                   −
                                 </button>
                                 <button type="button" onClick={() => handleQuickProgress(entry, 1)} disabled={isUpdating || (total !== null && progress >= total)} className={step} aria-label={`One chapter further in ${title}`}>
                                   +
                                 </button>
                               </div>
                             </div>
                             <div className="flex items-baseline justify-between gap-2 text-[0.8125rem] text-gray-500">
                               <span className="truncate" title={`Series updated ${formatTimeAgo(entry.media.updatedAt ?? entry.updatedAt)}`}>
                                 Read {formatTimeAgo(entry.updatedAt ?? entry.createdAt)}
                               </span>
                               <button type="button" onClick={() => openEditModal(entry)} className="flex-none px-1 font-semibold text-gray-300 hover:text-white">
                                 Edit
                               </button>
                             </div>
                          </article>
                       );
                    })}
                 </div>
                 {currentListEntries.length === 0 && (
                    <div className="flex flex-col items-center gap-4 py-20 text-center text-gray-300">
                       {loading ? (
                         <p>Loading your library...</p>
                       ) : library.isError ? (
                         <>
                           <p>Your library could not be loaded.</p>
                           <button type="button" onClick={() => void library.refetch()} className="btn btn-quiet">Try again</button>
                         </>
                       ) : filtering ? (
                         <>
                           <p>No {listFilter.toLowerCase()} series match.</p>
                           <button
                             type="button"
                             onClick={() => {
                               setSearchQuery('');
                               setFilters({ ...filters, format: 'All', status: 'All', genre: 'All', country: 'All' });
                             }}
                             className="btn btn-quiet"
                           >
                             Clear filters
                           </button>
                         </>
                       ) : (
                         <>
                           <p>No {listFilter.toLowerCase()} series yet.</p>
                           <button type="button" onClick={() => onNavigate('recommendations')} className="btn btn-quiet">Find a series</button>
                         </>
                       )}
                    </div>
                 )}
               </div>
            </div>
         )}

         {/* --- DOWNLOADS TAB --- */}
         {activeTab === 'Downloads' && (
            <div className="space-y-8">
               <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
                  <div>
                     <h3 className="title text-2xl">Downloads</h3>
                     <p className="text-sm text-gray-400">
                        {offlineSeries.length} {offlineSeries.length === 1 ? 'series' : 'series'} ·{' '}
                        {totalDownloadedChapters} {totalDownloadedChapters === 1 ? 'chapter' : 'chapters'} ·{' '}
                        {formatBytes(totalDownloadedBytes)}
                     </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                     {desktopApi.isAvailable &&
                        typeof desktopDownloads.openDownloadsFolder === 'function' && (
                           <button
                              type="button"
                              onClick={() => void handleOpenDownloadsFolder()}
                              className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
                           >
                              Open folder
                           </button>
                        )}
                  </div>
               </div>

               {downloadActionError && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
                     {downloadActionError}
                  </div>
               )}

               {queueVisibleJobs.length > 0 && (
                  <div className="card p-5 space-y-3">
                     <div className="flex items-center justify-between">
                        <h4 className="text-sm font-bold text-white">
                           Active queue ({activeJobs.length})
                        </h4>
                        <button
                           type="button"
                           onClick={() => void refreshQueue()}
                           className="text-xs font-semibold text-gray-400 hover:text-white"
                        >
                           Refresh
                        </button>
                     </div>
                     <div className="space-y-3">
                        {queueVisibleJobs.map((job) => {
                           const pct = job.progress?.total
                              ? Math.min(100, Math.round((job.progress.current / job.progress.total) * 100))
                              : 0;
                           return (
                              <div
                                 key={job.id}
                                 className="rounded-xl border border-white/10 bg-black/25 p-3 space-y-2"
                              >
                                 <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="min-w-0">
                                       <div className="truncate text-sm font-semibold text-white">
                                          {job.seriesTitle || job.providerSeriesId} · Chapter {job.chapterNumber}
                                       </div>
                                       <div className="text-xs text-gray-400 tabular-nums">
                                          {job.status === 'downloading'
                                             ? job.progress?.total
                                                ? `Downloading ${job.progress.current}/${job.progress.total}`
                                                : 'Downloading...'
                                             : job.status === 'queued'
                                               ? 'Queued'
                                               : `Failed${job.error ? `: ${job.error}` : ''}`}
                                       </div>
                                    </div>
                                    {(job.status === 'queued' || job.status === 'downloading') && (
                                       <button
                                          type="button"
                                          onClick={() => void cancelJob(job.id)}
                                          className="btn btn-quiet min-h-0 h-8 px-3 text-xs text-amber-200"
                                       >
                                          Cancel
                                       </button>
                                    )}
                                 </div>
                                 {job.status === 'downloading' && (
                                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                                       <div
                                          className="h-full rounded-full bg-primary transition-all duration-200"
                                          style={{ width: `${pct}%` }}
                                       />
                                    </div>
                                 )}
                              </div>
                           );
                        })}
                     </div>
                  </div>
               )}

               {selectedDownloadedSeriesId !== null ? (
                  <div className="space-y-6">
                     <div className="flex flex-wrap items-center justify-between gap-3">
                        <button
                           type="button"
                           onClick={() => {
                              setSelectedDownloadedSeriesId(null);
                              setConfirmDeleteChapterId(null);
                              setConfirmDeleteSeriesId(null);
                           }}
                           className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
                        >
                           <ChevronLeft className="w-4 h-4" />
                           Back to Downloads
                        </button>
                     </div>

                     {selectedSeriesQuery.isPending ? (
                        <div className="py-16 text-center text-gray-400">
                           Loading downloaded chapters...
                        </div>
                     ) : selectedSeriesQuery.isError || !selectedSeriesQuery.data ? (
                        <div className="card p-8 text-center space-y-4">
                           <p className="text-gray-300">Unable to load local chapters for this series.</p>
                           <button
                              type="button"
                              onClick={() => void selectedSeriesQuery.refetch()}
                              className="btn btn-quiet"
                           >
                              Retry
                           </button>
                        </div>
                     ) : (
                        <div className="space-y-6">
                           <div className="card p-5 flex flex-col sm:flex-row gap-5 items-start sm:items-center justify-between">
                              <div className="flex items-center gap-4 min-w-0">
                                 {selectedSeriesQuery.data.image ? (
                                    <img
                                       src={selectedSeriesQuery.data.image}
                                       alt={selectedSeriesQuery.data.title}
                                       className="book h-24 w-16 flex-none object-cover"
                                    />
                                 ) : (
                                    <div className="h-24 w-16 flex-none rounded-lg bg-white/5" />
                                 )}
                                 <div className="min-w-0">
                                    <h4 className="title text-2xl truncate">{selectedSeriesQuery.data.title}</h4>
                                    <p className="text-xs text-gray-400 mt-1">
                                       {allProviderOptions.some(
                                          (entry) => entry.id === selectedSeriesQuery.data!.provider,
                                       )
                                          ? providerShortLabel(selectedSeriesQuery.data.provider as ProviderType)
                                          : selectedSeriesQuery.data.provider}{' '}
                                       · {sortedDownloadedChapters.length}{' '}
                                       {sortedDownloadedChapters.length === 1 ? 'chapter' : 'chapters'}
                                    </p>
                                 </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                 <button
                                    type="button"
                                    onClick={() => {
                                       const detail = selectedSeriesQuery.data!;
                                       rememberCover(detail.providerSeriesId, {
                                          title: detail.title,
                                          image: detail.image || '',
                                       });
                                       onNavigate('details', {
                                          id: detail.providerSeriesId,
                                          source: detail.provider as Source,
                                       });
                                    }}
                                    className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs"
                                 >
                                    Open online series
                                 </button>
                                 {confirmDeleteSeriesId === selectedSeriesQuery.data.providerMangaId ? (
                                    <div className="flex items-center gap-2">
                                       <button
                                          type="button"
                                          disabled={
                                             downloadActionBusyId ===
                                             `del-series-${selectedSeriesQuery.data.providerMangaId}`
                                          }
                                          onClick={() =>
                                             void handleDeleteDownloadedSeries(
                                                selectedSeriesQuery.data!.providerMangaId,
                                             )
                                          }
                                          className="btn min-h-0 h-9 px-3.5 text-xs bg-rose-500 text-white hover:bg-rose-400"
                                       >
                                          Confirm delete series
                                       </button>
                                       <button
                                          type="button"
                                          onClick={() => setConfirmDeleteSeriesId(null)}
                                          className="btn btn-quiet min-h-0 h-9 px-3 text-xs"
                                       >
                                          Cancel
                                       </button>
                                    </div>
                                 ) : (
                                    <button
                                       type="button"
                                       onClick={() =>
                                          setConfirmDeleteSeriesId(
                                             selectedSeriesQuery.data!.providerMangaId,
                                          )
                                       }
                                       className="btn btn-quiet min-h-0 h-9 px-3.5 text-xs text-rose-300"
                                    >
                                       Delete series
                                    </button>
                                 )}
                              </div>
                           </div>

                           {sortedDownloadedChapters.length > 0 ? (
                              <div className="divide-y divide-white/10">
                                 {sortedDownloadedChapters.map((chapter) => {
                                    const sizeBytes = chapter.fileSizeBytes ?? chapter.fileSize ?? 0;
                                    const isConfirming = confirmDeleteChapterId === chapter.id;
                                    return (
                                       <div
                                          key={chapter.id}
                                          className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                                       >
                                          <div className="min-w-0">
                                             <div className="text-sm font-semibold text-white truncate">
                                                Chapter {chapter.chapterNumber}
                                                {chapter.chapterTitle ? ` · ${chapter.chapterTitle}` : ''}
                                             </div>
                                             <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
                                                {typeof chapter.totalPages === 'number' && chapter.totalPages > 0 && (
                                                   <span>{chapter.totalPages} pages</span>
                                                )}
                                                {sizeBytes > 0 && <span>{formatBytes(sizeBytes)}</span>}
                                                <span>Saved {formatTimeAgo(chapter.downloadedAt)}</span>
                                             </div>
                                          </div>
                                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                                             <button
                                                type="button"
                                                onClick={() => handleReadOfflineChapter(chapter)}
                                                className="btn btn-primary min-h-0 h-8 px-3 text-xs"
                                             >
                                                Read offline
                                             </button>
                                             <button
                                                type="button"
                                                disabled={downloadActionBusyId === `pdf-${chapter.id}`}
                                                onClick={() => void handleSaveDownloadedPdf(chapter)}
                                                className="btn btn-quiet min-h-0 h-8 px-3 text-xs"
                                             >
                                                Save PDF
                                             </button>
                                             {desktopApi.isAvailable &&
                                                typeof desktopDownloads.revealDownloadFile === 'function' && (
                                                   <button
                                                      type="button"
                                                      onClick={() => void handleRevealDownloadFile(chapter)}
                                                      className="btn btn-quiet min-h-0 h-8 px-3 text-xs"
                                                   >
                                                      Show in folder
                                                   </button>
                                                )}
                                             {isConfirming ? (
                                                <>
                                                   <button
                                                      type="button"
                                                      aria-label={`Confirm delete chapter ${chapter.chapterNumber}`}
                                                      disabled={downloadActionBusyId === `del-ch-${chapter.id}`}
                                                      onClick={() => void handleDeleteDownloadedChapter(chapter)}
                                                      className="btn min-h-0 h-8 px-3 text-xs bg-rose-500 text-white hover:bg-rose-400"
                                                   >
                                                      Confirm delete
                                                   </button>
                                                   <button
                                                      type="button"
                                                      onClick={() => setConfirmDeleteChapterId(null)}
                                                      className="btn btn-quiet min-h-0 h-8 px-2.5 text-xs"
                                                   >
                                                      Cancel
                                                   </button>
                                                </>
                                             ) : (
                                                <button
                                                   type="button"
                                                   aria-label={`Delete chapter ${chapter.chapterNumber}`}
                                                   onClick={() => setConfirmDeleteChapterId(chapter.id)}
                                                   className="btn btn-quiet min-h-0 h-8 px-3 text-xs text-rose-300"
                                                >
                                                   Delete
                                                </button>
                                             )}
                                          </div>
                                       </div>
                                    );
                                 })}
                              </div>
                           ) : (
                              <div className="py-12 text-center text-gray-500">
                                 No downloaded chapters left in this series.
                              </div>
                           )}
                        </div>
                     )}
                  </div>
               ) : offlineLoading ? (
                  <div className="py-16 text-center text-gray-400">
                     Loading downloads...
                  </div>
               ) : offlineSeries.length > 0 ? (
                  <div className="grid grid-cols-2 gap-x-5 gap-y-9 sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))]">
                     {offlineSeries.map((series) => (
                        <button
                           key={`${series.provider}-${series.providerMangaId}`}
                           type="button"
                           onClick={() => {
                              setConfirmDeleteChapterId(null);
                              setConfirmDeleteSeriesId(null);
                              setDownloadActionError(null);
                              setSelectedDownloadedSeriesId(series.providerMangaId);
                           }}
                           className="volume-link block w-full text-left"
                        >
                           <span className="volume block aspect-[2/3]">
                             <img src={series.image || ''} alt="" data-cover={series.providerSeriesId} loading="lazy" decoding="async" className="book" />
                           </span>
                           <span className="mt-3 line-clamp-2 text-[0.9375rem] font-semibold leading-snug text-white">{series.title}</span>
                           <span className="mt-1 block text-sm text-gray-300">
                             {series.chapterCount} {series.chapterCount === 1 ? 'chapter' : 'chapters'}, {formatBytes(series.totalSizeBytes)}
                           </span>
                           <span className="block text-[0.8125rem] text-gray-500">Saved {formatTimeAgo(series.latestDownloadedAt)}</span>
                        </button>
                     ))}
                  </div>
               ) : (
                  <div className="py-16 text-center text-gray-500">
                     No downloads yet. Download chapters from a series to see them here.
                  </div>
               )}
            </div>
         )}

         {/* --- STATS TAB --- */}
         {activeTab === 'Stats' && (
            <div className="">
              <Stats stats={stats} entries={flattenedEntries} onAniList={Boolean(user)} onNavigate={onNavigate} />
            </div>
         )}
      </div>

      {/* Edit Modal */}
      <AnimatePresence>
         {editingEntry && (
            <EditEntryModal 
              entry={editingEntry.entry}
              media={editingEntry.media}
              onClose={() => setEditingEntry(null)}
              onUpdate={() => {
                 // The saved chapter replaces whatever the + and - buttons last showed.
                 setLocalProgress({});
                 refreshLibrary();
              }}
              removable={!user}
            />
         )}
      </AnimatePresence>

    </div>
  );
};

export default Library;

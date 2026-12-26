import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, type DownloadJob, type DownloadJobStatus } from '../lib/api';

type NotifyFn = (
  message: string,
  type?: 'success' | 'error' | 'info' | 'warning',
  duration?: number,
) => void;

interface UseDownloadQueueOptions {
  notify?: NotifyFn;
  enabled?: boolean;
}

const statusHistoryByClient = new WeakMap<QueryClient, Map<string, DownloadJobStatus>>();

function getClientStatusMap(client: QueryClient): Map<string, DownloadJobStatus> {
  let map = statusHistoryByClient.get(client);
  if (!map) {
    map = new Map();
    statusHistoryByClient.set(client, map);
  }
  return map;
}

function normalizeChapterKey(value: string): string {
  const trimmed = value.trim();
  const parsed = Number.parseFloat(trimmed.replace(/[^0-9.]/g, ''));
  return Number.isFinite(parsed) ? String(parsed) : trimmed.toLowerCase();
}

function isActiveJob(job: DownloadJob): boolean {
  return job.status === 'queued' || job.status === 'downloading';
}

export function useDownloadQueue(options?: UseDownloadQueueOptions) {
  const queryClient = useQueryClient();
  const notifyRef = useRef<NotifyFn | undefined>(options?.notify);
  notifyRef.current = options?.notify;

  const [isVisible, setIsVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : !document.hidden,
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      setIsVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  const query = useQuery({
    queryKey: ['download-queue'],
    queryFn: ({ signal }) => api.listDownloads({ signal }),
    enabled: options?.enabled ?? true,
    staleTime: 1000,
    refetchInterval: (q) => {
      if (!isVisible) return false;
      const list = q.state.data;
      const hasActive = Array.isArray(list) && list.some(isActiveJob);
      return hasActive ? 1500 : false;
    },
  });

  const jobs = query.data ?? [];

  useEffect(() => {
    if (!query.data) return;
    const prevStatuses = getClientStatusMap(queryClient);
    const seenIds = new Set<string>();
    let anyCompleted = false;

    for (const job of query.data) {
      seenIds.add(job.id);
      const previous = prevStatuses.get(job.id);
      const wasActive = previous === 'queued' || previous === 'downloading';

      if (wasActive && job.status === 'completed') {
        anyCompleted = true;
        const label = job.seriesTitle
          ? `${job.seriesTitle} Ch. ${job.chapterNumber}`
          : `Chapter ${job.chapterNumber}`;
        notifyRef.current?.(`Downloaded ${label}.`, 'success');
      } else if (wasActive && job.status === 'failed') {
        const label = job.seriesTitle
          ? `${job.seriesTitle} Ch. ${job.chapterNumber}`
          : `Chapter ${job.chapterNumber}`;
        notifyRef.current?.(
          `Download failed for ${label}${job.error ? `: ${job.error}` : '.'}`,
          'error',
        );
      }

      prevStatuses.set(job.id, job.status);
    }

    for (const key of prevStatuses.keys()) {
      if (!seenIds.has(key)) {
        prevStatuses.delete(key);
      }
    }

    if (anyCompleted) {
      void queryClient.invalidateQueries({ queryKey: ['downloaded-chapters'] });
      void queryClient.invalidateQueries({ queryKey: ['offline-library'] });
      void queryClient.invalidateQueries({ queryKey: ['downloaded-series'] });
    }
  }, [query.data, queryClient]);

  const activeJobs = useMemo(() => jobs.filter(isActiveJob), [jobs]);

  const findJob = useCallback(
    (providerSeriesId: string, chapterNumber: string, provider?: string): DownloadJob | undefined => {
      const targetKey = normalizeChapterKey(chapterNumber);
      const matches = jobs.filter((job) => {
        if (job.providerSeriesId !== providerSeriesId) return false;
        if (provider && job.provider !== provider) return false;
        return (
          job.chapterNumber === chapterNumber ||
          normalizeChapterKey(job.chapterNumber) === targetKey
        );
      });
      if (matches.length === 0) return undefined;
      return (
        matches.find(isActiveJob) ??
        matches.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0]
      );
    },
    [jobs],
  );

  const refreshQueue = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['download-queue'] });
    return query.refetch();
  }, [query, queryClient]);

  const cancelJob = useCallback(
    async (id: string) => {
      const canceled = await api.cancelDownload(id);
      await refreshQueue();
      return canceled;
    },
    [refreshQueue],
  );

  return {
    jobs,
    activeJobs,
    findJob,
    refreshQueue,
    cancelJob,
    isLoading: query.isPending,
    isFetching: query.isFetching,
    error: query.error,
  };
}

import { useCallback, useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { Series } from '../types';

/** A list that grows as the reader reaches its end. Cached, so coming back is instant. */
export function useSeriesPages(
  key: readonly unknown[],
  load: (page: number, signal: AbortSignal) => Promise<Series[]>,
  enabled = true,
) {
  const query = useInfiniteQuery({
    queryKey: ['series', ...key],
    queryFn: ({ pageParam, signal }) => load(pageParam, signal),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => (last.length ? pages.length + 1 : undefined),
    staleTime: 10 * 60_000,
    enabled,
  });

  const items = useMemo(() => {
    // Rankings shift between requests, so the same title can arrive on two pages.
    const seen = new Set<string>();
    return (query.data?.pages.flat() ?? []).filter((series) => {
      if (!series?.id || !series.title || seen.has(series.id)) return false;
      seen.add(series.id);
      return true;
    });
  }, [query.data]);

  const { hasNextPage, isFetching, isError, fetchNextPage } = query;
  const more = useCallback(() => {
    if (hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [hasNextPage, isFetching, isError, fetchNextPage]);

  return { items, more, loading: enabled && query.isPending, failed: isError, retry: query.refetch, fetching: isFetching };
}

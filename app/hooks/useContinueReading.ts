import { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { anilistApi } from '../lib/anilist';
import { useApiReady } from '../lib/api-ready';
import { history, type HistoryItem } from '../lib/history';
import type { Source } from '../lib/providers';
import type { ContinueItem } from '../pages/home/types';

export interface ContinueEntry extends ContinueItem {
  cover: string;
  /** This series has been opened on this device. */
  onDevice: boolean;
  /** Chapters in the series, when AniList knows it. */
  total?: number | null;
}

const numberOf = (value: string) => parseFloat(value.replace(/[^0-9.]/g, ''));

const providerIdOf = (entry: HistoryItem) =>
  entry.providerSeriesId || (!/^\d+$/.test(entry.seriesId) ? entry.seriesId : undefined);

/**
 * Everything there is to pick up again: the reading list (AniList's or this device's), matched with what this
 * device knows about each series, plus series only read here. Home and History share it.
 */
export function useContinueReading(user?: { id?: number } | null) {
  const apiReady = useApiReady();
  const [local, setLocal] = useState(() => history.get());
  const refresh = useCallback(() => setLocal(history.get()), []);
  const enabled = user?.id !== undefined || !anilistApi.token;

  const list = useQuery({
    // Without an account, the list is the one kept on this device.
    queryKey: ['reading-list', user?.id ?? 0],
    enabled: Boolean(enabled && apiReady),
    queryFn: ({ signal }) => anilistApi.getUserReadingList(user?.id ?? 0, { signal }),
    staleTime: 60_000,
    refetchOnMount: true,
  });

  const value = useMemo(() => {
    const byKey = new Map<string, HistoryItem>();
    for (const entry of local) {
      for (const key of [entry.seriesId, entry.anilistId, entry.providerSeriesId, entry.seriesTitle.toLowerCase()]) {
        if (key && !byKey.has(key)) byKey.set(key, entry);
      }
    }

    const tracked: ContinueEntry[] = (list.data ?? []).map((entry) => {
      const id = entry.media.id.toString();
      const title = entry.media.title.english || entry.media.title.romaji || '';
      const here = byKey.get(id) || byKey.get(title.toLowerCase());
      const ahead = here ? numberOf(here.chapterNumber) >= (entry.progress ?? 0) : false;
      const cover = entry.media.coverImage.extraLarge || entry.media.coverImage.large || '';
      return {
        id,
        anilistId: id,
        providerSeriesId: here ? providerIdOf(here) : undefined,
        title,
        cover,
        image: entry.media.bannerImage || cover,
        total: entry.media.chapters,
        chapterNumber: ahead && here ? here.chapterNumber : (entry.progress ?? 0),
        chapterId: ahead && here ? here.chapterId : undefined,
        timestamp: ahead && here ? here.timestamp : (entry.updatedAt ?? 0) * 1000,
        source: (here?.source ?? 'AniList') as Source,
        progressSource: ahead || !(here || user) ? 'Local' : 'AniList',
        onDevice: Boolean(here),
      };
    });

    const known = new Set(tracked.flatMap((item) => [item.anilistId!, item.title.toLowerCase()]));
    const onDevice: ContinueEntry[] = local
      .filter((entry) => !known.has(entry.anilistId || entry.seriesId) && !known.has(entry.seriesTitle.toLowerCase()))
      .map((entry) => ({
        id: entry.anilistId || entry.seriesId,
        anilistId: entry.anilistId,
        providerSeriesId: providerIdOf(entry),
        title: entry.seriesTitle,
        cover: entry.seriesImage,
        image: entry.seriesImage,
        chapterNumber: entry.chapterNumber,
        chapterId: entry.chapterId,
        timestamp: entry.timestamp,
        source: entry.source,
        progressSource: entry.anilistId ? 'AniList' : 'Local',
        onDevice: true,
      }));

    const newestFirst = (a: ContinueEntry, b: ContinueEntry) => b.timestamp - a.timestamp;
    tracked.sort(newestFirst);
    onDevice.sort(newestFirst);
    return { tracked, onDevice, all: [...tracked, ...onDevice].sort(newestFirst) };
  }, [list.data, local, user]);

  return { ...value, loading: Boolean(user) && list.isPending, refresh };
}

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import LiquidPill from '../components/LiquidPill';
import HistoryCard from '../components/HistoryCard';
import Picker from '../components/Picker';
import Shelf from '../components/Shelf';
import { SearchIcon } from '../components/Icons';
import { useContinueReading, type ContinueEntry } from '../hooks/useContinueReading';
import { anilistApi } from '../lib/anilist';
import { dayKey, dayLabel, timeOfDay } from '../lib/dates';
import { chapterPhrase, chaptersFromProgress, diary, type Moment, type Sitting } from '../lib/diary';
import { rememberCover } from '../lib/cover-travel';
import { readingLog } from '../lib/reading-log';
import { resumeReading, openSeries } from '../lib/resume';
import {
  isProviderSource,
  providerOptions,
  experimentalProviderOptions,
  providerShortLabel,
  type ProviderType,
  type Source,
} from '../lib/providers';
import type { View } from '../lib/navigation';

interface RecentReadsProps {
  onNavigate: (view: View, data?: unknown) => void;
  user?: { id?: number } | null;
  active?: boolean;
}

interface ActivityRow {
  id: number;
  status?: string;
  progress?: string | number | null;
  createdAt: number;
  media?: { id: number; title?: { userPreferred?: string }; coverImage?: { medium?: string } } | null;
}

type Origin = 'all' | 'anilist' | 'device';

const ORIGINS: ReadonlyArray<{ id: Origin; label: string }> = [
  { id: 'all', label: 'Everything' },
  { id: 'anilist', label: 'AniList' },
  { id: 'device', label: 'This device' },
];

const PAGE = 60;

const RecentReads: React.FC<RecentReadsProps> = ({ onNavigate, user, active = true }) => {
  const { all, loading, refresh } = useContinueReading(user);
  const [origin, setOrigin] = useState<Origin>('all');
  const [source, setSource] = useState<'All' | Source>('All');
  const [order, setOrder] = useState<'newest' | 'oldest'>('newest');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const events = useMemo(() => readingLog.get(), [active]);

  useEffect(() => {
    if (active) refresh();
  }, [active, refresh]);
  useEffect(() => setShown(PAGE), [origin, source, order, query]);

  const activity = useQuery({
    queryKey: ['anilist-activity', user?.id],
    enabled: user?.id !== undefined,
    queryFn: async ({ signal }) =>
      ((await anilistApi.getUserActivity(user!.id!, { signal })) as ActivityRow[]) ?? [],
    staleTime: 60_000,
    refetchOnMount: true,
  });

  const needle = query.trim().toLowerCase();

  const shelf = useMemo(
    () =>
      all.filter(
        (item) =>
          (!needle || item.title.toLowerCase().includes(needle)) &&
          (source === 'All' || item.source === source) &&
          (origin === 'all' || (origin === 'anilist' ? Boolean(item.anilistId) : item.onDevice)),
      ),
    [all, needle, source, origin],
  );

  const moments = useMemo(() => {
    const here: Moment<ContinueEntry>[] = events.map((event) => ({
      key: `d-${event.series}-${event.chapterId}-${event.at}`,
      at: event.at,
      title: event.title,
      image: event.image,
      origin: 'device',
      chapters: [Number.parseFloat(String(event.chapter).replace(/[^0-9.]/g, ''))].filter(Number.isFinite),
      source: isProviderSource(event.source as Source) ? providerShortLabel(event.source as ProviderType) : undefined,
      seconds: event.seconds,
      item: {
        id: event.series,
        anilistId: /^\d+$/.test(event.series) ? event.series : undefined,
        title: event.title,
        image: event.image,
        cover: event.image,
        chapterNumber: event.chapter,
        chapterId: event.chapterId,
        timestamp: event.at,
        source: event.source as Source,
        progressSource: 'Local',
        onDevice: true,
      },
    }));

    const fromAniList: Moment<ContinueEntry>[] = (activity.data ?? [])
      .filter((row) => row.media)
      .map((row) => {
        const title = row.media!.title?.userPreferred || 'Unknown title';
        const image = row.media!.coverImage?.medium || '';
        const chapters = chaptersFromProgress(row.progress);
        return {
          key: `a-${row.id}`,
          at: row.createdAt * 1000,
          title,
          image,
          origin: 'anilist',
          chapters,
          event: chapters.length ? undefined : row.status || 'updated',
          seconds: 0,
          item: {
            id: String(row.media!.id),
            anilistId: String(row.media!.id),
            title,
            image,
            cover: image,
            chapterNumber: chapters.at(-1) ?? 0,
            timestamp: row.createdAt * 1000,
            source: 'AniList' as Source,
            progressSource: 'AniList',
            onDevice: false,
          },
        };
      });

    return [...here, ...(user ? fromAniList : [])];
  }, [events, activity.data, user]);

  const visible = useMemo(
    () =>
      moments
        .filter(
          (moment) =>
            (!needle || moment.title.toLowerCase().includes(needle)) &&
            (origin === 'all' || moment.origin === origin) &&
            (source === 'All' || moment.item.source === source),
        )
        .sort((a, b) => (order === 'newest' ? b.at - a.at : a.at - b.at)),
    [moments, needle, origin, source, order],
  );

  const days = useMemo(() => diary(visible.slice(0, shown), dayKey), [visible, shown]);

  const line = (sitting: Sitting<ContinueEntry>) =>
    sitting.event
      ? sitting.event.charAt(0).toUpperCase() + sitting.event.slice(1)
      : chapterPhrase(sitting.chapters) || 'Opened';
  const when = (sitting: Sitting<ContinueEntry>) =>
    sitting.at - sitting.from > 10 * 60_000
      ? `${timeOfDay(sitting.from)} to ${timeOfDay(sitting.at)}`
      : timeOfDay(sitting.at);
  const minutes = (seconds: number) => (seconds >= 60 ? `${Math.round(seconds / 60)} min` : null);

  return (
    <div className="mx-auto min-h-app max-w-[1400px] px-4 pb-24 pt-6 sm:px-6 lg:px-8">
      <h1 className="title mb-6 text-5xl">History</h1>

      <div className="mb-8 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="segmented self-start" role="tablist" aria-label="History source">
          {ORIGINS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={origin === id}
              data-active={origin === id}
              onClick={() => setOrigin(id)}
              className="segment"
            >
              {origin === id && <LiquidPill layoutId="history-pill" />}
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <SearchIcon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by title..."
            aria-label="Search history by title"
            className="field w-full pl-10"
          />
        </div>
        <div className="flex gap-3">
          <Picker
            label="Source"
            value={source}
            onChange={(value) => setSource(value as 'All' | Source)}
            className="w-44"
            options={[
              { value: 'All', label: 'All sources' },
              { value: 'AniList', label: 'AniList' },
              ...[...providerOptions, ...experimentalProviderOptions].map((provider) => ({
                value: provider.id,
                label: providerShortLabel(provider.id),
              })),
            ]}
          />
          <Picker
            label="Order"
            value={order}
            onChange={setOrder}
            className="w-44"
            options={[
              { value: 'newest', label: 'Newest first' },
              { value: 'oldest', label: 'Oldest first' },
            ]}
          />
        </div>
      </div>

      {shelf.length > 0 && (
        <Shelf title="Continue reading" className="mb-14">
          {shelf.map((item) => (
            <HistoryCard
                key={item.id}
                item={{ ...item, image: item.cover }}
                onResume={() => void resumeReading(item, onNavigate)}
                onInfo={() => openSeries(item, onNavigate)}
              />
          ))}
        </Shelf>
      )}

      {days.length === 0 ? (
        <div className="py-16 text-center text-gray-400">
          {loading || (user && activity.isPending)
            ? 'Loading your history...'
            : needle || origin !== 'all' || source !== 'All'
              ? 'Nothing matches these filters.'
              : 'Chapters you read will appear here.'}
        </div>
      ) : (
        <div>
          {days.map((day) => (
            <section key={day.key} className="grid gap-x-10 border-t border-white/10 py-8 md:grid-cols-[11rem_1fr]">
              <header className="mb-5 self-start md:sticky md:top-28 md:mb-0">
                <h2 className="figure text-[2.6rem]">
                  {new Date(day.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                </h2>
                <p className="mt-1.5 text-sm text-gray-400">
                  {dayLabel(day.at).split(',')[0]}
                  {day.chapters > 0 && `, ${day.chapters} ${day.chapters === 1 ? 'chapter' : 'chapters'}`}
                </p>
                {minutes(day.seconds) && <p className="text-sm text-gray-500">{minutes(day.seconds)} reading</p>}
              </header>
              <ul className="space-y-5">
                {day.sittings.map((sitting) => (
                  <li key={sitting.key}>
                    <button
                      type="button"
                      onClick={() => {
                        rememberCover(sitting.item.anilistId || sitting.item.id, sitting);
                        openSeries(sitting.item, onNavigate);
                      }}
                      className="row flex w-full items-center gap-5 text-left"
                    >
                      {sitting.image ? (
                        <img
                          src={sitting.image}
                          alt=""
                          data-cover={sitting.item.anilistId || sitting.item.id}
                          loading="lazy"
                          decoding="async"
                          className="book h-[84px] w-14 flex-none object-cover"
                        />
                      ) : (
                        <span className="book h-[84px] w-14 flex-none" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-white">{sitting.title}</span>
                        <span className="mt-0.5 block truncate text-[0.9375rem] text-gray-300">{line(sitting)}</span>
                        <span className="mt-0.5 block truncate text-[0.8125rem] text-gray-500">
                          {sitting.origin === 'anilist'
                            ? 'Recorded by AniList'
                            : ['Read here', sitting.source && `on ${sitting.source}`, minutes(sitting.seconds) && `for ${minutes(sitting.seconds)}`]
                                .filter(Boolean)
                                .join(' ')}
                        </span>
                      </span>
                      <span className="hidden flex-none text-sm tabular-nums text-gray-500 sm:block">{when(sitting)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {visible.length > shown && (
            <div className="text-center">
              <button type="button" onClick={() => setShown((value) => value + PAGE)} className="btn btn-quiet">
                Show older
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default RecentReads;

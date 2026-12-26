import React, { useCallback, useMemo } from 'react';
import ActivityFeed from '../../components/ActivityFeed';
import { Columns, Figures, Section } from '../../components/Charts';
import HistoryCard from '../../components/HistoryCard';
import ReadingMap, { type MapRow } from '../../components/ReadingMap';
import Shelf from '../../components/Shelf';
import { useContinueReading } from '../../hooks/useContinueReading';
import { dayKey } from '../../lib/dates';
import { chapterPhrase, chaptersFromProgress, diary } from '../../lib/diary';
import { buildActivity, deviceStats, streaks, titleOf, type AniListDay } from '../../lib/library-analytics';
import { isProviderSource, providerShortLabel, type ProviderType, type Source } from '../../lib/providers';
import { readingLog } from '../../lib/reading-log';
import { openSeries, resumeReading } from '../../lib/resume';
import type { View } from '../../lib/navigation';
import type { ActivityFeedItem, LibraryEntry, LibraryStats } from './types';

interface OverviewProps {
  user: { id?: number } | null;
  stats: LibraryStats | null;
  entries: LibraryEntry[];
  aniListDays: AniListDay[];
  activity: ActivityFeedItem[];
  loading: boolean;
  onNavigate: (view: View, data?: unknown) => void;
}

const Overview: React.FC<OverviewProps> = ({ user, stats, entries, aniListDays, activity, loading, onNavigate }) => {
  const events = useMemo(() => readingLog.get(), []);
  const onAniList = Boolean(user);
  // On AniList a changed entry may be reading done elsewhere. Here every chapter is logged,
  // so an entry without one was only added or edited, which is not a day of reading.
  const days = useMemo(
    () => buildActivity(aniListDays, events, onAniList ? entries : []),
    [aniListDays, events, entries, onAniList],
  );
  const run = useMemo(() => streaks(days), [days]);
  const device = useMemo(() => deviceStats(events), [events]);
  const { all: resumable } = useContinueReading(user);

  const latest = useMemo(
    () => [...days].filter(([, day]) => day.count > 0).map(([key]) => key).sort().at(-1) ?? dayKey(new Date()),
    [days],
  );

  const readOn = useCallback(
    (key: string): MapRow[] => {
      const day = days.get(key);
      const read = (day?.events ?? []).map((event) => ({
        key: `d-${event.at}-${event.chapterId}`,
        at: event.at,
        title: event.title,
        image: event.image,
        origin: 'device' as const,
        chapters: [Number.parseFloat(String(event.chapter).replace(/[^0-9.]/g, ''))].filter(Number.isFinite),
        seconds: event.seconds,
        item: { seriesId: event.series, where: isProviderSource(event.source as Source) ? `on ${providerShortLabel(event.source as ProviderType)}` : 'here' },
      }));
      const reported = activity
        .filter((item) => item.media && dayKey(item.createdAt * 1000) === key)
        .map((item) => {
          const chapters = chaptersFromProgress(item.progress);
          return {
            key: `a-${item.id}`,
            at: item.createdAt * 1000,
            title: item.media!.title?.userPreferred ?? 'Unknown title',
            image: item.media!.coverImage?.medium ?? '',
            origin: 'anilist' as const,
            chapters,
            event: chapters.length ? undefined : item.status,
            seconds: 0,
            item: { seriesId: String(item.media!.id), where: 'on AniList' },
          };
        });
      const [page] = diary([...read, ...reported], () => key);
      if (page) {
        return page.sittings.map((sitting) => ({
          key: sitting.key,
          image: sitting.image,
          title: sitting.title,
          detail: `${sitting.event ?? (chapterPhrase(sitting.chapters) || 'Opened')} ${sitting.item.where}`.replace(/^./, (first) => first.toUpperCase()),
          seriesId: sitting.item.seriesId,
        }));
      }
      return (day?.updated ?? []).map((entry) => ({
        key: `l-${entry.media.id}`,
        image: entry.media.coverImage?.large ?? entry.media.coverImage?.extraLarge ?? '',
        title: titleOf(entry),
        detail: `Updated in your list, chapter ${entry.progress ?? 0}`,
        seriesId: String(entry.media.id),
      }));
    },
    [days, activity],
  );

  if (!entries.length && !resumable.length && !run.activeDays) {
    if (loading) return null;
    return (
      <div className="flex flex-col items-start gap-5 py-10">
        <p className="max-w-md text-lg leading-snug text-gray-300">
          Series you read or add to a list are kept here, with your chapters and habits.
        </p>
        <button type="button" onClick={() => onNavigate('recommendations')} className="btn btn-primary">
          Find something to read
        </button>
      </div>
    );
  }

  const daysRead = stats?.minutesRead ? stats.minutesRead / 60 / 24 : 0;
  const tiles = [
    { label: 'Titles', value: (stats?.count ?? 0).toLocaleString() },
    { label: 'Chapters', value: (stats?.chaptersRead ?? 0).toLocaleString() },
    { label: 'Days spent reading', value: daysRead.toFixed(1), hint: 'About 5 minutes a chapter' },
    { label: 'Mean score', value: stats?.meanScore ? stats.meanScore.toFixed(1) : '–', hint: 'Out of 100' },
    { label: `Day streak, best ${run.longest}`, value: String(run.current) },
    { label: 'Chapters here this week', value: device.thisWeek.toLocaleString() },
  ];

  return (
    <div className="space-y-14">
      <Figures items={tiles} />

      <ReadingMap
        days={days}
        latest={latest}
        activeDays={run.activeDays}
        readOn={readOn}
        onOpen={(id) => onNavigate('details', id)}
      />

      {resumable.length > 0 && (
        <Shelf
          title="Pick up where you left off"
          action={
            <button type="button" onClick={() => onNavigate('recent-reads')} className="btn min-h-0 h-8 px-3 text-gray-400 hover:text-white">
              Full history
            </button>
          }
        >
          {resumable.slice(0, 16).map((item) => (
            <HistoryCard
              key={item.id}
              item={{ ...item, image: item.cover }}
              onResume={() => void resumeReading(item, onNavigate)}
              onInfo={() => openSeries(item, onNavigate)}
            />
          ))}
        </Shelf>
      )}

      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-3">
        <Section title="Last 30 days" hint="chapters opened on this device" className={user ? 'lg:col-span-2' : 'lg:col-span-3'}>
          <Columns data={device.last30} unit="chapters" />
        </Section>
        {user && (
          <Section title="Recent activity" hint="from AniList">
            <div className="max-h-80 overflow-y-auto">
              <ActivityFeed activities={activity.slice(0, 15)} />
            </div>
          </Section>
        )}
      </div>
    </div>
  );
};

export default Overview;

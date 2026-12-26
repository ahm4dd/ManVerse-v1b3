import React, { useMemo, useState } from 'react';
import LiquidPill from '../../components/LiquidPill';
import { BarList, Columns, Figures, Section } from '../../components/Charts';
import GenreCard from '../../components/GenreCard';
import { deviceStats, libraryStats, titleOf } from '../../lib/library-analytics';
import { isProviderSource, providerShortLabel, type ProviderType, type Source } from '../../lib/providers';
import { readingLog } from '../../lib/reading-log';
import type { View } from '../../lib/navigation';
import type { LibraryEntry, LibraryStats } from './types';

interface StatsProps {
  stats: LibraryStats | null;
  entries: LibraryEntry[];
  /** Whether these series come from an AniList account or from this device. */
  onAniList: boolean;
  onNavigate: (view: View, data?: unknown) => void;
}

type StatsSource = 'library' | 'device';

const sources = (onAniList: boolean): ReadonlyArray<{ id: StatsSource; label: string }> => [
  { id: 'library', label: onAniList ? 'AniList library' : 'Your series' },
  { id: 'device', label: onAniList ? 'On this device' : 'Your reading' },
];

const COUNTRIES: Record<string, string> = {
  JP: 'Japan (manga)',
  KR: 'Korea (manhwa)',
  CN: 'China (manhua)',
  TW: 'Taiwan (manhua)',
};

const words = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, ' ');

const duration = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

const hours = (chapters: number) => Math.round((chapters * 5) / 60);

const SeriesRows: React.FC<{
  entries: LibraryEntry[];
  detail: (entry: LibraryEntry) => string;
  onNavigate: StatsProps['onNavigate'];
}> = ({ entries, detail, onNavigate }) =>
  entries.length === 0 ? (
    <p className="py-6 text-center text-sm text-gray-500">Nothing to show yet.</p>
  ) : (
    <ul className="space-y-1">
      {entries.map((entry) => (
        <li key={entry.media.id}>
          <button
            type="button"
            onClick={() => onNavigate('details', String(entry.media.id))}
            className="flex w-full items-center gap-3 row py-1.5 text-left"
          >
            <img
              src={entry.media.coverImage.large || entry.media.coverImage.extraLarge || ''}
              alt=""
              loading="lazy"
              decoding="async"
              className="book h-14 w-10 flex-none object-cover"
            />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-white">{titleOf(entry)}</span>
              <span className="block truncate text-xs text-gray-500">{detail(entry)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );

const SeriesStats: React.FC<StatsProps> = ({ stats, entries, onNavigate }) => {
  const mine = useMemo(() => libraryStats(entries), [entries]);
  const genres = useMemo(() => [...(stats?.genres ?? [])].sort((a, b) => b.count - a.count), [stats]);
  const covers = (genre: string) =>
    entries
      .filter((entry) => entry.media.genres?.includes(genre))
      .slice(0, 4)
      .map((entry) => entry.media.coverImage.extraLarge || entry.media.coverImage.large || '');

  if (!stats) return <p className="py-16 text-center text-gray-500">No statistics available yet.</p>;

  const insights = [
    mine.completionRate !== null &&
      `You finish ${Math.round(mine.completionRate * 100)}% of the series you either complete or drop.`,
    mine.scoreGap !== null &&
      (Math.abs(mine.scoreGap) < 2
        ? `Your scores match the AniList average across ${mine.rated} rated series.`
        : `You score ${Math.abs(mine.scoreGap).toFixed(1)} points ${mine.scoreGap > 0 ? 'higher' : 'lower'} than the AniList average across ${mine.rated} rated series.`),
    genres[0] && `${genres[0].genre} is your most read genre, on ${genres[0].count} titles.`,
    mine.planning > 0 &&
      `Your plan-to-read list holds ${mine.planning} series${mine.planningChapters ? `, at least ${mine.planningChapters.toLocaleString()} chapters or about ${hours(mine.planningChapters)} hours` : ''}.`,
    mine.remaining > 0 &&
      `${mine.remaining.toLocaleString()} released chapters are left in finished series you are reading, about ${hours(mine.remaining)} hours.`,
  ].filter((line): line is string => Boolean(line));

  const scores = [...(stats.scores ?? [])]
    .sort((a, b) => a.score - b.score)
    .map((row) => ({ label: String(row.score), value: row.count }));
  const years = [...(stats.releaseYears ?? [])]
    .sort((a, b) => a.year - b.year)
    .map((row) => ({ label: String(row.year), value: row.count }));

  const tiles = [
    { label: 'Titles', value: stats.count.toLocaleString() },
    { label: 'Chapters', value: stats.chaptersRead.toLocaleString() },
    { label: 'Volumes', value: stats.volumesRead.toLocaleString() },
    { label: 'Mean score', value: stats.meanScore ? stats.meanScore.toFixed(1) : '–' },
    { label: 'Score spread', value: stats.standardDeviation ? stats.standardDeviation.toFixed(1) : '–', hint: 'Standard deviation' },
    { label: 'Reading now', value: mine.reading.toLocaleString() },
  ];

  return (
    <div className="space-y-12">
      <Figures items={tiles} />

      {insights.length > 0 && (
        <Section title="What stands out">
          <ul className="max-w-3xl space-y-2.5 text-lg leading-snug text-gray-300">
            {insights.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Section>
      )}

      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
        {scores.length > 0 && (
          <Section title="Scores you give">
            <Columns data={scores} unit="series" ticks={scores.length} />
          </Section>
        )}
        {years.length > 0 && (
          <Section title="When your series began">
            <Columns data={years} unit="series" ticks={4} />
          </Section>
        )}
      </div>

      <div className="grid gap-x-12 gap-y-10 md:grid-cols-3">
        <Section title="Status">
          <BarList data={stats.statuses.map((row) => ({ label: words(row.status), value: row.count })).sort((a, b) => b.value - a.value)} />
        </Section>
        <Section title="Format">
          <BarList data={stats.formats.map((row) => ({ label: words(row.format), value: row.count })).sort((a, b) => b.value - a.value)} />
        </Section>
        <Section title="Where they come from">
          <BarList data={stats.countries.map((row) => ({ label: COUNTRIES[row.country] ?? row.country, value: row.count })).sort((a, b) => b.value - a.value)} />
        </Section>
      </div>

      {Boolean(stats.tags?.length || stats.staff?.length) && (
        <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
          {Boolean(stats.tags?.length) && (
            <Section title="Themes you return to" hint="AniList tags, by number of series">
              <BarList data={stats.tags!.slice(0, 12).map((row) => ({ label: row.name, value: row.count }))} />
            </Section>
          )}
          {Boolean(stats.staff?.length) && (
            <Section title="Creators you read most">
              <ul className="grid gap-3 sm:grid-cols-2">
                {stats.staff!.map((person) => (
                  <li key={person.id} className="flex min-w-0 items-center gap-3">
                    {person.image ? (
                      <img src={person.image} alt="" loading="lazy" decoding="async" className="h-11 w-11 flex-none rounded-full object-cover" />
                    ) : (
                      <span className="h-11 w-11 flex-none rounded-full bg-white/10" />
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-white">{person.name}</span>
                      <span className="block text-xs text-gray-500">
                        {person.count} series
                        {person.meanScore ? ` · ${person.meanScore.toFixed(0)}/100` : ''}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}

      <div className="grid gap-x-12 gap-y-10 md:grid-cols-3">
        <Section title="Longest journeys" hint="Most chapters read">
          <SeriesRows entries={mine.mostRead as LibraryEntry[]} detail={(entry) => `${entry.progress} chapters`} onNavigate={onNavigate} />
        </Section>
        <Section title="Your favourites" hint="Highest scored">
          <SeriesRows entries={mine.favorites as LibraryEntry[]} detail={(entry) => `${entry.score}/100`} onNavigate={onNavigate} />
        </Section>
        <Section title="Nearly finished" hint="Fewest chapters left">
          <SeriesRows
            entries={mine.nearlyDone as LibraryEntry[]}
            detail={(entry) => `${entry.media.chapters! - (entry.progress ?? 0)} left of ${entry.media.chapters}`}
            onNavigate={onNavigate}
          />
        </Section>
      </div>

      {genres.length > 0 && (
        <section>
          <h3 className="title mb-4 text-xl">Genres</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {genres.map((genre) => (
              <GenreCard
                key={genre.genre}
                genre={genre.genre}
                count={genre.count}
                meanScore={genre.meanScore ? Math.round(genre.meanScore) : 0}
                timeRead={genre.minutesRead}
                images={covers(genre.genre)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

const DeviceStats: React.FC = () => {
  const stats = useMemo(() => deviceStats(readingLog.get()), []);

  if (!stats.chapters) {
    return <p className="card p-10 text-center text-gray-400">Read a chapter and your habits show up here.</p>;
  }

  const tiles = [
    { label: 'Chapters opened', value: stats.chapters.toLocaleString() },
    { label: 'Time reading', value: duration(stats.seconds), hint: 'While the window was visible' },
    {
      label: 'Per chapter',
      value: stats.secondsPerChapter ? `${(stats.secondsPerChapter / 60).toFixed(1)}m` : '–',
    },
    { label: 'Active days', value: stats.activeDays.toLocaleString() },
    { label: 'Per active day', value: stats.perActiveDay.toFixed(1) },
    { label: 'Best day', value: stats.bestDay.toLocaleString(), hint: 'Most chapters' },
  ];

  return (
    <div className="space-y-12">
      <Figures items={tiles} />
      <Section title="Last 30 days">
        <Columns data={stats.last30} unit="chapters" />
      </Section>
      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
        <Section title="Which days you read">
          <Columns data={stats.weekday} unit="chapters" ticks={7} />
        </Section>
        <Section title="What time you read">
          <Columns data={stats.hour} unit="chapters" ticks={4} />
        </Section>
      </div>
      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
        <Section title="Series you opened most">
          <BarList data={stats.series} />
        </Section>
        <Section title="Sources you use">
          <BarList
            data={stats.sources.map((row) => ({
              label: isProviderSource(row.label as Source) ? providerShortLabel(row.label as ProviderType) : row.label,
              value: row.value,
            }))}
          />
        </Section>
      </div>
      <p className="text-xs text-gray-500">
        Counted from chapters opened in this app on this computer. It never leaves your device.
      </p>
    </div>
  );
};

const Stats: React.FC<StatsProps> = (props) => {
  const [source, setSource] = useState<StatsSource>('library');
  return (
    <div className="space-y-12">
      <div className="segmented" role="tablist" aria-label="Statistics source">
        {sources(props.onAniList).map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={source === id}
            data-active={source === id}
            onClick={() => setSource(id)}
            className="segment"
          >
            {source === id && <LiquidPill layoutId="stats-pill" />}
            <span className="relative">{label}</span>
          </button>
        ))}
      </div>
      <div key={source}>
        {source === 'library' ? <SeriesStats {...props} /> : <DeviceStats />}
      </div>
    </div>
  );
};

export default Stats;

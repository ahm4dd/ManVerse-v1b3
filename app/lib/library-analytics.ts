import { dayKey, daysAgo } from './dates';
import type { ReadingEvent } from './reading-log';

export interface AniListDay {
  date: number;
  amount: number;
}

export interface AnalyticsEntry {
  status?: string | null;
  score?: number | null;
  notes?: string | null;
  progress?: number | null;
  updatedAt?: number | null;
  media: {
    id: number;
    title: { romaji?: string | null; english?: string | null };
    coverImage?: { extraLarge?: string | null; large?: string | null; medium?: string | null };
    chapters?: number | null;
    averageScore?: number | null;
  };
}

export interface DayActivity {
  /** What the map is shaded by. */
  count: number;
  aniList: number;
  events: ReadingEvent[];
  /** Series whose library entry last changed that day. */
  updated: AnalyticsEntry[];
}

export const titleOf = (entry: AnalyticsEntry) =>
  entry.media.title.english || entry.media.title.romaji || 'Untitled';

const emptyDay = (): DayActivity => ({ count: 0, aniList: 0, events: [], updated: [] });

/**
 * One record per calendar day, from everything that says something was read.
 * A chapter read here usually syncs to AniList too, so the two are not added up.
 */
export function buildActivity(
  aniList: AniListDay[],
  events: ReadingEvent[],
  entries: AnalyticsEntry[],
): Map<string, DayActivity> {
  const days = new Map<string, DayActivity>();
  const day = (key: string) => {
    let value = days.get(key);
    if (!value) days.set(key, (value = emptyDay()));
    return value;
  };

  for (const point of aniList) {
    // AniList stamps days at midnight; noon keeps the date right in any time zone.
    day(dayKey((point.date + 43_200) * 1000)).aniList += point.amount;
  }
  for (const event of events) day(dayKey(event.at)).events.push(event);
  for (const entry of entries) {
    if (entry.updatedAt) day(dayKey(entry.updatedAt * 1000)).updated.push(entry);
  }
  for (const value of days.values()) {
    value.count = Math.max(value.aniList, value.events.length) || value.updated.length;
  }
  return days;
}

export function streaks(days: Map<string, DayActivity>, today = new Date()) {
  const active = (offset: number) => (days.get(dayKey(daysAgo(offset, today)))?.count ?? 0) > 0;

  // A streak is still alive until today has passed without reading.
  let current = 0;
  for (let offset = active(0) ? 0 : 1; active(offset); offset += 1) current += 1;

  let longest = 0;
  let run = 0;
  let activeDays = 0;
  for (let offset = 364; offset >= 0; offset -= 1) {
    if (active(offset)) {
      run += 1;
      activeDays += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }
  return { current, longest, activeDays };
}

export interface Tally {
  label: string;
  value: number;
}

const tally = <T,>(items: T[], keyOf: (item: T) => string): Tally[] => {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = keyOf(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
};

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function deviceStats(events: ReadingEvent[], today = new Date()) {
  const weekday = WEEKDAYS.map((label) => ({ label, value: 0 }));
  const hour = Array.from({ length: 24 }, (_, index) => ({ label: `${index}:00`, value: 0 }));
  const perDay = new Map<string, number>();
  let seconds = 0;
  let timed = 0;

  for (const event of events) {
    const date = new Date(event.at);
    weekday[(date.getDay() + 6) % 7].value += 1;
    hour[date.getHours()].value += 1;
    const key = dayKey(date);
    perDay.set(key, (perDay.get(key) ?? 0) + 1);
    if (event.seconds > 0) {
      seconds += event.seconds;
      timed += 1;
    }
  }

  const last30 = Array.from({ length: 30 }, (_, index) => {
    const date = daysAgo(29 - index, today);
    return {
      label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      value: perDay.get(dayKey(date)) ?? 0,
    };
  });

  return {
    chapters: events.length,
    seconds,
    secondsPerChapter: timed ? seconds / timed : 0,
    activeDays: perDay.size,
    bestDay: Math.max(0, ...perDay.values()),
    perActiveDay: perDay.size ? events.length / perDay.size : 0,
    weekday,
    hour,
    last30,
    thisWeek: last30.slice(-7).reduce((sum, point) => sum + point.value, 0),
    sources: tally(events, (event) => event.source),
    series: tally(events, (event) => event.title).slice(0, 8),
  };
}

export function libraryStats(entries: AnalyticsEntry[]) {
  const withStatus = (...statuses: string[]) =>
    entries.filter((entry) => statuses.includes(entry.status ?? ''));

  const completed = withStatus('COMPLETED').length;
  const dropped = withStatus('DROPPED').length;
  const finishedEither = completed + dropped;

  const planning = withStatus('PLANNING');
  const current = withStatus('CURRENT', 'REPEATING');
  const remaining = current.reduce(
    (sum, entry) => sum + Math.max(0, (entry.media.chapters ?? 0) - (entry.progress ?? 0)),
    0,
  );

  const rated = entries.filter((entry) => (entry.score ?? 0) > 0 && (entry.media.averageScore ?? 0) > 0);
  const scoreGap = rated.length
    ? rated.reduce((sum, entry) => sum + entry.score! - entry.media.averageScore!, 0) / rated.length
    : null;

  const top = (compare: (a: AnalyticsEntry, b: AnalyticsEntry) => number, keep: (e: AnalyticsEntry) => boolean) =>
    entries.filter(keep).sort(compare).slice(0, 5);

  return {
    completionRate: finishedEither ? completed / finishedEither : null,
    planning: planning.length,
    planningChapters: planning.reduce((sum, entry) => sum + (entry.media.chapters ?? 0), 0),
    reading: current.length,
    remaining,
    rated: rated.length,
    scoreGap,
    mostRead: top((a, b) => (b.progress ?? 0) - (a.progress ?? 0), (entry) => (entry.progress ?? 0) > 0),
    favorites: top((a, b) => (b.score ?? 0) - (a.score ?? 0), (entry) => (entry.score ?? 0) > 0),
    nearlyDone: top(
      (a, b) =>
        a.media.chapters! - (a.progress ?? 0) - (b.media.chapters! - (b.progress ?? 0)),
      (entry) =>
        ['CURRENT', 'PAUSED'].includes(entry.status ?? '') &&
        (entry.media.chapters ?? 0) > (entry.progress ?? 0),
    ),
  };
}

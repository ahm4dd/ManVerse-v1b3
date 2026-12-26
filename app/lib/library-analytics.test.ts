import { describe, expect, it } from 'vitest';
import { dayKey, daysAgo } from './dates';
import { buildActivity, deviceStats, libraryStats, streaks, type AnalyticsEntry } from './library-analytics';
import type { ReadingEvent } from './reading-log';

const today = new Date(2026, 5, 15, 12);
const at = (offset: number, hour = 12) => daysAgo(offset, today).getTime() + hour * 3_600_000;

const event = (offset: number, extra: Partial<ReadingEvent> = {}): ReadingEvent => ({
  at: at(offset),
  series: '1',
  title: 'One',
  image: '',
  chapter: '1',
  chapterId: `c${offset}`,
  source: 'AsuraScans',
  seconds: 0,
  ...extra,
});

const entry = (extra: Partial<AnalyticsEntry>): AnalyticsEntry => ({
  media: { id: 1, title: { romaji: 'One' } },
  ...extra,
});

describe('reading activity', () => {
  it('does not count a chapter twice when it was read here and synced', () => {
    const days = buildActivity(
      [{ date: Math.floor(daysAgo(0, today).getTime() / 1000), amount: 3 }],
      [event(0), event(0, { chapterId: 'other' })],
      [],
    );
    expect(days.get(dayKey(today))?.count).toBe(3);
  });

  it('falls back to library changes when nothing else covers a day', () => {
    const days = buildActivity([], [], [entry({ updatedAt: at(2) / 1000 })]);
    expect(days.get(dayKey(daysAgo(2, today)))?.count).toBe(1);
  });

  it('keeps a streak alive until the day is over', () => {
    const days = buildActivity([], [event(1), event(2), event(3), event(10)], []);
    expect(streaks(days, today)).toEqual({ current: 3, longest: 3, activeDays: 4 });
  });

  it('summarizes what was read on this device', () => {
    const stats = deviceStats([event(0, { seconds: 100 }), event(0, { seconds: 200 }), event(40)], today);
    expect(stats.chapters).toBe(3);
    expect(stats.seconds).toBe(300);
    expect(stats.secondsPerChapter).toBe(150);
    expect(stats.thisWeek).toBe(2);
    expect(stats.bestDay).toBe(2);
    expect(stats.series).toEqual([{ label: 'One', value: 3 }]);
  });

  it('compares your scores with everyone else and measures the backlog', () => {
    const media = (chapters: number, averageScore: number) => ({
      id: chapters,
      title: {},
      chapters,
      averageScore,
    });
    const stats = libraryStats([
      entry({ status: 'COMPLETED', score: 90, progress: 10, media: media(10, 70) }),
      entry({ status: 'DROPPED', score: 50, progress: 2, media: media(20, 60) }),
      entry({ status: 'CURRENT', progress: 4, media: media(12, 0) }),
      entry({ status: 'PLANNING', media: media(30, 80) }),
    ]);
    expect(stats.completionRate).toBe(0.5);
    expect(stats.scoreGap).toBe(5);
    expect(stats.remaining).toBe(8);
    expect(stats.planningChapters).toBe(30);
  });
});

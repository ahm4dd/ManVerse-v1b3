/** A moment of reading, from this device or reported by AniList. */
export interface Moment<Item> {
  key: string;
  at: number;
  title: string;
  image: string;
  origin: 'device' | 'anilist';
  /** Chapters covered, as numbers when they are known. */
  chapters: number[];
  /** What happened when it was not a chapter, such as "completed". */
  event?: string;
  source?: string;
  seconds: number;
  item: Item;
}

export interface Sitting<Item> extends Moment<Item> {
  /** When the first of the merged moments happened. */
  from: number;
}

export interface DiaryDay<Item> {
  key: string;
  at: number;
  chapters: number;
  seconds: number;
  sittings: Sitting<Item>[];
}

/**
 * Turns moments into diary days. Chapters of one series read on one day become a single
 * line, because that is how people remember it: "Frieren, chapters 34 to 38".
 * Moments must already be in the order they should be shown.
 */
export function diary<Item>(moments: Moment<Item>[], dayOf: (at: number) => string): DiaryDay<Item>[] {
  const days: DiaryDay<Item>[] = [];
  for (const moment of moments) {
    const key = dayOf(moment.at);
    let day = days.at(-1);
    if (day?.key !== key) {
      day = { key, at: moment.at, chapters: 0, seconds: 0, sittings: [] };
      days.push(day);
    }
    day!.seconds += moment.seconds;
    const same = day!.sittings.find(
      (sitting) => sitting.title === moment.title && sitting.origin === moment.origin && !sitting.event && !moment.event,
    );
    if (!same) {
      day!.sittings.push({ ...moment, chapters: [...moment.chapters], from: moment.at });
      continue;
    }
    same.chapters = [...new Set([...same.chapters, ...moment.chapters])];
    same.seconds += moment.seconds;
    same.from = Math.min(same.from, moment.at);
    same.at = Math.max(same.at, moment.at);
  }
  for (const day of days) {
    day.chapters = day.sittings.reduce((sum, sitting) => sum + sitting.chapters.length, 0);
  }
  return days;
}

/** "Chapter 7", "Chapters 34 to 38", or "Chapters 3, 9 and 12" when there are gaps. */
export function chapterPhrase(chapters: number[]): string {
  const sorted = [...new Set(chapters)].sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  if (sorted.length === 1) return `Chapter ${sorted[0]}`;
  const runs = sorted.every((value, index) => index === 0 || value - sorted[index - 1] <= 1);
  if (runs) return `Chapters ${sorted[0]} to ${sorted.at(-1)}`;
  if (sorted.length <= 4) return `Chapters ${sorted.slice(0, -1).join(', ')} and ${sorted.at(-1)}`;
  return `${sorted.length} chapters, ${sorted[0]} to ${sorted.at(-1)}`;
}

/** AniList reports progress as "12" or "10 - 12". */
export function chaptersFromProgress(progress: string | number | null | undefined): number[] {
  const [first, last = first] = String(progress ?? '')
    .split(' - ')
    .map((part) => Number.parseFloat(part));
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return [];
  if (last - first > 500) return [first, last];
  return Array.from({ length: Math.floor(last - first) + 1 }, (_, index) => first + index);
}

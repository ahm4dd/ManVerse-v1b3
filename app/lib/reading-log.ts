/**
 * A record of every chapter opened on this device, for history and statistics.
 * The resume list (`lib/history`) keeps one entry per series; this keeps them all.
 */
export interface ReadingEvent {
  at: number;
  series: string;
  title: string;
  image: string;
  chapter: string;
  chapterId: string;
  source: string;
  /** Time the chapter was on screen with the window visible. */
  seconds: number;
}

const KEY = 'manverse_reading_log_v1';
const LIMIT = 4000;
const SAME_SITTING_MS = 6 * 60 * 60 * 1000;

interface ResumeEntry {
  seriesId: string;
  anilistId?: string;
  seriesTitle: string;
  seriesImage: string;
  chapterId: string;
  chapterNumber: string;
  source: string;
  timestamp: number;
}

const read = (): ReadingEvent[] | null => {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as ReadingEvent[]) : null;
  } catch {
    return null;
  }
};

const latest = (events: ReadingEvent[], matches: (event: ReadingEvent) => boolean) => {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (matches(events[index])) return events[index];
  }
  return undefined;
};

const write = (events: ReadingEvent[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(events.slice(-LIMIT)));
  } catch {
    // Storage is full or unavailable; statistics simply miss this entry.
  }
};

/** The chapter last recorded, so turning its pages does not re-read the whole log. */
let sitting: { series: string; chapterId: string; at: number } | null = null;

const toEvent = (entry: ResumeEntry): ReadingEvent => ({
  at: entry.timestamp,
  series: entry.anilistId || entry.seriesId,
  title: entry.seriesTitle,
  image: entry.seriesImage,
  chapter: entry.chapterNumber,
  chapterId: entry.chapterId,
  source: entry.source,
  seconds: 0,
});

export const readingLog = {
  /** Oldest first. The first call on an older install starts from the resume list. */
  get(): ReadingEvent[] {
    const stored = read();
    if (stored) return stored;
    let seed: ReadingEvent[] = [];
    try {
      const resume = JSON.parse(localStorage.getItem('manverse_history') || '[]') as ResumeEntry[];
      seed = resume.map(toEvent).sort((a, b) => a.at - b.at);
    } catch {
      // No usable resume list; start empty.
    }
    write(seed);
    return seed;
  },

  record(entry: ResumeEntry): void {
    const next = toEvent(entry);
    if (
      sitting?.series === next.series &&
      sitting.chapterId === next.chapterId &&
      next.at - sitting.at < SAME_SITTING_MS
    ) {
      return;
    }
    sitting = { series: next.series, chapterId: next.chapterId, at: next.at };
    const events = readingLog.get();
    const recent = latest(events, (event) => event.series === next.series && event.chapterId === next.chapterId);
    if (recent && next.at - recent.at < SAME_SITTING_MS) return;
    write([...events, next]);
  },

  /** Drops a series the reader cleared from their history. */
  forget(ids: Array<string | undefined>, title?: string): void {
    const gone = new Set(ids.filter(Boolean));
    const name = title?.toLowerCase();
    sitting = null;
    write(readingLog.get().filter((event) => !gone.has(event.series) && event.title.toLowerCase() !== name));
  },

  clear(): void {
    sitting = null;
    write([]);
  },

  addTime(chapterId: string, seconds: number): void {
    if (seconds <= 0) return;
    const events = readingLog.get();
    const target = latest(events, (event) => event.chapterId === chapterId);
    if (!target) return;
    target.seconds += Math.round(seconds);
    write(events);
  },
};

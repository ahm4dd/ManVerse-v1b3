import { describe, expect, it } from 'vitest';
import { chapterPhrase, chaptersFromProgress, diary, type Moment } from './diary';

const moment = (title: string, at: number, chapter: number, extra: Partial<Moment<null>> = {}): Moment<null> => ({
  key: `${title}-${at}`,
  at,
  title,
  image: '',
  origin: 'device',
  chapters: [chapter],
  seconds: 60,
  item: null,
  ...extra,
});
const dayOf = (at: number) => String(Math.floor(at / 100));

describe('diary', () => {
  it('folds the chapters of one series on one day into a single line', () => {
    const [day, ...rest] = diary([moment('Frieren', 30, 36), moment('Berserk', 20, 1), moment('Frieren', 10, 35)], dayOf);
    expect(rest).toHaveLength(0);
    expect(day.sittings.map((sitting) => sitting.title)).toEqual(['Frieren', 'Berserk']);
    expect(day.sittings[0]).toMatchObject({ chapters: [36, 35], from: 10, at: 30, seconds: 120 });
    expect(day.chapters).toBe(3);
  });

  it('keeps days, AniList reports and finished series apart', () => {
    const days = diary(
      [
        moment('Frieren', 130, 37),
        moment('Frieren', 30, 36),
        moment('Frieren', 20, 36, { origin: 'anilist' }),
        moment('Frieren', 10, 0, { origin: 'anilist', chapters: [], event: 'completed' }),
      ],
      dayOf,
    );
    expect(days.map((day) => day.sittings.length)).toEqual([1, 3]);
  });
});

describe('chapter wording', () => {
  it('names runs and gaps', () => {
    expect(chapterPhrase([7])).toBe('Chapter 7');
    expect(chapterPhrase([36, 34, 35])).toBe('Chapters 34 to 36');
    expect(chapterPhrase([3, 9, 12])).toBe('Chapters 3, 9 and 12');
    expect(chapterPhrase([1, 5, 9, 14, 20])).toBe('5 chapters, 1 to 20');
  });

  it('reads AniList progress ranges', () => {
    expect(chaptersFromProgress('10 - 12')).toEqual([10, 11, 12]);
    expect(chaptersFromProgress(5)).toEqual([5]);
    expect(chaptersFromProgress(null)).toEqual([]);
  });
});

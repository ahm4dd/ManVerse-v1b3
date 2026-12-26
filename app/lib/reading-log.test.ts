import { beforeEach, describe, expect, it } from 'vitest';
import { history } from './history';
import { Providers } from './providers';
import { readingLog } from './reading-log';

const chapter = (seriesId: string, chapterId: string) => ({
  seriesId,
  seriesTitle: `Series ${seriesId}`,
  seriesImage: '',
  chapterId,
  chapterNumber: '1',
  chapterTitle: 'One',
  source: Providers.AsuraScans,
});

describe('reading log', () => {
  beforeEach(() => {
    localStorage.clear();
    readingLog.clear();
  });

  it('keeps every chapter, once per sitting', () => {
    history.add(chapter('a', '1'));
    history.add(chapter('a', '1'));
    history.add(chapter('a', '2'));
    history.add(chapter('a', '1'));
    expect(readingLog.get().map((event) => event.chapterId)).toEqual(['1', '2']);
  });

  it('forgets a series when its history is cleared', () => {
    history.add(chapter('a', '1'));
    history.add(chapter('b', '1'));
    history.clearSeries({ seriesId: 'a', title: 'Series a' });
    expect(readingLog.get().map((event) => event.series)).toEqual(['b']);
  });
});

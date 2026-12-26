import { describe, expect, it } from 'vitest';
import type { Series, SeriesDetails } from '../../types';
import { buildProviderSearchTerms, providerFallbackTerms, rankProviderResults, searchByNames } from './provider-search';

describe('buildProviderSearchTerms', () => {
  it('searches the English title before romaji and synonyms', () => {
    const details = {
      title: 'Hoegwihan Cheonjae Heonteo',
      titles: { english: 'The Returner’s Path', romaji: 'Hoegwihan Cheonjae Heonteo', native: '회귀한 천재' },
      synonyms: ['El camino del regresado'],
    } as SeriesDetails;

    expect(buildProviderSearchTerms(details)).toEqual([
      'The Returner’s Path',
      'Hoegwihan Cheonjae Heonteo',
      'El camino del regresado',
      '회귀한 천재',
    ]);
  });
});

describe('providerFallbackTerms', () => {
  it('tries English-looking synonyms before the romanised title', () => {
    const details = {
      title: 'SSS-Class Revival Hunter',
      titles: { english: 'SSS-Class Revival Hunter', romaji: 'SSS-geup Jugeoya Saneun Hunter', native: 'SSS급 죽어야 사는 헌터' },
      synonyms: ['SSS급 자살헌터', 'SSS-Class Suicide Hunter'],
    } as SeriesDetails;

    expect(providerFallbackTerms(details)).toEqual([
      'SSS-Class Revival Hunter',
      'SSS-Class Suicide Hunter',
      'SSS-geup Jugeoya Saneun Hunter',
    ]);
  });
});

describe('searchByNames', () => {
  const hit = (title: string) => ({ id: title, title }) as Series;
  const names = ['Temppal', 'Overgeared'];

  it('moves on to the next name when the first finds only lookalikes', async () => {
    const asked: string[] = [];
    const outcome = await searchByNames(async (term) => {
      asked.push(term);
      return term === 'Overgeared' ? [hit('Overgeared')] : [hit('Temple of Dogs')];
    }, names);
    expect(asked).toEqual(names);
    expect(outcome.results.map((series) => series.title)).toContain('Overgeared');
  });

  it('asks once when the first name finds the series', async () => {
    const asked: string[] = [];
    await searchByNames(async (term) => {
      asked.push(term);
      return [hit('Temppal')];
    }, names);
    expect(asked).toEqual(['Temppal']);
  });

  it('stops at a failure and reports it', async () => {
    const outcome = await searchByNames(async () => {
      throw new Error('down');
    }, names);
    expect(outcome.tried).toEqual([]);
    expect(outcome.error).toBeInstanceOf(Error);
  });
});

describe('rankProviderResults', () => {
  it('prefers the copy that goes further when two share a title', () => {
    const series = (id: string, title: string, latestChapter: string) =>
      ({ id, title, latestChapter, image: '', status: '', rating: '', source: 'MangaFire' }) as Series;
    const ranked = rankProviderResults(
      [
        series('coloured', 'Made in Abyss', 'Chapter 52'),
        series('spin-off', 'Made in Abyss Official Anthology', 'Chapter 160'),
        series('original', 'Made in Abyss', 'Chapter 74.5'),
      ],
      ['Made in Abyss'],
    );
    expect(ranked.map((entry) => entry.id)).toEqual(['original', 'coloured', 'spin-off']);
  });
});

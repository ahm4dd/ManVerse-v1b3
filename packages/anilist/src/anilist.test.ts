import { describe, expect, it } from 'vitest';
import {
  AniListAuthError,
  AniListError,
  AniListMangaSchema,
  AniListRateLimitError,
  PageInfoSchema,
} from './types.ts';
import { RateLimiter } from './utils/rate-limiter.ts';
import { retryWithBackoff } from './utils/retry.ts';

describe('RateLimiter (FIFO serialized)', () => {
  it('enforces maxRequests per window strictly across concurrent callers', async () => {
    const limiter = new RateLimiter({ maxRequests: 2, window: 120 });
    const acquiredAt: number[] = [];
    const start = Date.now();

    await Promise.all(
      Array.from({ length: 6 }, async () => {
        await limiter.waitForSlot();
        acquiredAt.push(Date.now() - start);
      }),
    );

    expect(acquiredAt.length).toBe(6);
    // First 2 run immediately; 3rd & 4th wait >= ~100ms; 5th & 6th wait >= ~200ms.
    expect(acquiredAt[2]).toBeGreaterThanOrEqual(100);
    expect(acquiredAt[4]).toBeGreaterThanOrEqual(210);
  });
});

describe('retryWithBackoff', () => {
  it('does not retry AniListAuthError or non-429 4xx errors', async () => {
    let authCalls = 0;
    await expect(
      retryWithBackoff(
        async () => {
          authCalls += 1;
          throw new AniListAuthError('unauthorized');
        },
        { maxAttempts: 3, initialDelay: 1 },
      ),
    ).rejects.toThrow('unauthorized');
    expect(authCalls).toBe(1);

    let badReqCalls = 0;
    await expect(
      retryWithBackoff(
        async () => {
          badReqCalls += 1;
          throw new AniListError('bad request', 'HTTP_ERROR', 400);
        },
        { maxAttempts: 3, initialDelay: 1 },
      ),
    ).rejects.toThrow('bad request');
    expect(badReqCalls).toBe(1);
  });

  it('retries 429 rate-limit errors honoring retryAfter', async () => {
    let attempts = 0;
    const start = Date.now();

    const value = await retryWithBackoff(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new AniListRateLimitError('slow down', 0.08);
        }
        return 'ok';
      },
      { maxAttempts: 3, initialDelay: 10, maxDelay: 500 },
    );

    expect(value).toBe('ok');
    expect(attempts).toBe(2);
    expect(Date.now() - start).toBeGreaterThanOrEqual(65);
  });
});

describe('PageInfoSchema', () => {
  it('accepts null total and lastPage from AniList responses', () => {
    const parsed = PageInfoSchema.parse({
      total: null,
      currentPage: 1,
      lastPage: null,
      hasNextPage: true,
      perPage: 20,
    });
    expect(parsed.total).toBeNull();
    expect(parsed.lastPage).toBeNull();
    expect(parsed.hasNextPage).toBe(true);
  });
});

describe('AniListMangaSchema.stats', () => {
  const baseManga = {
    id: 105398,
    title: {
      romaji: 'Solo Leveling',
      english: 'Solo Leveling',
      native: '나 혼자만 레벨업',
    },
    description: 'Action fantasy.',
    coverImage: {
      large: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx105398.jpg',
    },
    status: 'FINISHED' as const,
    format: 'MANGA' as const,
    chapters: 179,
    volumes: 12,
    genres: ['Action', 'Fantasy'],
    averageScore: 85,
    popularity: 250000,
    favourites: 15000,
    siteUrl: 'https://anilist.co/manga/105398',
  };

  it('parses full 10..100 score distributions and status distributions', () => {
    const scoreDistribution = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((score) => ({
      score,
      amount: score * 12,
    }));
    const statusDistribution = [
      { status: 'CURRENT', amount: 1200 },
      { status: 'COMPLETED', amount: 9500 },
      { status: 'PLANNING', amount: 4200 },
    ];

    const parsed = AniListMangaSchema.parse({
      ...baseManga,
      stats: {
        scoreDistribution,
        statusDistribution,
      },
    });

    expect(parsed.stats?.scoreDistribution).toEqual(scoreDistribution);
    expect(parsed.stats?.statusDistribution).toEqual(statusDistribution);
  });

  it('accepts stats: null', () => {
    const parsed = AniListMangaSchema.parse({
      ...baseManga,
      stats: null,
    });
    expect(parsed.stats).toBeNull();
  });

  it('normalizes scoreDistribution: null and statusDistribution: null to empty arrays', () => {
    const parsed = AniListMangaSchema.parse({
      ...baseManga,
      stats: {
        scoreDistribution: null,
        statusDistribution: null,
      },
    });
    expect(parsed.stats?.scoreDistribution).toEqual([]);
    expect(parsed.stats?.statusDistribution).toEqual([]);
  });

  it('parses empty distribution arrays and filters null array items', () => {
    const emptyParsed = AniListMangaSchema.parse({
      ...baseManga,
      stats: {
        scoreDistribution: [],
        statusDistribution: [],
      },
    });
    expect(emptyParsed.stats?.scoreDistribution).toEqual([]);
    expect(emptyParsed.stats?.statusDistribution).toEqual([]);

    const nullItemsParsed = AniListMangaSchema.parse({
      ...baseManga,
      stats: {
        scoreDistribution: [null, { score: 80, amount: 42 }, null],
        statusDistribution: [{ status: 'CURRENT', amount: 10 }, null],
      },
    });
    expect(nullItemsParsed.stats?.scoreDistribution).toEqual([{ score: 80, amount: 42 }]);
    expect(nullItemsParsed.stats?.statusDistribution).toEqual([{ status: 'CURRENT', amount: 10 }]);
  });

  it('parses +18 / adult or sparse AniList responses with null recommendations and null metadata fields', () => {
    const parsed = AniListMangaSchema.parse({
      id: 166581,
      title: {
        romaji: null,
        english: 'MILF Hunter in Another World',
        native: null,
        userPreferred: null,
      },
      synonyms: [null, 'Alt Title'],
      description: null,
      coverImage: {
        extraLarge: null,
        large: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/166581.jpg',
        medium: null,
        color: null,
      },
      bannerImage: null,
      status: null,
      format: null,
      chapters: null,
      volumes: null,
      genres: ['Action', null, 'Hentai'],
      tags: [{ id: 1, name: 'Isekai', rank: null, isMediaSpoiler: null }, null],
      averageScore: null,
      popularity: null,
      favourites: null,
      rankings: [{ id: 1, rank: 10, type: null, allTime: null, context: null }, null],
      characters: {
        edges: [null, { role: null, node: { id: null, name: { full: null }, image: null } }],
      },
      staff: null,
      recommendations: {
        nodes: [
          {
            mediaRecommendation: {
              id: 2001,
              title: { romaji: 'Valid Rec', english: null, native: null },
              coverImage: { large: 'https://s4.anilist.co/rec.jpg', medium: null },
              genres: ['Fantasy', null],
            },
          },
          { mediaRecommendation: null },
          null,
        ],
      },
      siteUrl: null,
    });

    expect(parsed.id).toBe(166581);
    expect(parsed.title.romaji).toBe('');
    expect(parsed.title.english).toBe('MILF Hunter in Another World');
    expect(parsed.coverImage.large).toBe(
      'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/166581.jpg',
    );
    expect(parsed.coverImage.extraLarge).toBeUndefined();
    expect(parsed.genres).toEqual(['Action', 'Hentai']);
    expect(parsed.recommendations?.nodes).toHaveLength(1);
    expect(parsed.recommendations?.nodes[0]?.mediaRecommendation.id).toBe(2001);
    expect(parsed.siteUrl).toBeUndefined();
  });
});

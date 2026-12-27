import { z } from 'zod';

/**
 * AniList TypeScript types and Zod schemas
 * Following ManVerse patterns: Zod-first validation at all boundaries
 */

// ---------- Authentication ----------

export const AuthTokenSchema = z.object({
  accessToken: z.string(),
  tokenType: z.string().default('Bearer'),
  expiresIn: z.number(), // seconds
  expiresAt: z.number(), // Unix timestamp
});

export type AuthToken = z.infer<typeof AuthTokenSchema>;

// ---------- User ----------

export const AniListUserSchema = z.object({
  id: z.number(),
  name: z.string(),
  avatar: z
    .object({
      large: z.url().optional(),
      medium: z.url().optional(),
    })
    .optional(),
  bannerImage: z.url().nullable().optional(),
  about: z.string().nullable().optional(),
});

export type AniListUser = z.infer<typeof AniListUserSchema>;

// ---------- Manga/Media ----------

const FuzzyDateSchema = z
  .object({
    year: z.number().nullable(),
    month: z.number().nullable(),
    day: z.number().nullable(),
  })
  .nullable();

const NullableUrlSchema = z
  .string()
  .nullish()
  .transform((v) => v || undefined)
  .optional();

const TitleSchema = z.object({
  romaji: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
  english: z
    .string()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  native: z
    .string()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  userPreferred: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined)
    .optional(),
});

const CoverImageSchema = z.object({
  extraLarge: NullableUrlSchema,
  large: NullableUrlSchema,
  medium: NullableUrlSchema,
  color: z.string().nullable().optional(),
});

const NextAiringEpisodeSchema = z.object({
  airingAt: z.number(),
  timeUntilAiring: z.number(),
  episode: z.number(),
});

const StaffEdgeSchema = z.object({
  role: z.string().nullish().transform((v) => v ?? ''),
  node: z.object({
    id: z
      .number()
      .nullable()
      .optional()
      .transform((v) => v ?? undefined)
      .optional(),
    name: z.object({
      full: z.string().nullish().transform((v) => v ?? ''),
    }),
    image: z
      .object({
        large: NullableUrlSchema,
        medium: NullableUrlSchema,
      })
      .nullable()
      .optional()
      .transform((v) => v ?? undefined)
      .optional(),
  }),
});

const CharacterEdgeSchema = z.object({
  role: z.string().nullish().transform((v) => v ?? ''),
  node: z.object({
    id: z
      .number()
      .nullable()
      .optional()
      .transform((v) => v ?? undefined)
      .optional(),
    name: z.object({
      full: z.string().nullish().transform((v) => v ?? ''),
    }),
    image: z
      .object({
        large: NullableUrlSchema,
        medium: NullableUrlSchema,
      })
      .nullable()
      .optional()
      .transform((v) => v ?? undefined)
      .optional(),
  }),
});

const MediaListEntryPreviewSchema = z.object({
  id: z.number(),
  status: z.string().nullable().optional(),
  progress: z.number().nullable().optional(),
  score: z.number().nullable().optional(),
  startedAt: FuzzyDateSchema.optional(),
  completedAt: FuzzyDateSchema.optional(),
  repeat: z.number().nullable().optional(),
  notes: z.string().nullable().optional(),
});

export const MediaStatusSchema = z.enum([
  'FINISHED',
  'RELEASING',
  'NOT_YET_RELEASED',
  'CANCELLED',
  'HIATUS',
]);

export const MediaFormatSchema = z.enum(['MANGA', 'NOVEL', 'ONE_SHOT', 'MANHWA', 'MANHUA']);

const SafeMediaStatusSchema = z.preprocess(
  (v) => (typeof v === 'string' && MediaStatusSchema.safeParse(v).success ? v : null),
  MediaStatusSchema.nullable(),
);

const SafeMediaFormatSchema = z.preprocess(
  (v) => (typeof v === 'string' && MediaFormatSchema.safeParse(v).success ? v : null),
  MediaFormatSchema.nullable(),
);

const NullableRecommendationMediaSchema = z
  .object({
    id: z.number(),
    title: TitleSchema,
    coverImage: CoverImageSchema.nullable().optional().transform((v) => v ?? {}),
    bannerImage: z.string().nullable().optional(),
    status: SafeMediaStatusSchema.optional(),
    averageScore: z.number().nullable().optional(),
    genres: z
      .array(z.string().nullable())
      .nullish()
      .transform((v) => (v ?? []).filter((g): g is string => typeof g === 'string' && g.length > 0)),
    format: SafeMediaFormatSchema.optional(),
    chapters: z.number().nullable().optional(),
    volumes: z.number().nullable().optional(),
    updatedAt: z.number().nullable().optional(),
    countryOfOrigin: z.string().nullable().optional(),
    nextAiringEpisode: NextAiringEpisodeSchema.nullable().optional(),
  })
  .loose();

export const AniListMangaSchema = z.object({
  id: z.number(),
  idMal: z.number().nullable().optional(), // MyAnimeList ID
  title: TitleSchema,
  synonyms: z
    .array(z.string().nullable())
    .nullish()
    .transform((v) => (v ?? []).filter((s): s is string => typeof s === 'string')),
  description: z.string().nullable().optional().transform((v) => v ?? null),
  coverImage: CoverImageSchema.nullable().optional().transform((v) => v ?? {}),
  bannerImage: NullableUrlSchema.nullable().transform((v) => v ?? null),
  status: SafeMediaStatusSchema.optional().transform((v) => v ?? null),
  format: SafeMediaFormatSchema.optional().transform((v) => v ?? null),
  chapters: z.number().nullable().optional().transform((v) => v ?? null),
  volumes: z.number().nullable().optional().transform((v) => v ?? null),
  genres: z
    .array(z.string().nullable())
    .nullish()
    .transform((v) => (v ?? []).filter((g): g is string => typeof g === 'string' && g.length > 0)),
  tags: z
    .array(
      z
        .object({
          id: z.number(),
          name: z.string(),
          rank: z.number().nullable().optional().transform((v) => v ?? 0), // Relevance 0-100
          isMediaSpoiler: z
            .boolean()
            .nullable()
            .optional()
            .transform((v) => v ?? undefined)
            .optional(),
        })
        .nullable(),
    )
    .nullish()
    .transform((v) =>
      v === undefined ? undefined : (v ?? []).filter((t): t is NonNullable<typeof t> => Boolean(t)),
    )
    .optional(),
  averageScore: z.number().nullable().optional().transform((v) => v ?? null), // 0-100
  meanScore: z.number().nullable().optional(),
  popularity: z.number().nullable().optional().transform((v) => v ?? 0),
  favourites: z.number().nullable().optional().transform((v) => v ?? 0),
  source: z.string().nullable().optional(),
  updatedAt: z.number().nullable().optional(),
  countryOfOrigin: z.string().nullable().optional(),
  nextAiringEpisode: NextAiringEpisodeSchema.nullable().optional(),
  rankings: z
    .array(
      z
        .object({
          id: z.number(),
          rank: z.number(),
          type: z.string().nullable().optional().transform((v) => v ?? undefined).optional(),
          allTime: z.boolean().nullable().optional().transform((v) => v ?? undefined).optional(),
          context: z.string().nullable().optional().transform((v) => v ?? undefined).optional(),
        })
        .nullable(),
    )
    .nullish()
    .transform((v) =>
      v === undefined ? undefined : (v ?? []).filter((r): r is NonNullable<typeof r> => Boolean(r)),
    )
    .optional(),
  stats: z
    .object({
      scoreDistribution: z
        .array(
          z
            .object({
              score: z.number(),
              amount: z.number(),
            })
            .nullable(),
        )
        .nullish()
        .transform((v) =>
          (v ?? []).filter((item): item is NonNullable<typeof item> => Boolean(item)),
        ),
      statusDistribution: z
        .array(
          z
            .object({
              status: z.string(),
              amount: z.number(),
            })
            .nullable(),
        )
        .nullish()
        .transform((v) =>
          (v ?? []).filter((item): item is NonNullable<typeof item> => Boolean(item)),
        ),
    })
    .nullish(),
  characters: z
    .object({
      edges: z
        .array(CharacterEdgeSchema.nullable())
        .nullish()
        .transform((v) => (v ?? []).filter((edge): edge is NonNullable<typeof edge> => Boolean(edge?.node))),
    })
    .nullish()
    .transform((v) => v ?? undefined)
    .optional(),
  staff: z
    .object({
      edges: z
        .array(StaffEdgeSchema.nullable())
        .nullish()
        .transform((v) => (v ?? []).filter((edge): edge is NonNullable<typeof edge> => Boolean(edge?.node))),
    })
    .nullish()
    .transform((v) => v ?? undefined)
    .optional(),
  mediaListEntry: MediaListEntryPreviewSchema.nullable().optional(),
  recommendations: z
    .object({
      nodes: z
        .array(
          z
            .object({
              mediaRecommendation: NullableRecommendationMediaSchema.nullable().optional(),
            })
            .nullable(),
        )
        .nullish()
        .transform((v) =>
          (v ?? []).filter(
            (node): node is { mediaRecommendation: z.infer<typeof NullableRecommendationMediaSchema> } =>
              Boolean(node?.mediaRecommendation),
          ),
        ),
    })
    .nullish()
    .transform((v) => v ?? undefined)
    .optional(),
  startDate: FuzzyDateSchema.optional(),
  endDate: FuzzyDateSchema.optional(),
  siteUrl: NullableUrlSchema,
});

export type AniListManga = z.infer<typeof AniListMangaSchema>;

const AniListMangaListSchema = z.object({
  id: z.number(),
  title: TitleSchema,
  coverImage: CoverImageSchema.nullable().optional().transform((v) => v ?? undefined),
  bannerImage: z.string().nullable().optional(),
  status: SafeMediaStatusSchema.optional(),
  format: SafeMediaFormatSchema.optional(),
  chapters: z.number().nullable().optional(),
  volumes: z.number().nullable().optional(),
  genres: z
    .array(z.string().nullable())
    .nullish()
    .transform((v) => (v ?? []).filter((g): g is string => typeof g === 'string' && g.length > 0)),
  averageScore: z.number().nullable().optional(),
  updatedAt: z.number().nullable().optional(),
  countryOfOrigin: z.string().nullable().optional(),
});

// ---------- Media List ----------

export const MediaListStatusSchema = z.enum([
  'CURRENT', // Reading
  'PLANNING', // Plan to Read
  'COMPLETED', // Completed
  'PAUSED', // On Hold
  'DROPPED', // Dropped
  'REPEATING', // Re-reading
]);

export type MediaListStatus = z.infer<typeof MediaListStatusSchema>;

export const MediaListEntrySchema = z.object({
  id: z.number(),
  mediaId: z.number(),
  status: MediaListStatusSchema,
  score: z.number().nullable(), // User's rating (0-100)
  progress: z.number().nullable().optional().transform((value) => value ?? 0), // Chapters read
  progressVolumes: z.number().nullable(),
  repeat: z.number().nullable().optional().transform((value) => value ?? 0), // Re-read count
  priority: z.number().nullable(), // 0-5
  private: z.boolean().optional(),
  notes: z.string().nullable(),
  hiddenFromStatusLists: z.boolean().optional(),
  startedAt: FuzzyDateSchema,
  completedAt: FuzzyDateSchema,
  updatedAt: z.number().optional(), // Unix timestamp
  createdAt: z.number().optional(),
  media: AniListMangaListSchema.optional(), // Populated in list queries
});

export type MediaListEntry = z.infer<typeof MediaListEntrySchema>;

export const MediaListCollectionSchema = z.object({
  lists: z.array(
    z.object({
      name: z.string().optional(),
      entries: z.array(MediaListEntrySchema),
    }),
  ),
});

export type MediaListCollection = z.infer<typeof MediaListCollectionSchema>;

// ---------- User Stats ----------

const ActivityHistorySchema = z.object({
  date: z.number(),
  amount: z.number(),
  level: z.number(),
});

const StatGenreSchema = z.object({
  genre: z.string(),
  count: z.number(),
  meanScore: z.number().nullable().optional(),
  chaptersRead: z.number().optional(),
});

const StatStatusSchema = z.object({
  status: z.string(),
  count: z.number(),
  meanScore: z.number().nullable().optional(),
  chaptersRead: z.number().optional(),
});

const StatFormatSchema = z.object({
  format: z.string(),
  count: z.number(),
});

const StatCountrySchema = z.object({
  country: z.string(),
  count: z.number(),
});

const StatScoreSchema = z.object({
  score: z.number().nullable(),
  count: z.number(),
  chaptersRead: z.number().optional(),
});

const StatReleaseYearSchema = z.object({
  releaseYear: z.number().nullable(),
  count: z.number(),
  meanScore: z.number().nullable().optional(),
});

const StatTagSchema = z.object({
  tag: z.object({ name: z.string() }).nullable(),
  count: z.number(),
  meanScore: z.number().nullable().optional(),
  chaptersRead: z.number().optional(),
});

const StatStaffSchema = z.object({
  staff: z
    .object({
      id: z.number(),
      name: z.object({ full: z.string().nullable().optional() }).nullable().optional(),
      image: z.object({ medium: z.string().nullable().optional() }).nullable().optional(),
    })
    .nullable(),
  count: z.number(),
  meanScore: z.number().nullable().optional(),
  chaptersRead: z.number().optional(),
});

export const AniListUserStatsSchema = z.object({
  stats: z
    .object({
      activityHistory: z.array(ActivityHistorySchema).optional(),
      mangaActivityHistory: z.array(ActivityHistorySchema).optional(),
    })
    .optional(),
  statistics: z
    .object({
      manga: z
        .object({
          count: z.number().optional(),
          chaptersRead: z.number().optional(),
          volumesRead: z.number().optional(),
          meanScore: z.number().nullable().optional(),
          standardDeviation: z.number().nullable().optional(),
          genres: z.array(StatGenreSchema).optional(),
          statuses: z.array(StatStatusSchema).optional(),
          formats: z.array(StatFormatSchema).optional(),
          countries: z.array(StatCountrySchema).optional(),
          scores: z.array(StatScoreSchema).optional(),
          releaseYears: z.array(StatReleaseYearSchema).optional(),
          tags: z.array(StatTagSchema).optional(),
          staff: z.array(StatStaffSchema).optional(),
        })
        .optional(),
    })
    .optional(),
});

export type AniListUserStats = z.infer<typeof AniListUserStatsSchema>;

// ---------- Activity ----------

export const AniListActivitySchema = z.object({
  id: z.number(),
  status: z.string().nullable().optional(),
  progress: z.union([z.number(), z.string()]).nullable().optional(),
  createdAt: z.number(),
  media: z
    .object({
      id: z.number(),
      title: z.object({
        userPreferred: z.string(),
      }),
      coverImage: z
        .object({
          medium: z.url().optional(),
        })
        .optional(),
    })
    .nullable()
    .optional(),
});

export type AniListActivity = z.infer<typeof AniListActivitySchema>;

// ---------- Notifications ----------

const NotificationMessageSchema = z.preprocess(
  (value) => {
    if (value == null || typeof value === 'string') return value;
    if (typeof value === 'object' && value && 'message' in value) {
      return (value as { message?: string | null }).message ?? null;
    }
    return null;
  },
  z.string().nullable(),
);

export const AniListNotificationSchema = z.object({
  id: z.number(),
  type: z.string(),
  createdAt: z.number(),
  message: NotificationMessageSchema.optional(),
  user: z
    .object({
      name: z.string(),
      avatar: z
        .object({
          medium: z.url().optional(),
        })
        .optional(),
    })
    .optional(),
  episode: z.number().optional(),
  media: z
    .object({
      title: z
        .object({
          userPreferred: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

export type AniListNotification = z.infer<typeof AniListNotificationSchema>;

// ---------- Search Results ----------

export const PageInfoSchema = z.object({
  total: z.number().nullable().optional(),
  currentPage: z.number(),
  lastPage: z.number().nullable().optional(),
  hasNextPage: z.boolean(),
  perPage: z.number(),
});

export const SearchResultSchema = z.object({
  pageInfo: PageInfoSchema,
  media: z.array(AniListMangaSchema),
});

export type SearchResult = z.infer<typeof SearchResultSchema>;

// ---------- Error Types ----------

export class AniListError extends Error {
  public code?: string;
  public statusCode?: number;

  constructor(message: string, code?: string, statusCode?: number) {
    super(message);
    this.name = 'AniListError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class AniListAuthError extends AniListError {
  constructor(message: string) {
    super(message, 'AUTH_ERROR', 401);
    this.name = 'AniListAuthError';
  }
}

export class AniListRateLimitError extends AniListError {
  public retryAfter?: number;

  constructor(message: string, retryAfter?: number) {
    super(message, 'RATE_LIMIT', 429);
    this.name = 'AniListRateLimitError';
    this.retryAfter = retryAfter;
  }
}

export class AniListNotFoundError extends AniListError {
  constructor(resource: string) {
    super(`${resource} not found`, 'NOT_FOUND', 404);
    this.name = 'AniListNotFoundError';
  }
}

import type { AnalyticsEntry, AniListDay, Tally } from '../../lib/library-analytics';

export interface LibraryEntry extends AnalyticsEntry {
  id: number;
  progressVolumes?: number | null;
  createdAt?: number | null;
  media: AnalyticsEntry['media'] & {
    title: { romaji?: string | null; english?: string | null };
    coverImage: { extraLarge?: string | null; large?: string | null; medium?: string | null };
    bannerImage?: string | null;
    status?: string | null;
    genres?: string[];
    format?: string | null;
    countryOfOrigin?: string | null;
    updatedAt?: number | null;
  };
}

export interface LibraryCollection {
  lists: Array<{ name?: string; entries: LibraryEntry[] }>;
}

export interface ActivityFeedItem {
  id: number;
  status: string;
  progress?: number | string;
  createdAt: number;
  media?: {
    id: number;
    title?: { userPreferred?: string };
    coverImage?: { medium?: string };
  } | null;
}

export interface LibraryStats {
  count: number;
  chaptersRead: number;
  volumesRead: number;
  meanScore: number | null;
  standardDeviation: number | null;
  minutesRead: number;
  genres: Array<{ genre: string; count: number; meanScore: number | null; minutesRead: number; chaptersRead: number }>;
  statuses: Array<{ status: string; count: number; meanScore: number | null; chaptersRead: number }>;
  formats: Array<{ format: string; count: number }>;
  countries: Array<{ country: string; count: number }>;
  /** Only AniList provides these. */
  scores?: Array<{ score: number; count: number }>;
  releaseYears?: Array<{ year: number; count: number }>;
  tags?: Array<{ name: string; count: number; meanScore: number | null }>;
  staff?: Array<{ id: number; name: string; image: string | null; count: number; meanScore: number | null }>;
}

export interface UserStatsResponse {
  statistics?: { manga?: LibraryStats | null };
  stats?: { mangaActivityHistory?: AniListDay[]; activityHistory?: AniListDay[] };
}

export type { Tally };

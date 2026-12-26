import { getDatabase } from './db.ts';
import type { AnilistMangaRecord } from './types.ts';

export interface AnilistMangaInput {
  id: number;
  title_romaji: string;
  title_english?: string | null;
  title_native?: string | null;
  description?: string | null;
  cover_large?: string | null;
  cover_medium?: string | null;
  banner_image?: string | null;
  status?: string | null;
  format?: string | null;
  chapters?: number | null;
  volumes?: number | null;
  genres?: string[] | null;
  average_score?: number | null;
  popularity?: number | null;
  favourites?: number | null;
  updated_at?: number | null;
  country_of_origin?: string | null;
  cached_at?: number;
}

function toGenresString(genres?: string[] | null): string | null {
  if (!genres) return null;
  return JSON.stringify(genres);
}

export function upsertAnilistManga(input: AnilistMangaInput): AnilistMangaRecord {
  const db = getDatabase();
  const now = Math.floor(Date.now() / 1000);
  const has = <K extends keyof AnilistMangaInput>(key: K): number =>
    input[key] !== undefined ? 1 : 0;

  const row = db
    .query(
      `INSERT INTO anilist_manga (
        id,
        title_romaji,
        title_english,
        title_native,
        description,
        cover_large,
        cover_medium,
        banner_image,
        status,
        format,
        chapters,
        volumes,
        genres,
        average_score,
        popularity,
        favourites,
        updated_at,
        country_of_origin,
        cached_at
      ) VALUES (
        $id,
        $title_romaji,
        $title_english,
        $title_native,
        $description,
        $cover_large,
        $cover_medium,
        $banner_image,
        $status,
        $format,
        $chapters,
        $volumes,
        $genres,
        $average_score,
        $popularity,
        $favourites,
        $updated_at,
        $country_of_origin,
        $cached_at
      )
      ON CONFLICT(id) DO UPDATE SET
        title_romaji = excluded.title_romaji,
        title_english = CASE WHEN $has_title_english = 1 THEN excluded.title_english ELSE anilist_manga.title_english END,
        title_native = CASE WHEN $has_title_native = 1 THEN excluded.title_native ELSE anilist_manga.title_native END,
        description = CASE WHEN $has_description = 1 THEN excluded.description ELSE anilist_manga.description END,
        cover_large = CASE WHEN $has_cover_large = 1 THEN excluded.cover_large ELSE anilist_manga.cover_large END,
        cover_medium = CASE WHEN $has_cover_medium = 1 THEN excluded.cover_medium ELSE anilist_manga.cover_medium END,
        banner_image = CASE WHEN $has_banner_image = 1 THEN excluded.banner_image ELSE anilist_manga.banner_image END,
        status = CASE WHEN $has_status = 1 THEN excluded.status ELSE anilist_manga.status END,
        format = CASE WHEN $has_format = 1 THEN excluded.format ELSE anilist_manga.format END,
        chapters = CASE WHEN $has_chapters = 1 THEN excluded.chapters ELSE anilist_manga.chapters END,
        volumes = CASE WHEN $has_volumes = 1 THEN excluded.volumes ELSE anilist_manga.volumes END,
        genres = CASE WHEN $has_genres = 1 THEN excluded.genres ELSE anilist_manga.genres END,
        average_score = CASE WHEN $has_average_score = 1 THEN excluded.average_score ELSE anilist_manga.average_score END,
        popularity = CASE WHEN $has_popularity = 1 THEN excluded.popularity ELSE anilist_manga.popularity END,
        favourites = CASE WHEN $has_favourites = 1 THEN excluded.favourites ELSE anilist_manga.favourites END,
        updated_at = CASE WHEN $has_updated_at = 1 THEN excluded.updated_at ELSE anilist_manga.updated_at END,
        country_of_origin = CASE WHEN $has_country_of_origin = 1 THEN excluded.country_of_origin ELSE anilist_manga.country_of_origin END,
        cached_at = excluded.cached_at
      RETURNING *`,
    )
    .get<AnilistMangaRecord>({
      $id: input.id,
      $title_romaji: input.title_romaji,
      $title_english: input.title_english ?? null,
      $title_native: input.title_native ?? null,
      $description: input.description ?? null,
      $cover_large: input.cover_large ?? null,
      $cover_medium: input.cover_medium ?? null,
      $banner_image: input.banner_image ?? null,
      $status: input.status ?? null,
      $format: input.format ?? null,
      $chapters: input.chapters ?? null,
      $volumes: input.volumes ?? null,
      $genres: toGenresString(input.genres),
      $average_score: input.average_score ?? null,
      $popularity: input.popularity ?? null,
      $favourites: input.favourites ?? null,
      $updated_at: input.updated_at ?? null,
      $country_of_origin: input.country_of_origin ?? null,
      $cached_at: input.cached_at ?? now,
      $has_title_english: has('title_english'),
      $has_title_native: has('title_native'),
      $has_description: has('description'),
      $has_cover_large: has('cover_large'),
      $has_cover_medium: has('cover_medium'),
      $has_banner_image: has('banner_image'),
      $has_status: has('status'),
      $has_format: has('format'),
      $has_chapters: has('chapters'),
      $has_volumes: has('volumes'),
      $has_genres: has('genres'),
      $has_average_score: has('average_score'),
      $has_popularity: has('popularity'),
      $has_favourites: has('favourites'),
      $has_updated_at: has('updated_at'),
      $has_country_of_origin: has('country_of_origin'),
    });

  return row as AnilistMangaRecord;
}

export function getAnilistMangaById(id: number): AnilistMangaRecord | null {
  const db = getDatabase();
  const row = db.query('SELECT * FROM anilist_manga WHERE id = ?').get<AnilistMangaRecord>(id);
  return row ?? null;
}

export function searchAnilistMangaByTitle(query: string, limit = 20): AnilistMangaRecord[] {
  const db = getDatabase();
  const like = `%${query}%`;
  return db
    .query(
      `SELECT * FROM anilist_manga
       WHERE title_romaji LIKE ? OR title_english LIKE ? OR title_native LIKE ?
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
    .all<AnilistMangaRecord>(like, like, like, limit);
}

import { getDatabase } from './db.ts';
import type { AnilistMangaRecord, LibraryEntryRecord } from './types.ts';

export interface LibraryEntryInput {
  user_id: string;
  anilist_id: number;
  status: string;
  progress?: number | null;
  score?: number | null;
  notes?: string | null;
  is_favorite?: number | null;
  started_at?: number | null;
  completed_at?: number | null;
  provider?: string | null;
  provider_manga_id?: number | null;
  anilist_entry_id?: number | null;
  created_at?: number | null;
  updated_at?: number | null;
}

export interface LibraryEntryWithMedia {
  entry: LibraryEntryRecord;
  media: AnilistMangaRecord | null;
}

export interface ReadingProviderEntry {
  userId: string | null;
  anilistId: number;
  provider: string;
  providerMangaId: number;
  providerId: string;
  seriesTitle: string | null;
  coverImage: string | null;
}

export function upsertLibraryEntry(input: LibraryEntryInput): LibraryEntryRecord {
  const db = getDatabase();
  const now = Math.floor(Date.now() / 1000);
  const has = <K extends keyof LibraryEntryInput>(key: K): number =>
    input[key] !== undefined ? 1 : 0;

  const row = db
    .query(
      `INSERT INTO user_library (
        user_id,
        anilist_id,
        provider,
        provider_manga_id,
        anilist_entry_id,
        status,
        progress,
        score,
        notes,
        is_favorite,
        started_at,
        completed_at,
        created_at,
        updated_at
      ) VALUES (
        $user_id,
        $anilist_id,
        $provider,
        $provider_manga_id,
        $anilist_entry_id,
        $status,
        $progress,
        $score,
        $notes,
        $is_favorite,
        $started_at,
        $completed_at,
        $created_at,
        $updated_at
      )
      ON CONFLICT(user_id, anilist_id) DO UPDATE SET
        provider = CASE WHEN $has_provider = 1 THEN excluded.provider ELSE user_library.provider END,
        provider_manga_id = CASE WHEN $has_provider_manga_id = 1 THEN excluded.provider_manga_id ELSE user_library.provider_manga_id END,
        anilist_entry_id = CASE WHEN $has_anilist_entry_id = 1 THEN excluded.anilist_entry_id ELSE user_library.anilist_entry_id END,
        status = excluded.status,
        progress = CASE WHEN $has_progress = 1 THEN excluded.progress ELSE user_library.progress END,
        score = CASE WHEN $has_score = 1 THEN excluded.score ELSE user_library.score END,
        notes = CASE WHEN $has_notes = 1 THEN excluded.notes ELSE user_library.notes END,
        is_favorite = CASE WHEN $has_is_favorite = 1 THEN excluded.is_favorite ELSE user_library.is_favorite END,
        started_at = CASE WHEN $has_started_at = 1 THEN excluded.started_at ELSE user_library.started_at END,
        completed_at = CASE WHEN $has_completed_at = 1 THEN excluded.completed_at ELSE user_library.completed_at END,
        updated_at = excluded.updated_at
      RETURNING *`,
    )
    .get<LibraryEntryRecord>({
      $user_id: input.user_id,
      $anilist_id: input.anilist_id,
      $provider: input.provider ?? null,
      $provider_manga_id: input.provider_manga_id ?? null,
      $anilist_entry_id: input.anilist_entry_id ?? null,
      $status: input.status,
      $progress: input.progress ?? 0,
      $score: input.score ?? null,
      $notes: input.notes ?? null,
      $is_favorite: input.is_favorite ?? 0,
      $started_at: input.started_at ?? null,
      $completed_at: input.completed_at ?? null,
      $created_at: input.created_at ?? now,
      $updated_at: input.updated_at ?? now,
      $has_provider: has('provider'),
      $has_provider_manga_id: has('provider_manga_id'),
      $has_anilist_entry_id: has('anilist_entry_id'),
      $has_progress: has('progress'),
      $has_score: has('score'),
      $has_notes: has('notes'),
      $has_is_favorite: has('is_favorite'),
      $has_started_at: has('started_at'),
      $has_completed_at: has('completed_at'),
    });

  return row as LibraryEntryRecord;
}

export function getLibraryEntry(userId: string, anilistId: number): LibraryEntryRecord | null {
  const db = getDatabase();
  const row = db
    .query('SELECT * FROM user_library WHERE user_id = ? AND anilist_id = ?')
    .get<LibraryEntryRecord>(userId, anilistId);
  return row ?? null;
}

const LIBRARY_WITH_MEDIA_SELECT = `
  SELECT
    ul.id as ul_id,
    ul.user_id as ul_user_id,
    ul.anilist_id as ul_anilist_id,
    ul.provider as ul_provider,
    ul.provider_manga_id as ul_provider_manga_id,
    ul.anilist_entry_id as ul_anilist_entry_id,
    ul.status as ul_status,
    ul.progress as ul_progress,
    ul.score as ul_score,
    ul.notes as ul_notes,
    ul.is_favorite as ul_is_favorite,
    ul.started_at as ul_started_at,
    ul.completed_at as ul_completed_at,
    ul.created_at as ul_created_at,
    ul.updated_at as ul_updated_at,
    am.id as am_id,
    am.title_romaji as am_title_romaji,
    am.title_english as am_title_english,
    am.title_native as am_title_native,
    am.description as am_description,
    am.cover_large as am_cover_large,
    am.cover_medium as am_cover_medium,
    am.banner_image as am_banner_image,
    am.status as am_status,
    am.format as am_format,
    am.chapters as am_chapters,
    am.volumes as am_volumes,
    am.genres as am_genres,
    am.average_score as am_average_score,
    am.popularity as am_popularity,
    am.favourites as am_favourites,
    am.updated_at as am_updated_at,
    am.country_of_origin as am_country_of_origin,
    am.cached_at as am_cached_at
  FROM user_library ul
  LEFT JOIN anilist_manga am ON am.id = ul.anilist_id
`;

export function listLibraryEntries(userId: string, status?: string): LibraryEntryWithMedia[] {
  const db = getDatabase();
  const rows = status
    ? db
        .query(`${LIBRARY_WITH_MEDIA_SELECT} WHERE ul.user_id = ? AND ul.status = ? ORDER BY ul.updated_at DESC`)
        .all<Record<string, unknown>>(userId, status)
    : db
        .query(`${LIBRARY_WITH_MEDIA_SELECT} WHERE ul.user_id = ? ORDER BY ul.updated_at DESC`)
        .all<Record<string, unknown>>(userId);

  return rows.map((row) => ({
    entry: {
      id: row.ul_id as number,
      user_id: row.ul_user_id as string,
      anilist_id: row.ul_anilist_id as number,
      provider: row.ul_provider as string | null,
      provider_manga_id: row.ul_provider_manga_id as number | null,
      anilist_entry_id: row.ul_anilist_entry_id as number | null,
      status: row.ul_status as string,
      progress: row.ul_progress as number,
      score: row.ul_score as number | null,
      notes: row.ul_notes as string | null,
      is_favorite: row.ul_is_favorite as number,
      started_at: row.ul_started_at as number | null,
      completed_at: row.ul_completed_at as number | null,
      created_at: row.ul_created_at as number,
      updated_at: row.ul_updated_at as number,
    },
    media: row.am_id
      ? {
          id: row.am_id as number,
          title_romaji: row.am_title_romaji as string,
          title_english: row.am_title_english as string | null,
          title_native: row.am_title_native as string | null,
          description: row.am_description as string | null,
          cover_large: row.am_cover_large as string | null,
          cover_medium: row.am_cover_medium as string | null,
          banner_image: row.am_banner_image as string | null,
          status: row.am_status as string | null,
          format: row.am_format as string | null,
          chapters: row.am_chapters as number | null,
          volumes: row.am_volumes as number | null,
          genres: row.am_genres as string | null,
          average_score: row.am_average_score as number | null,
          popularity: row.am_popularity as number | null,
          favourites: row.am_favourites as number | null,
          updated_at: row.am_updated_at as number | null,
          country_of_origin: row.am_country_of_origin as string | null,
          cached_at: row.am_cached_at as number,
        }
      : null,
  }));
}

export function deleteLibraryEntry(userId: string, anilistId: number): boolean {
  const db = getDatabase();
  const result = db
    .query('DELETE FROM user_library WHERE user_id = ? AND anilist_id = ?')
    .run(userId, anilistId);
  return result.changes > 0;
}

export function listReadingProviderEntries(
  status: string = 'CURRENT',
  userId?: string,
): ReadingProviderEntry[] {
  const db = getDatabase();
  // A series is linked to a source through its active mapping. One source per series:
  // MAX() makes SQLite take the other columns from the most recently chosen mapping.
  const baseSelect = `
    SELECT
      ul.user_id as user_id,
      ul.anilist_id as anilist_id,
      pm.provider as provider,
      pm.id as provider_manga_id,
      pm.provider_id as provider_id,
      pm.title as provider_title,
      am.title_romaji as title_romaji,
      am.title_english as title_english,
      am.title_native as title_native,
      am.cover_large as cover_large,
      MAX(COALESCE(mm.updated_at, 0)) as mapped_at
    FROM user_library ul
    LEFT JOIN manga_mappings mm ON mm.anilist_id = ul.anilist_id AND mm.is_active = 1
    JOIN provider_manga pm ON pm.id = COALESCE(mm.provider_manga_id, ul.provider_manga_id)
    LEFT JOIN anilist_manga am ON am.id = ul.anilist_id
  `;

  const rows = userId
    ? db
        .query(`${baseSelect} WHERE ul.status = ? AND ul.user_id = ? GROUP BY ul.anilist_id`)
        .all<Record<string, unknown>>(status, userId)
    : db
        .query(`${baseSelect} WHERE ul.status = ? GROUP BY ul.anilist_id`)
        .all<Record<string, unknown>>(status);

  return rows.map((row) => {
    const title =
      (row.title_english as string | null) ??
      (row.title_romaji as string | null) ??
      (row.title_native as string | null) ??
      (row.provider_title as string | null) ??
      null;

    return {
      userId: (row.user_id as string | null) ?? null,
      anilistId: row.anilist_id as number,
      provider: row.provider as string,
      providerMangaId: row.provider_manga_id as number,
      providerId: row.provider_id as string,
      seriesTitle: title,
      coverImage: (row.cover_large as string | null) ?? null,
    };
  });
}

export function countLibraryEntries(userId: string): number {
  const db = getDatabase();
  const row = db
    .query('SELECT COUNT(*) as count FROM user_library WHERE user_id = ?')
    .get<{ count: number }>(userId);
  return row?.count ?? 0;
}

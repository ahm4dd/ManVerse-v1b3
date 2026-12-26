import { getDatabase } from './db.ts';
import type { AnilistMangaRecord, MangaMappingRecord, ProviderMangaRecord } from './types.ts';

export interface ProviderMangaInput {
  provider: string;
  provider_id: string;
  title: string;
  image?: string | null;
  status?: string | null;
  rating?: string | null;
  chapters?: string | unknown;
  genres?: string[] | null;
  description?: string | null;
  author?: string | null;
  artist?: string | null;
  serialization?: string | null;
  updated_on?: string | null;
  last_scraped?: number | null;
}

function toJsonString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function upsertProviderManga(input: ProviderMangaInput): ProviderMangaRecord {
  const db = getDatabase();
  const now = Math.floor(Date.now() / 1000);
  if (!input.provider || !input.provider_id) {
    throw new Error('Provider mapping requires provider and provider_id');
  }

  const has = <K extends keyof ProviderMangaInput>(key: K): number =>
    input[key] !== undefined ? 1 : 0;

  const row = db
    .query(
      `INSERT INTO provider_manga (
        provider,
        provider_id,
        title,
        image,
        status,
        rating,
        chapters,
        genres,
        description,
        author,
        artist,
        serialization,
        updated_on,
        last_scraped,
        created_at,
        updated_at
      ) VALUES (
        $provider,
        $provider_id,
        $title,
        $image,
        $status,
        $rating,
        $chapters,
        $genres,
        $description,
        $author,
        $artist,
        $serialization,
        $updated_on,
        $last_scraped,
        $created_at,
        $updated_at
      )
      ON CONFLICT(provider, provider_id) DO UPDATE SET
        title = excluded.title,
        image = CASE WHEN $has_image = 1 THEN excluded.image ELSE provider_manga.image END,
        status = CASE WHEN $has_status = 1 THEN excluded.status ELSE provider_manga.status END,
        rating = CASE WHEN $has_rating = 1 THEN excluded.rating ELSE provider_manga.rating END,
        chapters = CASE WHEN $has_chapters = 1 THEN excluded.chapters ELSE provider_manga.chapters END,
        genres = CASE WHEN $has_genres = 1 THEN excluded.genres ELSE provider_manga.genres END,
        description = CASE WHEN $has_description = 1 THEN excluded.description ELSE provider_manga.description END,
        author = CASE WHEN $has_author = 1 THEN excluded.author ELSE provider_manga.author END,
        artist = CASE WHEN $has_artist = 1 THEN excluded.artist ELSE provider_manga.artist END,
        serialization = CASE WHEN $has_serialization = 1 THEN excluded.serialization ELSE provider_manga.serialization END,
        updated_on = CASE WHEN $has_updated_on = 1 THEN excluded.updated_on ELSE provider_manga.updated_on END,
        last_scraped = CASE WHEN $has_last_scraped = 1 THEN excluded.last_scraped ELSE provider_manga.last_scraped END,
        updated_at = excluded.updated_at
      RETURNING *`,
    )
    .get<ProviderMangaRecord>({
      $provider: input.provider,
      $provider_id: input.provider_id,
      $title: input.title,
      $image: input.image ?? null,
      $status: input.status ?? null,
      $rating: input.rating ?? null,
      $chapters: toJsonString(input.chapters),
      $genres: input.genres ? JSON.stringify(input.genres) : null,
      $description: input.description ?? null,
      $author: input.author ?? null,
      $artist: input.artist ?? null,
      $serialization: input.serialization ?? null,
      $updated_on: input.updated_on ?? null,
      $last_scraped: input.last_scraped ?? now,
      $created_at: now,
      $updated_at: now,
      $has_image: has('image'),
      $has_status: has('status'),
      $has_rating: has('rating'),
      $has_chapters: has('chapters'),
      $has_genres: has('genres'),
      $has_description: has('description'),
      $has_author: has('author'),
      $has_artist: has('artist'),
      $has_serialization: has('serialization'),
      $has_updated_on: has('updated_on'),
      $has_last_scraped: has('last_scraped'),
    });

  return row as ProviderMangaRecord;
}

export function ensureFallbackProviderManga(
  provider: string,
  providerId: string,
  title: string,
): ProviderMangaRecord {
  const db = getDatabase();
  db.query(
    `INSERT OR IGNORE INTO provider_manga (
      provider, provider_id, title, created_at, updated_at
    ) VALUES (?, ?, ?, unixepoch(), unixepoch())`,
  ).run(provider, providerId, title);

  return getProviderMangaByProviderId(provider, providerId) as ProviderMangaRecord;
}

export function getProviderMangaByProviderId(
  provider: string,
  providerId: string,
): ProviderMangaRecord | null {
  const db = getDatabase();
  const row = db
    .query('SELECT * FROM provider_manga WHERE provider = ? AND provider_id = ?')
    .get<ProviderMangaRecord>(provider, providerId);
  return row ?? null;
}

export function getProviderMangaById(id: number): ProviderMangaRecord | null {
  const db = getDatabase();
  const row = db.query('SELECT * FROM provider_manga WHERE id = ?').get<ProviderMangaRecord>(id);
  return row ?? null;
}

function mapMappingAndProviderRow(row: Record<string, unknown>): {
  mapping: MangaMappingRecord;
  provider: ProviderMangaRecord;
} {
  return {
    mapping: {
      id: row.mm_id as number,
      anilist_id: row.mm_anilist_id as number,
      provider: row.mm_provider as string,
      provider_manga_id: row.mm_provider_manga_id as number,
      mapping_source: row.mm_mapping_source as string | null,
      is_active: row.mm_is_active as number,
      replaced_by: row.mm_replaced_by as number | null,
      created_at: row.mm_created_at as number,
      updated_at: row.mm_updated_at as number,
    },
    provider: {
      id: row.pm_id as number,
      provider: row.pm_provider as string,
      provider_id: row.pm_provider_id as string,
      title: row.pm_title as string,
      image: row.pm_image as string | null,
      status: row.pm_status as string | null,
      rating: row.pm_rating as string | null,
      chapters: row.pm_chapters as string | null,
      genres: row.pm_genres as string | null,
      description: row.pm_description as string | null,
      author: row.pm_author as string | null,
      artist: row.pm_artist as string | null,
      serialization: row.pm_serialization as string | null,
      updated_on: row.pm_updated_on as string | null,
      is_active: row.pm_is_active as number,
      domain_changed_from: row.pm_domain_changed_from as string | null,
      last_scraped: row.pm_last_scraped as number | null,
      created_at: row.pm_created_at as number,
      updated_at: row.pm_updated_at as number,
    },
  };
}

const MAPPING_PROVIDER_COLUMNS = `
  mm.id as mm_id,
  mm.anilist_id as mm_anilist_id,
  mm.provider as mm_provider,
  mm.provider_manga_id as mm_provider_manga_id,
  mm.mapping_source as mm_mapping_source,
  mm.is_active as mm_is_active,
  mm.replaced_by as mm_replaced_by,
  mm.created_at as mm_created_at,
  mm.updated_at as mm_updated_at,
  pm.id as pm_id,
  pm.provider as pm_provider,
  pm.provider_id as pm_provider_id,
  pm.title as pm_title,
  pm.image as pm_image,
  pm.status as pm_status,
  pm.rating as pm_rating,
  pm.chapters as pm_chapters,
  pm.genres as pm_genres,
  pm.description as pm_description,
  pm.author as pm_author,
  pm.artist as pm_artist,
  pm.serialization as pm_serialization,
  pm.updated_on as pm_updated_on,
  pm.is_active as pm_is_active,
  pm.domain_changed_from as pm_domain_changed_from,
  pm.last_scraped as pm_last_scraped,
  pm.created_at as pm_created_at,
  pm.updated_at as pm_updated_at
`;

export function listProviderMappings(anilistId: number): Array<{
  mapping: MangaMappingRecord;
  provider: ProviderMangaRecord;
}> {
  const db = getDatabase();
  const rows = db
    .query(
      `SELECT ${MAPPING_PROVIDER_COLUMNS}
       FROM manga_mappings mm
       JOIN provider_manga pm ON pm.id = mm.provider_manga_id
       WHERE mm.anilist_id = ?
       ORDER BY mm.updated_at DESC`,
    )
    .all<Record<string, unknown>>(anilistId);

  return rows.map(mapMappingAndProviderRow);
}

export function getActiveMapping(
  anilistId: number,
  provider: string,
): { mapping: MangaMappingRecord; provider: ProviderMangaRecord } | null {
  const db = getDatabase();
  const row = db
    .query(
      `SELECT ${MAPPING_PROVIDER_COLUMNS}
       FROM manga_mappings mm
       JOIN provider_manga pm ON pm.id = mm.provider_manga_id
       WHERE mm.anilist_id = ? AND mm.provider = ? AND mm.is_active = 1
       LIMIT 1`,
    )
    .get<Record<string, unknown>>(anilistId, provider);

  return row ? mapMappingAndProviderRow(row) : null;
}

export function getActiveMappingByProviderId(
  provider: string,
  providerId: string,
): {
  mapping: MangaMappingRecord;
  provider: ProviderMangaRecord;
  anilist: Pick<
    AnilistMangaRecord,
    'id' | 'title_romaji' | 'title_english' | 'cover_large' | 'cover_medium'
  > | null;
} | null {
  const db = getDatabase();
  const row = db
    .query(
      `SELECT
        ${MAPPING_PROVIDER_COLUMNS},
        am.id as am_id,
        am.title_romaji as am_title_romaji,
        am.title_english as am_title_english,
        am.cover_large as am_cover_large,
        am.cover_medium as am_cover_medium
       FROM provider_manga pm
       JOIN manga_mappings mm ON mm.provider_manga_id = pm.id AND mm.is_active = 1
       LEFT JOIN anilist_manga am ON am.id = mm.anilist_id
       WHERE pm.provider = ? AND pm.provider_id = ?
       ORDER BY mm.updated_at DESC
       LIMIT 1`,
    )
    .get<Record<string, unknown>>(provider, providerId);

  if (!row) return null;

  const base = mapMappingAndProviderRow(row);
  return {
    ...base,
    anilist: row.am_id
      ? {
          id: row.am_id as number,
          title_romaji: row.am_title_romaji as string,
          title_english: row.am_title_english as string | null,
          cover_large: row.am_cover_large as string | null,
          cover_medium: row.am_cover_medium as string | null,
        }
      : null,
  };
}

export function setActiveMapping(
  anilistId: number,
  provider: string,
  providerMangaId: number,
  source = 'manual',
): MangaMappingRecord {
  const db = getDatabase();
  const now = Math.floor(Date.now() / 1000);

  return db.transaction(() => {
    const previousActive = db
      .query(
        `SELECT id FROM manga_mappings
         WHERE anilist_id = ? AND provider = ? AND is_active = 1`,
      )
      .all<{ id: number }>(anilistId, provider);

    db.query(
      `UPDATE manga_mappings
       SET is_active = 0, updated_at = ?
       WHERE anilist_id = ? AND provider = ? AND is_active = 1`,
    ).run(now, anilistId, provider);

    const created = db
      .query(
        `INSERT INTO manga_mappings (
          anilist_id,
          provider,
          provider_manga_id,
          mapping_source,
          is_active,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, 1, ?, ?)
        RETURNING *`,
      )
      .get<MangaMappingRecord>(anilistId, provider, providerMangaId, source, now, now) as MangaMappingRecord;

    if (previousActive.length > 0) {
      const linkStmt = db.query('UPDATE manga_mappings SET replaced_by = ? WHERE id = ?');
      for (const prev of previousActive) {
        linkStmt.run(created.id, prev.id);
      }
    }

    return created;
  })();
}

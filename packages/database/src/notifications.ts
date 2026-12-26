import { getDatabase } from './db.ts';

export interface ProviderReleaseState {
  id: number;
  provider_manga_id: number;
  last_chapter: string | null;
  last_title: string | null;
  last_checked_at: number | null;
  last_seen_at: number | null;
}

export function getProviderReleaseState(
  providerMangaId: number,
): ProviderReleaseState | null {
  const db = getDatabase();
  const row = db
    .query('SELECT * FROM provider_release_state WHERE provider_manga_id = ?')
    .get<ProviderReleaseState>(providerMangaId);
  return row ?? null;
}

export function upsertProviderReleaseState(input: {
  providerMangaId: number;
  lastChapter?: string | null;
  lastTitle?: string | null;
  lastSeenAt?: number | null;
  lastCheckedAt?: number | null;
}): ProviderReleaseState {
  const db = getDatabase();
  const now = Math.floor(Date.now() / 1000);
  const has = <K extends keyof typeof input>(key: K): number =>
    input[key] !== undefined ? 1 : 0;

  const row = db
    .query(
      `INSERT INTO provider_release_state (
        provider_manga_id,
        last_chapter,
        last_title,
        last_checked_at,
        last_seen_at
      ) VALUES (
        $provider_manga_id,
        $last_chapter,
        $last_title,
        $last_checked_at,
        $last_seen_at
      )
      ON CONFLICT(provider_manga_id) DO UPDATE SET
        last_chapter = CASE WHEN $has_last_chapter = 1 THEN excluded.last_chapter ELSE provider_release_state.last_chapter END,
        last_title = CASE WHEN $has_last_title = 1 THEN excluded.last_title ELSE provider_release_state.last_title END,
        last_checked_at = excluded.last_checked_at,
        last_seen_at = CASE WHEN $has_last_seen_at = 1 THEN excluded.last_seen_at ELSE provider_release_state.last_seen_at END
      RETURNING *`,
    )
    .get<ProviderReleaseState>({
      $provider_manga_id: input.providerMangaId,
      $last_chapter: input.lastChapter ?? null,
      $last_title: input.lastTitle ?? null,
      $last_seen_at: input.lastSeenAt ?? now,
      $last_checked_at: input.lastCheckedAt ?? now,
      $has_last_chapter: has('lastChapter'),
      $has_last_title: has('lastTitle'),
      $has_last_seen_at: has('lastSeenAt'),
    });

  return row as ProviderReleaseState;
}

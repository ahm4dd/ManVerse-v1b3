import { getDatabase } from './db.ts';
import type { SyncStateRecord } from './types.ts';

export interface SyncStateInput {
  user_id: string;
  anilist_id: number;
  local_status?: string | null;
  local_progress?: number | null;
  local_score?: number | null;
  anilist_status?: string | null;
  anilist_progress?: number | null;
  anilist_score?: number | null;
  needs_sync?: number | null;
  conflict_state?: string | null;
}

export function upsertSyncState(input: SyncStateInput): SyncStateRecord {
  const db = getDatabase();
  const now = Math.floor(Date.now() / 1000);
  const has = <K extends keyof SyncStateInput>(key: K): number =>
    input[key] !== undefined ? 1 : 0;

  const row = db
    .query(
      `INSERT INTO anilist_sync_state (
        user_id,
        anilist_id,
        local_status,
        local_progress,
        local_score,
        anilist_status,
        anilist_progress,
        anilist_score,
        needs_sync,
        conflict_state,
        updated_at
      ) VALUES (
        $user_id,
        $anilist_id,
        $local_status,
        $local_progress,
        $local_score,
        $anilist_status,
        $anilist_progress,
        $anilist_score,
        $needs_sync,
        $conflict_state,
        $updated_at
      )
      ON CONFLICT(user_id, anilist_id) DO UPDATE SET
        local_status = CASE WHEN $has_local_status = 1 THEN excluded.local_status ELSE anilist_sync_state.local_status END,
        local_progress = CASE WHEN $has_local_progress = 1 THEN excluded.local_progress ELSE anilist_sync_state.local_progress END,
        local_score = CASE WHEN $has_local_score = 1 THEN excluded.local_score ELSE anilist_sync_state.local_score END,
        anilist_status = CASE WHEN $has_anilist_status = 1 THEN excluded.anilist_status ELSE anilist_sync_state.anilist_status END,
        anilist_progress = CASE WHEN $has_anilist_progress = 1 THEN excluded.anilist_progress ELSE anilist_sync_state.anilist_progress END,
        anilist_score = CASE WHEN $has_anilist_score = 1 THEN excluded.anilist_score ELSE anilist_sync_state.anilist_score END,
        needs_sync = CASE WHEN $has_needs_sync = 1 THEN excluded.needs_sync ELSE anilist_sync_state.needs_sync END,
        conflict_state = CASE WHEN $has_conflict_state = 1 THEN excluded.conflict_state ELSE anilist_sync_state.conflict_state END,
        updated_at = excluded.updated_at
      RETURNING *`,
    )
    .get<SyncStateRecord>({
      $user_id: input.user_id,
      $anilist_id: input.anilist_id,
      $local_status: input.local_status ?? null,
      $local_progress: input.local_progress ?? null,
      $local_score: input.local_score ?? null,
      $anilist_status: input.anilist_status ?? null,
      $anilist_progress: input.anilist_progress ?? null,
      $anilist_score: input.anilist_score ?? null,
      $needs_sync: input.needs_sync ?? 0,
      $conflict_state: input.conflict_state ?? null,
      $updated_at: now,
      $has_local_status: has('local_status'),
      $has_local_progress: has('local_progress'),
      $has_local_score: has('local_score'),
      $has_anilist_status: has('anilist_status'),
      $has_anilist_progress: has('anilist_progress'),
      $has_anilist_score: has('anilist_score'),
      $has_needs_sync: has('needs_sync'),
      $has_conflict_state: has('conflict_state'),
    });

  return row as SyncStateRecord;
}

export function getSyncState(userId: string, anilistId: number): SyncStateRecord | null {
  const db = getDatabase();
  const row = db
    .query('SELECT * FROM anilist_sync_state WHERE user_id = ? AND anilist_id = ?')
    .get<SyncStateRecord>(userId, anilistId);
  return row ?? null;
}

export function listSyncStates(
  userId: string,
  options: { needsSync?: boolean } = {},
): SyncStateRecord[] {
  const db = getDatabase();
  if (options.needsSync) {
    return db
      .query(
        'SELECT * FROM anilist_sync_state WHERE user_id = ? AND needs_sync = 1 ORDER BY updated_at DESC',
      )
      .all<SyncStateRecord>(userId);
  }
  return db
    .query('SELECT * FROM anilist_sync_state WHERE user_id = ? ORDER BY updated_at DESC')
    .all<SyncStateRecord>(userId);
}

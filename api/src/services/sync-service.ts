import type { MediaListCollection, MediaListStatus } from '@manverse/anilist';
import type { AuthUser } from '../../../shared/types.ts';
import {
  deleteLibraryEntry,
  getLibraryEntry,
  listLibraryEntries,
  listSyncStates,
  runInTransaction,
  upsertAnilistManga,
  upsertLibraryEntry,
  upsertSyncState,
} from '@manverse/database';
import { AniListService, anilistService } from './anilist-service.ts';
import { mapMediaToDb, toUnixDate } from './library-mapper.ts';

/** How stale the local library may get before reading it asks AniList again. */
const REFRESH_INTERVAL_MS = 60_000;

type RemoteEntry = MediaListCollection['lists'][number]['entries'][number];

const nowSeconds = () => Math.floor(Date.now() / 1000);

function markSynced(userKey: string, mediaId: number, entry: RemoteEntry | null) {
  upsertSyncState({
    user_id: userKey,
    anilist_id: mediaId,
    local_status: entry?.status ?? null,
    local_progress: entry ? (entry.progress ?? 0) : null,
    local_score: entry?.score ?? null,
    anilist_status: entry?.status ?? null,
    anilist_progress: entry ? (entry.progress ?? 0) : null,
    anilist_score: entry?.score ?? null,
    needs_sync: 0,
  });
}

export class SyncService {
  private anilist: AniListService;
  private userLocks = new Map<string, Promise<unknown>>();
  private lastRefresh = new Map<string, number>();

  constructor(anilist: AniListService = anilistService) {
    this.anilist = anilist;
  }

  private withUserLock<T>(userKey: string, task: () => Promise<T>): Promise<T> {
    const prev = this.userLocks.get(userKey) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(() => task());
    this.userLocks.set(userKey, next);
    next.finally(() => {
      if (this.userLocks.get(userKey) === next) {
        this.userLocks.delete(userKey);
      }
    });
    return next;
  }

  getStatus(userKey: string) {
    const pending = listSyncStates(userKey, { needsSync: true });
    return {
      pending: pending.length,
      items: pending,
    };
  }

  /**
   * Syncs both ways if the local copy is stale. Failures are logged, never thrown:
   * the library stays readable offline.
   */
  async refresh(userKey: string, auth?: AuthUser, options: { force?: boolean } = {}) {
    if (!auth?.anilistToken || auth.id === null || auth.id === undefined) return;
    const age = Date.now() - (this.lastRefresh.get(userKey) ?? 0);
    if (!options.force && age < REFRESH_INTERVAL_MS) return;
    this.lastRefresh.set(userKey, Date.now());
    try {
      await this.syncAll(userKey, auth);
    } catch (error) {
      console.warn('AniList library refresh failed:', error);
    }
  }

  /** Sends unsent local changes, then applies what changed on AniList. */
  async syncAll(userKey: string, auth?: AuthUser) {
    return this.withUserLock(userKey, async () => {
      const pending = listSyncStates(userKey, { needsSync: true });
      const userId = auth?.id;
      const token = auth?.anilistToken;
      if (!token || userId === null || userId === undefined) {
        return {
          attempted: pending.length,
          synced: 0,
          failed: 0,
          skipped: pending.length,
          pulled: 0,
        };
      }

      const startedAt = nowSeconds();
      let remote: Map<number, RemoteEntry>;
      try {
        this.anilist.invalidateUserCache(userId);
        const collection = await this.anilist.getUserLibrary(userId, token);
        remote = new Map(
          collection.lists.flatMap((list) => list.entries).map((entry) => [entry.mediaId, entry]),
        );
      } catch (error) {
        console.warn('Could not read the AniList library:', error);
        return { attempted: pending.length, synced: 0, failed: pending.length, skipped: 0, pulled: 0 };
      }

      const pushed = new Set<number>();
      const superseded = new Set<number>();
      let synced = 0;
      let failed = 0;

      for (const state of pending) {
        const mediaId = state.anilist_id;
        const local = getLibraryEntry(userKey, mediaId);
        const entry = remote.get(mediaId);

        // Edited on AniList after our unsent change: that is the newer intent, so pull it.
        if (local && entry?.updatedAt && entry.updatedAt > (local.updated_at ?? 0)) {
          markSynced(userKey, mediaId, entry);
          superseded.add(mediaId);
          continue;
        }

        pushed.add(mediaId);
        try {
          if (!local) {
            if (entry) await this.anilist.removeFromList(token, entry.id);
            markSynced(userKey, mediaId, null);
          } else {
            const saved = await this.anilist.updateEntry(token, {
              mediaId,
              status: local.status as MediaListStatus,
              progress: local.progress ?? 0,
              score: local.score ?? undefined,
              notes: local.notes ?? undefined,
            });
            upsertLibraryEntry({
              user_id: userKey,
              anilist_id: mediaId,
              status: local.status,
              anilist_entry_id: saved.id,
            });
            upsertSyncState({
              user_id: userKey,
              anilist_id: mediaId,
              local_status: local.status,
              local_progress: local.progress ?? 0,
              local_score: local.score ?? null,
              anilist_status: saved.status,
              anilist_progress: saved.progress ?? 0,
              anilist_score: saved.score ?? null,
              needs_sync: 0,
            });
          }
          synced += 1;
        } catch {
          // Still marked as pending; the next sync retries it.
          failed += 1;
        }
      }

      const pulled = this.merge(userKey, remote, { pushed, superseded, startedAt });
      return { attempted: pending.length, synced, failed, skipped: 0, pulled };
    });
  }

  /** Applies AniList's copy, leaving alone anything changed here that it does not have yet. */
  private merge(
    userKey: string,
    remote: Map<number, RemoteEntry>,
    changed: { pushed: Set<number>; superseded: Set<number>; startedAt: number },
  ): number {
    return runInTransaction(() => {
      const pending = new Set(
        listSyncStates(userKey, { needsSync: true }).map((state) => state.anilist_id),
      );
      const keepLocal = (mediaId: number) =>
        !changed.superseded.has(mediaId) &&
        (pending.has(mediaId) ||
          changed.pushed.has(mediaId) ||
          (getLibraryEntry(userKey, mediaId)?.updated_at ?? 0) >= changed.startedAt);

      let applied = 0;
      for (const [mediaId, entry] of remote) {
        if (!entry.media || keepLocal(mediaId)) continue;
        upsertAnilistManga(mapMediaToDb(entry.media));
        upsertLibraryEntry({
          user_id: userKey,
          anilist_id: mediaId,
          status: entry.status,
          progress: entry.progress ?? 0,
          score: entry.score ?? null,
          notes: entry.notes ?? null,
          started_at: toUnixDate(entry.startedAt),
          completed_at: toUnixDate(entry.completedAt),
          anilist_entry_id: entry.id,
          created_at: entry.createdAt ?? null,
          updated_at: entry.updatedAt ?? null,
        });
        markSynced(userKey, mediaId, entry);
        applied += 1;
      }

      // Entries AniList used to have and no longer does were removed there.
      for (const { entry } of listLibraryEntries(userKey)) {
        const mediaId = entry.anilist_id;
        if (!mediaId || !entry.anilist_entry_id || remote.has(mediaId) || keepLocal(mediaId)) continue;
        deleteLibraryEntry(userKey, mediaId);
        markSynced(userKey, mediaId, null);
        applied += 1;
      }
      return applied;
    });
  }

  async pushOne(userKey: string, mediaId: number, auth?: AuthUser) {
    if (!auth?.anilistToken || auth.id === null || auth.id === undefined) {
      return { synced: false, reason: 'AUTH_REQUIRED' };
    }

    const local = getLibraryEntry(userKey, mediaId);
    if (!local) {
      const collection = await this.anilist.getUserLibrary(auth.id, auth.anilistToken);
      const entryId = collection.lists
        .flatMap((list) => list.entries)
        .find((entry) => entry.mediaId === mediaId)?.id;

      if (entryId) {
        await this.anilist.removeFromList(auth.anilistToken, entryId);
      }

      upsertSyncState({
        user_id: userKey,
        anilist_id: mediaId,
        local_status: null,
        local_progress: null,
        local_score: null,
        anilist_status: null,
        anilist_progress: null,
        anilist_score: null,
        needs_sync: 0,
      });

      return { synced: true, removed: true };
    }

    const remote = await this.anilist.updateEntry(auth.anilistToken, {
      mediaId,
      status: local.status as MediaListStatus,
      progress: local.progress ?? 0,
      score: local.score ?? undefined,
      notes: local.notes ?? undefined,
    });

    upsertLibraryEntry({
      user_id: userKey,
      anilist_id: mediaId,
      provider: local.provider ?? null,
      provider_manga_id: local.provider_manga_id ?? null,
      status: local.status,
      progress: local.progress ?? 0,
      score: local.score ?? null,
      notes: local.notes ?? null,
      anilist_entry_id: remote.id,
    });

    upsertSyncState({
      user_id: userKey,
      anilist_id: mediaId,
      local_status: local.status,
      local_progress: local.progress ?? 0,
      local_score: local.score ?? null,
      anilist_status: remote.status,
      anilist_progress: remote.progress ?? 0,
      anilist_score: remote.score ?? null,
      needs_sync: 0,
    });

    return { synced: true };
  }

  async pullOne(userKey: string, mediaId: number, auth?: AuthUser) {
    if (!auth?.anilistToken) {
      return { synced: false, reason: 'AUTH_REQUIRED' };
    }

    const media = await this.anilist.getMangaDetailsForUser(auth.anilistToken, mediaId);
    if (!media?.mediaListEntry) {
      deleteLibraryEntry(userKey, mediaId);
      upsertSyncState({
        user_id: userKey,
        anilist_id: mediaId,
        local_status: null,
        local_progress: null,
        local_score: null,
        anilist_status: null,
        anilist_progress: null,
        anilist_score: null,
        needs_sync: 0,
      });
      return { synced: true, removed: true };
    }

    upsertAnilistManga(mapMediaToDb(media));
    const entry = media.mediaListEntry;

    upsertLibraryEntry({
      user_id: userKey,
      anilist_id: mediaId,
      status: entry.status ?? 'CURRENT',
      progress: entry.progress ?? 0,
      score: entry.score ?? null,
      notes: entry.notes ?? null,
      started_at: toUnixDate(entry.startedAt),
      completed_at: toUnixDate(entry.completedAt),
      anilist_entry_id: entry.id,
    });

    upsertSyncState({
      user_id: userKey,
      anilist_id: mediaId,
      local_status: entry.status,
      local_progress: entry.progress ?? 0,
      local_score: entry.score ?? null,
      anilist_status: entry.status,
      anilist_progress: entry.progress ?? 0,
      anilist_score: entry.score ?? null,
      needs_sync: 0,
    });

    return { synced: true };
  }
}

/** Shared so that every writer queues behind the same per-user lock. */
export const syncService = new SyncService();

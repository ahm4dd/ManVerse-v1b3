import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  closeDatabase,
  getLibraryEntry,
  getSyncState,
  setActiveMapping,
  upsertProviderManga,
} from '@manverse/database';
import type { AniListService } from './services/anilist-service.ts';
import { LibraryService } from './services/library-service.ts';
import { NotifierService } from './services/notifier-service.ts';
import { SyncService } from './services/sync-service.ts';

const auth = { id: 7, anilistToken: 'token', isGuest: false, sid: 's' };
const now = () => Math.floor(Date.now() / 1000);

interface Remote {
  id: number;
  mediaId: number;
  status: 'CURRENT' | 'COMPLETED';
  progress: number;
  score: number | null;
  updatedAt: number;
}

/** Stands in for one AniList account. */
class FakeAniList {
  entries = new Map<number, Remote>();
  saved: Array<Record<string, unknown>> = [];
  offline = false;

  put(mediaId: number, progress: number, updatedAt = now() - 1000, score: number | null = null) {
    this.entries.set(mediaId, {
      id: mediaId + 1000,
      mediaId,
      status: 'CURRENT',
      progress,
      score,
      updatedAt,
    });
  }

  private check() {
    if (this.offline) throw new Error('offline');
  }

  invalidateUserCache() {}

  async getUserLibrary() {
    this.check();
    const entries = [...this.entries.values()].map((entry) => ({
      ...entry,
      media: { id: entry.mediaId, title: { romaji: `Series ${entry.mediaId}` } },
    }));
    return { lists: [{ name: 'Reading', entries }] };
  }

  async getMangaDetailsForUser(_token: string, id: number) {
    return { id, title: { romaji: `Series ${id}` } };
  }

  async updateEntry(_token: string, input: { mediaId: number; progress?: number }) {
    this.check();
    this.saved.push(input);
    const current = this.entries.get(input.mediaId);
    const next = {
      id: input.mediaId + 1000,
      status: current?.status ?? ('CURRENT' as const),
      progress: current?.progress ?? 0,
      score: current?.score ?? null,
      ...input,
      updatedAt: now(),
    };
    this.entries.set(input.mediaId, next);
    return next;
  }

  async removeFromList(_token: string, entryId: number) {
    this.check();
    this.entries.delete(entryId - 1000);
    return true;
  }
}

describe('AniList sync', () => {
  let dir: string;
  let fake: FakeAniList;
  let sync: SyncService;
  let library: LibraryService;
  let user = 0;
  let key = '';

  before(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'manverse-sync-'));
    process.env.MANVERSE_DB_PATH = path.join(dir, 'data.db');
    closeDatabase();
  });

  after(() => {
    closeDatabase();
    delete process.env.MANVERSE_DB_PATH;
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    user += 1;
    key = `anilist:${user}`;
    fake = new FakeAniList();
    const anilist = fake as unknown as AniListService;
    sync = new SyncService(anilist);
    library = new LibraryService(anilist, sync);
  });

  it('applies edits and removals made on AniList', async () => {
    fake.put(1, 5);
    fake.put(2, 9);
    await sync.syncAll(key, auth);
    assert.equal(getLibraryEntry(key, 1)?.progress, 5);

    fake.put(1, 12, now() - 500, 80);
    fake.entries.delete(2);
    await sync.syncAll(key, auth);
    assert.equal(getLibraryEntry(key, 1)?.progress, 12);
    assert.equal(getLibraryEntry(key, 1)?.score, 80);
    assert.equal(getLibraryEntry(key, 2), null);
  });

  it('keeps an offline change and sends it once AniList is reachable', async () => {
    fake.put(1, 5);
    await sync.syncAll(key, auth);
    fake.offline = true;
    await library.update(key, 1, { progress: 8 }, auth);
    assert.equal(getSyncState(key, 1)?.needs_sync, 1);

    fake.offline = false;
    await sync.syncAll(key, auth);
    assert.equal(fake.entries.get(1)?.progress, 8);
    assert.equal(getSyncState(key, 1)?.needs_sync, 0);
  });

  it('lets a later AniList edit win over an older unsent change', async () => {
    fake.put(1, 5);
    await sync.syncAll(key, auth);
    fake.offline = true;
    await library.update(key, 1, { progress: 8 }, auth);

    fake.offline = false;
    fake.put(1, 20, now() + 60);
    await sync.syncAll(key, auth);
    assert.equal(fake.entries.get(1)?.progress, 20);
    assert.equal(getLibraryEntry(key, 1)?.progress, 20);
  });

  it('never lowers progress from automatic tracking, but allows a manual correction', async () => {
    fake.put(1, 50);
    await library.update(key, 1, { progress: 3, onlyAdvance: true }, auth);
    assert.equal(fake.entries.get(1)?.progress, 50);
    assert.equal(fake.saved.length, 0);

    await library.update(key, 1, { progress: 3 }, auth);
    assert.equal(fake.entries.get(1)?.progress, 3);
  });

  it('sends only the changed field, so it cannot clobber the others', async () => {
    fake.put(1, 5, now() - 1000, 90);
    await library.update(key, 1, { progress: 6 }, auth);
    assert.deepEqual(fake.saved, [{ mediaId: 1, progress: 6 }]);
  });

  it('records the first look silently, then reports a new chapter of a mapped series', async () => {
    fake.put(1, 5);
    await sync.syncAll(key, auth);
    const source = upsertProviderManga({ provider: 'AsuraScans', provider_id: 'x', title: 'X' });
    setActiveMapping(1, 'AsuraScans', source.id);

    let latest = '10';
    const scraper = {
      getSeriesDetails: async () => ({ chapters: [{ chapterNumber: latest }] }),
    } as unknown as ConstructorParameters<typeof NotifierService>[0];
    const notifier = new NotifierService(scraper);
    const check = () => notifier.checkReadingUpdates('CURRENT', { userId: key, force: true });

    assert.deepEqual(await check(), []);
    latest = '11';
    assert.deepEqual(
      (await check()).map((update) => update.chapterNumber),
      ['11'],
    );
    assert.deepEqual(await check(), []);
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  clearScraperCache,
  cloneAuthSession,
  closeDatabase,
  countFileReferences,
  createAuthSession,
  deleteDownloadedChapter,
  deleteDownloadedSeries,
  deleteScraperCacheEntry,
  enforceScraperCacheLimit,
  ensureFallbackProviderManga,
  getActiveMapping,
  getAuthSession,
  getDatabase,
  getDownloadedChapter,
  getDownloadedChapterById,
  getScraperCacheEntry,
  initDatabase,
  LATEST_SCHEMA_VERSION,
  listDownloadedChapters,
  listDownloadedSeries,
  listLibraryEntries,
  listReadingProviderEntries,
  openSqliteDatabase,
  pruneExpiredAuthSessions,
  pruneExpiredScraperCache,
  recordDownloadedChapter,
  resetDatabase,
  revokeAuthSession,
  runInTransaction,
  runMigrations,
  setActiveMapping,
  setScraperCacheEntry,
  upsertAnilistManga,
  upsertDownloadedChapter,
  upsertLibraryEntry,
  upsertProviderManga,
  upsertProviderReleaseState,
  upsertSyncState,
} from './index.ts';

const tempDirs: string[] = [];

function createTempDbPath(name = 'test.db'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manverse-db-test-'));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  closeDatabase();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop() as string;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('database driver, pragmas, and schema migrations', () => {
  it('opens with mandatory pragmas and reaches latest schema version with all indexes', () => {
    const dbPath = createTempDbPath();
    const db = initDatabase(dbPath);

    assert.equal(db.runtime, 'node');
    const journal = db.query('PRAGMA journal_mode;').get<{ journal_mode: string }>();
    const busyTimeout = db.query('PRAGMA busy_timeout;').get<{ timeout: number }>();
    const synchronous = db.query('PRAGMA synchronous;').get<{ synchronous: number }>();
    const foreignKeys = db.query('PRAGMA foreign_keys;').get<{ foreign_keys: number }>();
    const version = db.query('PRAGMA user_version;').get<{ user_version: number }>();

    assert.equal(journal?.journal_mode, 'wal');
    assert.equal(busyTimeout?.timeout, 5000);
    assert.equal(synchronous?.synchronous, 1); // NORMAL
    assert.equal(foreignKeys?.foreign_keys, 1);
    assert.equal(version?.user_version, LATEST_SCHEMA_VERSION);

    const indexes = db
      .query(`SELECT name FROM sqlite_master WHERE type = 'index'`)
      .all<{ name: string }>()
      .map((row) => row.name);

    for (const expectedIndex of [
      'idx_mapping_provider_manga',
      'idx_mapping_anilist',
      'idx_library_user_status_updated',
      'idx_library_provider_manga',
      'idx_sync_user_needs_updated',
      'idx_downloads_downloaded_at',
      'idx_downloads_user',
      'idx_scraper_cache_scope',
      'idx_scraper_cache_expires',
      'idx_auth_sessions_user',
      'idx_auth_sessions_expires',
    ]) {
      assert.equal(indexes.includes(expectedIndex), true, `missing index ${expectedIndex}`);
    }
  });

  it('repairs legacy databases whose child FKs were rewritten to provider_manga_legacy', () => {
    const dbPath = createTempDbPath('legacy-fk.db');
    const raw = openSqliteDatabase(dbPath);
    raw.exec('PRAGMA foreign_keys = OFF;');
    raw.exec(`
      CREATE TABLE anilist_manga (
        id INTEGER PRIMARY KEY,
        title_romaji TEXT NOT NULL,
        cached_at INTEGER NOT NULL
      );
      CREATE TABLE provider_manga (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        title TEXT NOT NULL,
        UNIQUE(provider, provider_id)
      );
      CREATE TABLE provider_manga_legacy (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        title TEXT NOT NULL
      );
      CREATE TABLE manga_mappings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        anilist_id INTEGER NOT NULL,
        provider TEXT NOT NULL,
        provider_manga_id INTEGER NOT NULL,
        mapping_source TEXT DEFAULT 'manual',
        is_active INTEGER DEFAULT 1,
        replaced_by INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (anilist_id) REFERENCES anilist_manga (id) ON DELETE CASCADE,
        FOREIGN KEY (provider_manga_id) REFERENCES provider_manga_legacy (id) ON DELETE CASCADE
      );
      CREATE TABLE downloaded_chapters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_manga_id INTEGER NOT NULL,
        chapter_number TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size INTEGER,
        downloaded_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (provider_manga_id) REFERENCES provider_manga_legacy (id) ON DELETE CASCADE,
        UNIQUE(provider_manga_id, chapter_number)
      );
      INSERT INTO anilist_manga (id, title_romaji, cached_at) VALUES (101, 'Solo Leveling', 100);
      INSERT INTO provider_manga (id, provider, provider_id, title) VALUES (7, 'AsuraScans', 'solo', 'Solo Leveling');
      INSERT INTO manga_mappings (anilist_id, provider, provider_manga_id) VALUES (101, 'AsuraScans', 7);
      INSERT INTO downloaded_chapters (provider_manga_id, chapter_number, file_path, file_size) VALUES (7, '1', '/tmp/1.pdf', 123);
    `);
    raw.exec('PRAGMA user_version = 1;');
    raw.exec('PRAGMA foreign_keys = ON;');
    runMigrations(raw);

    const mappingTable = raw
      .query(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'manga_mappings'`)
      .get<{ sql: string }>();
    const dlTable = raw
      .query(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'downloaded_chapters'`)
      .get<{ sql: string }>();

    assert.equal(mappingTable?.sql.includes('provider_manga_legacy'), false);
    assert.equal(dlTable?.sql.includes('provider_manga_legacy'), false);
    assert.equal(mappingTable?.sql.includes('REFERENCES provider_manga (id)'), true);
    assert.equal(dlTable?.sql.includes('REFERENCES provider_manga (id)'), true);
    assert.deepEqual(raw.query('PRAGMA foreign_key_check;').all(), []);

    const preserved = raw.query('SELECT COUNT(*) as c FROM manga_mappings').get<{ c: number }>();
    assert.equal(preserved?.c, 1);
    raw.close();
  });

  it('resetDatabase removes db, -wal, and -shm files', () => {
    const dbPath = createTempDbPath('reset.db');
    const db = initDatabase(dbPath);
    db.exec('CREATE TABLE IF NOT EXISTS _tmp (id INTEGER PRIMARY KEY); INSERT INTO _tmp VALUES (1);');
    assert.equal(fs.existsSync(dbPath), true);

    resetDatabase(dbPath);
    assert.equal(fs.existsSync(dbPath), false);
    assert.equal(fs.existsSync(`${dbPath}-wal`), false);
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);
  });
});

describe('non-destructive upserts and transactions', () => {
  it('preserves omitted columns in upsertLibraryEntry and supports explicit null clears', () => {
    initDatabase(createTempDbPath());
    upsertAnilistManga({ id: 42, title_romaji: 'Tower of God' });
    const pm = upsertProviderManga({
      provider: 'AsuraScans',
      provider_id: 'tower-of-god',
      title: 'Tower of God',
      description: 'Climbers climb',
      chapters: [{ chapterNumber: '1' }],
    });

    upsertLibraryEntry({
      user_id: 'user-1',
      anilist_id: 42,
      status: 'CURRENT',
      progress: 5,
      score: 9,
      notes: 'great',
      is_favorite: 1,
      started_at: 1000,
      provider: 'AsuraScans',
      provider_manga_id: pm.id,
    });

    const updated = upsertLibraryEntry({
      user_id: 'user-1',
      anilist_id: 42,
      status: 'CURRENT',
      progress: 12,
    });

    assert.equal(updated.progress, 12);
    assert.equal(updated.provider, 'AsuraScans');
    assert.equal(updated.provider_manga_id, pm.id);
    assert.equal(updated.is_favorite, 1);
    assert.equal(updated.started_at, 1000);
    assert.equal(updated.score, 9);
    assert.equal(updated.notes, 'great');

    const cleared = upsertLibraryEntry({
      user_id: 'user-1',
      anilist_id: 42,
      status: 'CURRENT',
      notes: null,
    });
    assert.equal(cleared.notes, null);
    assert.equal(cleared.is_favorite, 1);

    const listed = listLibraryEntries('user-1', 'CURRENT');
    assert.equal(listed.length, 1);
    assert.equal(listed[0].media?.title_romaji, 'Tower of God');

    const reading = listReadingProviderEntries('CURRENT', 'user-1');
    assert.equal(reading.length, 1);
    assert.equal(reading[0].providerMangaId, pm.id);
  });

  it('preserves omitted columns in upsertProviderManga and replaces mappings safely', () => {
    initDatabase(createTempDbPath());
    upsertAnilistManga({ id: 9, title_romaji: 'Omniscient Reader' });

    const first = upsertProviderManga({
      provider: 'AsuraScans',
      provider_id: 'orv',
      title: 'ORV',
      description: 'Apocalypse novel',
      author: 'Sing Shong',
      chapters: [{ chapterNumber: '1' }, { chapterNumber: '2' }],
    });

    const partial = upsertProviderManga({
      provider: 'AsuraScans',
      provider_id: 'orv',
      title: 'Omniscient Reader',
    });

    assert.equal(partial.id, first.id);
    assert.equal(partial.description, 'Apocalypse novel');
    assert.equal(partial.author, 'Sing Shong');
    assert.equal(partial.chapters, JSON.stringify([{ chapterNumber: '1' }, { chapterNumber: '2' }]));

    const fallback = ensureFallbackProviderManga('MangaGG', 'orv-gg', 'ORV GG');
    const m1 = setActiveMapping(9, 'AsuraScans', first.id, 'manual');
    const m2 = setActiveMapping(9, 'AsuraScans', fallback.id, 'manual');
    assert.equal(getActiveMapping(9, 'AsuraScans')?.mapping.id, m2.id);

    const oldRow = getDatabase()
      .query('SELECT is_active, replaced_by FROM manga_mappings WHERE id = ?')
      .get<{ is_active: number; replaced_by: number }>(m1.id);
    assert.equal(oldRow?.is_active, 0);
    assert.equal(oldRow?.replaced_by, m2.id);
  });

  it('preserves autoincrement id on downloaded_chapters re-download and isolates users', () => {
    initDatabase(createTempDbPath());
    const pm = upsertProviderManga({
      provider: 'AsuraScans',
      provider_id: 'nano',
      title: 'Nano Machine',
    });

    const first = recordDownloadedChapter({
      providerMangaId: pm.id,
      chapterNumber: '1',
      filePath: '/downloads/1.pdf',
      fileSize: 1000,
      pagesDir: '/downloads/.pages/ch-001',
      userId: 'u1',
    });

    const second = recordDownloadedChapter({
      providerMangaId: pm.id,
      chapterNumber: '1',
      filePath: '/downloads/1-v2.pdf',
      fileSize: 2000,
      userId: 'u1',
    });

    assert.equal(second.id, first.id);
    assert.equal(second.file_path, '/downloads/1-v2.pdf');
    assert.equal(second.file_size, 2000);
    assert.equal(second.pages_dir, '/downloads/.pages/ch-001');
    assert.equal(second.user_id, 'u1');
    assert.equal(listDownloadedChapters(pm.id, 'u1').length, 1);

    const otherUser = recordDownloadedChapter({
      providerMangaId: pm.id,
      chapterNumber: '1',
      filePath: '/downloads/1-v2.pdf',
      fileSize: 2000,
      userId: 'u2',
    });
    assert.notEqual(otherUser.id, first.id);
    assert.equal(getDownloadedChapter(pm.id, '1', 'u1')?.id, first.id);
    assert.equal(getDownloadedChapter(pm.id, '1', 'u2')?.id, otherUser.id);
    assert.equal(getDownloadedChapterById(otherUser.id)?.user_id, 'u2');
    assert.equal(countFileReferences('/downloads/1-v2.pdf'), 2);

    const seriesU1 = listDownloadedSeries('u1');
    assert.equal(seriesU1.length, 1);
    assert.equal(seriesU1[0].hasLocalPages, true);
    assert.equal(seriesU1[0].chapters_downloaded, 1);

    // Deleting u2's chapter does not affect u1.
    const deletedU2 = deleteDownloadedChapter(otherUser.id, 'u2');
    assert.equal(deletedU2?.id, otherUser.id);
    assert.equal(listDownloadedChapters(pm.id, 'u1').length, 1);
    assert.equal(listDownloadedChapters(pm.id, 'u2').length, 0);

    // Cannot delete u1's chapter as u2.
    assert.equal(deleteDownloadedChapter(first.id, 'u2'), null);

    // Deleting series for u1 returns deleted rows cleanly.
    const deletedSeries = deleteDownloadedSeries(pm.id, 'u1');
    assert.equal(deletedSeries.length, 1);
    assert.equal(deletedSeries[0].file_path, '/downloads/1-v2.pdf');
    assert.equal(listDownloadedSeries('u1').length, 0);
  });

  it('migrates v3 downloaded_chapters with NULL user_id cleanly to v4 with foreign keys intact', () => {
    const dbPath = createTempDbPath('v3-to-v4.db');
    const raw = openSqliteDatabase(dbPath);
    raw.exec(`
      CREATE TABLE anilist_manga (id INTEGER PRIMARY KEY, title_romaji TEXT NOT NULL, cached_at INTEGER NOT NULL);
      CREATE TABLE provider_manga (id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, provider_id TEXT NOT NULL, title TEXT NOT NULL, image TEXT, UNIQUE(provider, provider_id));
      CREATE TABLE manga_mappings (id INTEGER PRIMARY KEY AUTOINCREMENT, anilist_id INTEGER NOT NULL, provider TEXT NOT NULL, provider_manga_id INTEGER NOT NULL, mapping_source TEXT DEFAULT 'manual', is_active INTEGER DEFAULT 1, replaced_by INTEGER, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()), FOREIGN KEY (anilist_id) REFERENCES anilist_manga (id) ON DELETE CASCADE, FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE CASCADE);
      CREATE TABLE downloaded_chapters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_manga_id INTEGER NOT NULL,
        chapter_number TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size INTEGER,
        user_id TEXT,
        downloaded_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE CASCADE,
        UNIQUE(provider_manga_id, chapter_number)
      );
      INSERT INTO provider_manga (id, provider, provider_id, title) VALUES (1, 'AsuraScans', 'solo', 'Solo Leveling');
      INSERT INTO downloaded_chapters (id, provider_manga_id, chapter_number, file_path, file_size, user_id)
        VALUES (10, 1, '1', '/tmp/ch1.pdf', 512, NULL);
      PRAGMA user_version = 3;
    `);
    runMigrations(raw);

    const version = raw.query('PRAGMA user_version;').get<{ user_version: number }>();
    assert.equal(version?.user_version, 4);
    const cols = raw.query('PRAGMA table_info(downloaded_chapters)').all<{ name: string }>();
    assert.equal(cols.some((c) => c.name === 'pages_dir'), true);
    const migrated = raw
      .query('SELECT * FROM downloaded_chapters WHERE id = 10')
      .get<{ user_id: string; pages_dir: string | null }>();
    assert.equal(migrated?.user_id, '');
    assert.equal(migrated?.pages_dir, null);
    assert.deepEqual(raw.query('PRAGMA foreign_key_check;').all(), []);
    raw.close();
  });

  it('supports nested transactions with rollback on inner error', () => {
    initDatabase(createTempDbPath());

    runInTransaction(() => {
      upsertAnilistManga({ id: 1, title_romaji: 'Outer' });
      assert.throws(() => {
        runInTransaction(() => {
          upsertAnilistManga({ id: 2, title_romaji: 'InnerFail' });
          throw new Error('boom');
        });
      }, /boom/);
    });

    const outer = getDatabase().query('SELECT id FROM anilist_manga WHERE id = 1').get();
    const inner = getDatabase().query('SELECT id FROM anilist_manga WHERE id = 2').get();
    assert.ok(outer);
    assert.equal(inner, undefined);
  });

  it('preserves omitted fields in sync state and release state upserts', () => {
    initDatabase(createTempDbPath());
    upsertAnilistManga({ id: 55, title_romaji: 'Eleceed' });
    const pm = upsertProviderManga({
      provider: 'AsuraScans',
      provider_id: 'eleceed',
      title: 'Eleceed',
    });

    upsertSyncState({
      user_id: 'u1',
      anilist_id: 55,
      local_status: 'CURRENT',
      local_progress: 10,
      anilist_progress: 8,
      needs_sync: 1,
    });
    const syncUpdated = upsertSyncState({
      user_id: 'u1',
      anilist_id: 55,
      local_progress: 11,
    });
    assert.equal(syncUpdated.local_status, 'CURRENT');
    assert.equal(syncUpdated.anilist_progress, 8);
    assert.equal(syncUpdated.needs_sync, 1);

    upsertProviderReleaseState({
      providerMangaId: pm.id,
      lastChapter: '300',
      lastTitle: 'Ch 300',
    });
    const relUpdated = upsertProviderReleaseState({
      providerMangaId: pm.id,
      lastCheckedAt: 9999,
    });
    assert.equal(relUpdated.last_chapter, '300');
    assert.equal(relUpdated.last_title, 'Ch 300');
    assert.equal(relUpdated.last_checked_at, 9999);
  });
});

describe('scraper_cache and auth_sessions repositories', () => {
  it('supports scraper_cache CRUD, TTL expiry, scoping, and row limit enforcement', () => {
    initDatabase(createTempDbPath());

    setScraperCacheEntry({
      key: 'a:search:1',
      provider: 'AsuraScans',
      operation: 'search',
      payload: { ok: 1 },
      ttlMs: 10_000,
      nowMs: 1_000,
    });
    setScraperCacheEntry({
      key: 'a:details:1',
      provider: 'AsuraScans',
      operation: 'details',
      payload: { ok: 2 },
      ttlMs: 10_000,
      nowMs: 2_000,
    });
    setScraperCacheEntry({
      key: 'm:search:1',
      provider: 'MangaFire',
      operation: 'search',
      payload: { ok: 3 },
      ttlMs: 500,
      nowMs: 3_000,
    });

    assert.deepEqual(getScraperCacheEntry('a:search:1', 5_000)?.payload, { ok: 1 });
    assert.equal(getScraperCacheEntry('m:search:1', 4_000), null);
    assert.equal(pruneExpiredScraperCache(4_000), 0); // already deleted lazily above

    setScraperCacheEntry({
      key: 'expired:1',
      provider: 'Toonily',
      operation: 'search',
      payload: { ok: 4 },
      ttlMs: 100,
      nowMs: 1_000,
    });
    assert.equal(pruneExpiredScraperCache(2_000), 1);

    assert.equal(enforceScraperCacheLimit(1), 1);
    assert.equal(getScraperCacheEntry('a:search:1', 5_000), null);
    assert.deepEqual(getScraperCacheEntry('a:details:1', 5_000)?.payload, { ok: 2 });

    assert.equal(deleteScraperCacheEntry('a:details:1'), 1);
    assert.equal(deleteScraperCacheEntry('a:details:1'), 0);

    setScraperCacheEntry({
      key: 'a:details:keep',
      provider: 'AsuraScans',
      operation: 'details',
      payload: { ok: 'keep' },
      ttlMs: 10_000,
      nowMs: 1_000,
    });
    setScraperCacheEntry({
      key: 'a:details:drop',
      provider: 'AsuraScans',
      operation: 'details',
      payload: { ok: 'drop' },
      ttlMs: 10_000,
      nowMs: 1_000,
    });
    assert.equal(deleteScraperCacheEntry('a:details:drop'), 1);
    assert.equal(getScraperCacheEntry('a:details:drop', 2_000), null);
    assert.deepEqual(getScraperCacheEntry('a:details:keep', 2_000)?.payload, { ok: 'keep' });

    setScraperCacheEntry({
      key: 'scope:1',
      provider: 'MangaGG',
      operation: 'chapter',
      payload: [1],
      ttlMs: 10_000,
      nowMs: 1_000,
    });
    assert.equal(clearScraperCache({ provider: 'MangaGG', operation: 'search' }), 0);
    assert.equal(clearScraperCache({ provider: 'MangaGG', operation: 'chapter' }), 1);
  });

  it('encrypts auth session tokens with AES-256-GCM and enforces expiry/revocation', () => {
    initDatabase(createTempDbPath());
    const secret = 'test-secret-key-at-least-32-bytes-long!!';

    const created = createAuthSession({
      userId: 'anilist:123',
      anilistUserId: 123,
      anilistToken: 'super-secret-oauth-token',
      isGuest: false,
      ttlSeconds: 3600,
      encryptionSecret: secret,
      nowSec: 1_000,
    });

    assert.equal(created.anilist_token_enc?.includes('super-secret-oauth-token'), false);

    const loaded = getAuthSession(created.id, secret, 1_500);
    assert.equal(loaded?.anilistToken, 'super-secret-oauth-token');
    assert.equal(loaded?.userId, 'anilist:123');
    assert.equal(loaded?.isGuest, false);

    assert.throws(() => getAuthSession(created.id, 'wrong-secret', 1_500));
    assert.equal(getAuthSession(created.id, secret, 5_000), null); // expired & pruned

    const guest = createAuthSession({
      userId: 'guest:abc',
      isGuest: true,
      ttlSeconds: 60,
      encryptionSecret: secret,
      nowSec: 1_000,
    });
    assert.equal(revokeAuthSession(guest.id), true);
    assert.equal(getAuthSession(guest.id, secret, 1_010), null);

    createAuthSession({
      userId: 'guest:old',
      isGuest: true,
      ttlSeconds: 10,
      encryptionSecret: secret,
      nowSec: 1_000,
    });
    assert.equal(pruneExpiredAuthSessions(2_000), 1);
  });

  it('clones active AniList sessions with independent ids, fresh ciphertext, capped TTL, and independent revocation', () => {
    initDatabase(createTempDbPath());
    const secret = 'test-secret-key-at-least-32-bytes-long!!';

    const source = createAuthSession({
      userId: 'anilist:777',
      anilistUserId: 777,
      anilistToken: 'oauth-token-777',
      isGuest: false,
      ttlSeconds: 1000,
      encryptionSecret: secret,
      nowSec: 1_000,
    });

    // Clone with larger requested TTL -> capped to remaining source TTL (1000 - 200 = 800).
    const cloned = cloneAuthSession({
      sourceSessionId: source.id,
      ttlSeconds: 5000,
      encryptionSecret: secret,
      nowSec: 1_200,
    });
    assert.ok(cloned);
    assert.notEqual(cloned.id, source.id);
    assert.equal(cloned.user_id, 'anilist:777');
    assert.equal(cloned.anilist_user_id, 777);
    assert.equal(cloned.is_guest, 0);
    assert.equal(cloned.expires_at, 2_000);
    assert.notEqual(cloned.anilist_token_enc, source.anilist_token_enc);

    const loadedClone = getAuthSession(cloned.id, secret, 1_300);
    assert.equal(loadedClone?.anilistToken, 'oauth-token-777');
    assert.equal(loadedClone?.anilistUserId, 777);

    // Smaller requested TTL is honored rather than stretched.
    const shortClone = cloneAuthSession({
      sourceSessionId: source.id,
      ttlSeconds: 120,
      encryptionSecret: secret,
      nowSec: 1_200,
    });
    assert.ok(shortClone);
    assert.equal(shortClone.expires_at, 1_320);

    // Revoking the clone leaves the source session active.
    assert.equal(revokeAuthSession(cloned.id), true);
    assert.equal(getAuthSession(cloned.id, secret, 1_300), null);
    assert.equal(getAuthSession(source.id, secret, 1_300)?.anilistToken, 'oauth-token-777');

    // Rejects missing, guest, tokenless, and expired sessions.
    assert.equal(
      cloneAuthSession({
        sourceSessionId: 'does-not-exist',
        ttlSeconds: 600,
        encryptionSecret: secret,
        nowSec: 1_300,
      }),
      null,
    );

    const guest = createAuthSession({
      userId: 'guest:clone-test',
      isGuest: true,
      ttlSeconds: 600,
      encryptionSecret: secret,
      nowSec: 1_000,
    });
    assert.equal(
      cloneAuthSession({
        sourceSessionId: guest.id,
        ttlSeconds: 600,
        encryptionSecret: secret,
        nowSec: 1_100,
      }),
      null,
    );

    const tokenless = createAuthSession({
      userId: 'anilist:no-token',
      anilistUserId: 888,
      anilistToken: null,
      isGuest: false,
      ttlSeconds: 600,
      encryptionSecret: secret,
      nowSec: 1_000,
    });
    assert.equal(
      cloneAuthSession({
        sourceSessionId: tokenless.id,
        ttlSeconds: 600,
        encryptionSecret: secret,
        nowSec: 1_100,
      }),
      null,
    );

    assert.equal(
      cloneAuthSession({
        sourceSessionId: source.id,
        ttlSeconds: 600,
        encryptionSecret: secret,
        nowSec: 2_000,
      }),
      null,
    );
  });
});

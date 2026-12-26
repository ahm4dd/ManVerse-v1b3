import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SqliteDatabase } from './driver.ts';
import { REBUILD_TABLE_DEFS, SCHEMA_V1_SQL, SCHEMA_V2_SQL } from './schema.ts';

export const LATEST_SCHEMA_VERSION = 4;

export function getLegacyDbPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, '.config', 'manverse', 'data.db');
}

export function migrateLegacyDbFileIfNeeded(
  targetDbPath: string,
  legacyDbPath: string = getLegacyDbPath(),
): boolean {
  if (!targetDbPath || targetDbPath === ':memory:') {
    return false;
  }

  const resolvedTarget = path.resolve(targetDbPath);
  const resolvedLegacy = path.resolve(legacyDbPath);

  if (resolvedTarget === resolvedLegacy) {
    return false;
  }

  if (fs.existsSync(resolvedTarget) || !fs.existsSync(resolvedLegacy)) {
    return false;
  }

  fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
  fs.copyFileSync(resolvedLegacy, resolvedTarget);

  for (const suffix of ['-wal', '-shm']) {
    const legacyCompanion = `${resolvedLegacy}${suffix}`;
    const targetCompanion = `${resolvedTarget}${suffix}`;
    if (fs.existsSync(legacyCompanion) && !fs.existsSync(targetCompanion)) {
      fs.copyFileSync(legacyCompanion, targetCompanion);
    }
  }

  return true;
}

function getUserVersion(db: SqliteDatabase): number {
  const row = db.query('PRAGMA user_version;').get<{ user_version: number }>();
  return Number(row?.user_version ?? 0);
}

function setUserVersion(db: SqliteDatabase, version: number): void {
  db.exec(`PRAGMA user_version = ${Math.floor(version)};`);
}

function tableExists(db: SqliteDatabase, table: string): boolean {
  const row = db
    .query('SELECT name FROM sqlite_master WHERE type = ? AND name = ?')
    .get<{ name?: string }>('table', table);
  return Boolean(row?.name);
}

function getTableColumns(db: SqliteDatabase, table: string): Array<{ name: string }> {
  return db.query(`PRAGMA table_info(${table})`).all<{ name: string }>();
}

function ensureColumn(db: SqliteDatabase, table: string, column: string, definition: string): void {
  if (!tableExists(db, table)) return;
  const columns = getTableColumns(db, table);
  if (columns.some((col) => col.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function isTableEmpty(db: SqliteDatabase, table: string): boolean {
  const row = db.query(`SELECT COUNT(*) as count FROM ${table}`).get<{ count: number }>();
  return Number(row?.count ?? 0) === 0;
}

function isLegacyProviderManga(db: SqliteDatabase): boolean {
  if (!tableExists(db, 'provider_manga')) return false;
  return getTableColumns(db, 'provider_manga').some((col) => col.name === 'provider_url');
}

function isLegacyUserLibrary(db: SqliteDatabase): boolean {
  if (!tableExists(db, 'user_library')) return false;
  const cols = getTableColumns(db, 'user_library');
  return cols.some((col) => col.name === 'added_at') || !cols.some((col) => col.name === 'user_id');
}

function renameTableIfNeeded(db: SqliteDatabase, source: string, target: string): void {
  if (!tableExists(db, source) || tableExists(db, target)) return;
  db.exec(`ALTER TABLE ${source} RENAME TO ${target}`);
}

function assertForeignKeysValid(db: SqliteDatabase, context: string): void {
  const violations = db.query('PRAGMA foreign_key_check;').all();
  if (violations.length > 0) {
    throw new Error(
      `Foreign key integrity check failed after ${context}: ${JSON.stringify(violations)}`,
    );
  }
}

function ensureV1CompatibilityColumns(db: SqliteDatabase): void {
  const specs: Array<[string, string, string]> = [
    ['anilist_manga', 'title_romaji', 'TEXT'],
    ['anilist_manga', 'title_english', 'TEXT'],
    ['anilist_manga', 'title_native', 'TEXT'],
    ['anilist_manga', 'description', 'TEXT'],
    ['anilist_manga', 'cover_large', 'TEXT'],
    ['anilist_manga', 'cover_medium', 'TEXT'],
    ['anilist_manga', 'banner_image', 'TEXT'],
    ['anilist_manga', 'status', 'TEXT'],
    ['anilist_manga', 'format', 'TEXT'],
    ['anilist_manga', 'chapters', 'INTEGER'],
    ['anilist_manga', 'volumes', 'INTEGER'],
    ['anilist_manga', 'genres', 'TEXT'],
    ['anilist_manga', 'average_score', 'REAL'],
    ['anilist_manga', 'popularity', 'INTEGER'],
    ['anilist_manga', 'favourites', 'INTEGER'],
    ['anilist_manga', 'updated_at', 'INTEGER'],
    ['anilist_manga', 'country_of_origin', 'TEXT'],
    ['anilist_manga', 'cached_at', 'INTEGER'],
    ['user_library', 'user_id', 'TEXT'],
    ['user_library', 'anilist_entry_id', 'INTEGER'],
    ['user_library', 'created_at', 'INTEGER'],
    ['user_library', 'updated_at', 'INTEGER'],
    ['anilist_sync_state', 'user_id', 'TEXT'],
    ['anilist_sync_state', 'local_status', 'TEXT'],
    ['anilist_sync_state', 'local_progress', 'REAL'],
    ['anilist_sync_state', 'local_score', 'REAL'],
    ['anilist_sync_state', 'anilist_status', 'TEXT'],
    ['anilist_sync_state', 'anilist_progress', 'REAL'],
    ['anilist_sync_state', 'anilist_score', 'REAL'],
    ['anilist_sync_state', 'needs_sync', 'INTEGER'],
    ['anilist_sync_state', 'conflict_state', 'TEXT'],
    ['anilist_sync_state', 'updated_at', 'INTEGER'],
    ['provider_manga', 'image', 'TEXT'],
    ['provider_manga', 'rating', 'TEXT'],
    ['provider_manga', 'chapters', 'TEXT'],
    ['provider_manga', 'genres', 'TEXT'],
    ['provider_manga', 'description', 'TEXT'],
    ['provider_manga', 'author', 'TEXT'],
    ['provider_manga', 'artist', 'TEXT'],
    ['provider_manga', 'serialization', 'TEXT'],
    ['provider_manga', 'updated_on', 'TEXT'],
    ['provider_manga', 'created_at', 'INTEGER'],
    ['provider_manga', 'updated_at', 'INTEGER'],
    ['downloaded_chapters', 'user_id', 'TEXT'],
  ];

  for (const [table, column, def] of specs) {
    ensureColumn(db, table, column, def);
  }
}

function migrateLegacyProviderData(db: SqliteDatabase): void {
  if (
    !tableExists(db, 'provider_manga_legacy') ||
    !tableExists(db, 'provider_manga') ||
    !isTableEmpty(db, 'provider_manga')
  ) {
    return;
  }

  db.exec(`
    INSERT INTO provider_manga (
      provider, provider_id, title, image, status, rating, chapters, genres,
      description, author, artist, serialization, updated_on, is_active,
      domain_changed_from, last_scraped, created_at, updated_at
    )
    SELECT
      provider,
      provider_id,
      title,
      cover_url,
      status,
      NULL,
      COALESCE(latest_chapter, CAST(total_chapters AS TEXT)),
      genres,
      description,
      NULL,
      NULL,
      NULL,
      NULL,
      is_active,
      domain_changed_from,
      last_scraped,
      COALESCE(last_scraped, unixepoch()),
      COALESCE(last_scraped, unixepoch())
    FROM provider_manga_legacy
    WHERE provider IS NOT NULL AND provider_id IS NOT NULL;
  `);
}

function migrateLegacyLibraryData(db: SqliteDatabase): void {
  if (
    !tableExists(db, 'user_library_legacy') ||
    !tableExists(db, 'user_library') ||
    !isTableEmpty(db, 'user_library')
  ) {
    return;
  }

  db.exec(`
    INSERT INTO user_library (
      user_id, anilist_id, provider, provider_manga_id, anilist_entry_id,
      status, progress, score, notes, is_favorite, started_at, completed_at,
      created_at, updated_at
    )
    SELECT
      NULL,
      anilist_id,
      provider,
      provider_manga_id,
      NULL,
      CASE LOWER(status)
        WHEN 'reading' THEN 'CURRENT'
        WHEN 'current' THEN 'CURRENT'
        WHEN 'planned' THEN 'PLANNING'
        WHEN 'planning' THEN 'PLANNING'
        WHEN 'completed' THEN 'COMPLETED'
        WHEN 'dropped' THEN 'DROPPED'
        WHEN 'paused' THEN 'PAUSED'
        WHEN 'on_hold' THEN 'PAUSED'
        ELSE UPPER(status)
      END,
      progress,
      score,
      notes,
      is_favorite,
      started_at,
      completed_at,
      COALESCE(added_at, unixepoch()),
      COALESCE(last_read, added_at, unixepoch())
    FROM user_library_legacy
    WHERE anilist_id IS NOT NULL;
  `);
}

function migrateToV1(db: SqliteDatabase): void {
  // Always disable foreign keys before any potential ALTER TABLE RENAME.
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.transaction(() => {
      const legacyProvider = isLegacyProviderManga(db);
      const legacyLibrary = isLegacyUserLibrary(db);

      if (legacyProvider) {
        renameTableIfNeeded(db, 'provider_manga', 'provider_manga_legacy');
      }
      if (legacyLibrary) {
        renameTableIfNeeded(db, 'user_library', 'user_library_legacy');
      }

      // Ensure legacy pre-versioned tables have any newly indexed columns before running CREATE INDEX.
      ensureV1CompatibilityColumns(db);
      db.exec(SCHEMA_V1_SQL);
      ensureV1CompatibilityColumns(db);

      if (legacyProvider) {
        migrateLegacyProviderData(db);
      }
      if (legacyLibrary) {
        migrateLegacyLibraryData(db);
      }

      assertForeignKeysValid(db, 'migration v1');
      setUserVersion(db, 1);
    })();
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function migrateToV2(db: SqliteDatabase): void {
  db.transaction(() => {
    ensureColumn(db, 'downloaded_chapters', 'user_id', 'TEXT');
    db.exec(SCHEMA_V2_SQL);
    db.exec('CREATE INDEX IF NOT EXISTS idx_downloads_user ON downloaded_chapters (user_id);');
    setUserVersion(db, 2);
  })();
}

function findCorruptedFkTables(db: SqliteDatabase): Array<keyof typeof REBUILD_TABLE_DEFS> {
  const rows = db
    .query(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL`,
    )
    .all<{ name: string; sql: string }>();

  const corrupted: Array<keyof typeof REBUILD_TABLE_DEFS> = [];
  for (const row of rows) {
    if (
      row.name in REBUILD_TABLE_DEFS &&
      (/provider_manga_legacy/i.test(row.sql) || /user_library_legacy/i.test(row.sql))
    ) {
      corrupted.push(row.name as keyof typeof REBUILD_TABLE_DEFS);
    }
  }
  return corrupted;
}

function rebuildTable(
  db: SqliteDatabase,
  tableName: keyof typeof REBUILD_TABLE_DEFS,
): void {
  const def = REBUILD_TABLE_DEFS[tableName];
  const existingCols = new Set(getTableColumns(db, tableName).map((col) => col.name));
  const sharedCols = def.columns.filter((col) => existingCols.has(col));
  const colList = sharedCols.join(', ');
  const selectList = sharedCols
    .map((col) =>
      tableName === 'downloaded_chapters' && col === 'user_id'
        ? "COALESCE(user_id, '') AS user_id"
        : col,
    )
    .join(', ');

  db.exec(`DROP TABLE IF EXISTS ${tableName}__new;`);
  db.exec(def.createSql);
  if (sharedCols.length > 0) {
    db.exec(`INSERT INTO ${tableName}__new (${colList}) SELECT ${selectList} FROM ${tableName};`);
  }
  db.exec(`DROP TABLE ${tableName};`);
  db.exec(`ALTER TABLE ${tableName}__new RENAME TO ${tableName};`);
  if (def.indexesSql.trim().length > 0) {
    db.exec(def.indexesSql);
  }
}

function needsDownloadsV4Upgrade(db: SqliteDatabase): boolean {
  if (!tableExists(db, 'downloaded_chapters')) return false;
  const cols = getTableColumns(db, 'downloaded_chapters');
  if (!cols.some((col) => col.name === 'pages_dir')) return true;
  const row = db
    .query(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'downloaded_chapters'`)
    .get<{ sql?: string }>();
  const sql = row?.sql ?? '';
  return !/UNIQUE\s*\(\s*provider_manga_id\s*,\s*chapter_number\s*,\s*user_id\s*\)/i.test(sql);
}

function migrateToV4(db: SqliteDatabase): void {
  if (!needsDownloadsV4Upgrade(db)) {
    setUserVersion(db, 4);
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.transaction(() => {
      rebuildTable(db, 'downloaded_chapters');
      assertForeignKeysValid(db, 'migration v4 downloaded_chapters');
      setUserVersion(db, 4);
    })();
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function migrateToV3(db: SqliteDatabase): void {
  const corrupted = findCorruptedFkTables(db);
  if (corrupted.length === 0) {
    setUserVersion(db, 3);
    return;
  }

  // Repair child tables whose FKs were rewritten to *_legacy tables by old v2.x migrations.
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.transaction(() => {
      for (const tableName of corrupted) {
        rebuildTable(db, tableName);
      }

      // Drop orphaned legacy tables only if they are empty.
      for (const legacyName of ['provider_manga_legacy', 'user_library_legacy']) {
        if (tableExists(db, legacyName) && isTableEmpty(db, legacyName)) {
          db.exec(`DROP TABLE ${legacyName};`);
        }
      }

      assertForeignKeysValid(db, 'migration v3 FK repair');
      setUserVersion(db, 3);
    })();
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function runMigrations(db: SqliteDatabase): void {
  let version = getUserVersion(db);
  if (version >= LATEST_SCHEMA_VERSION) {
    return;
  }

  if (version < 1) {
    migrateToV1(db);
    version = 1;
  }

  if (version < 2) {
    migrateToV2(db);
    version = 2;
  }

  if (version < 3) {
    migrateToV3(db);
    version = 3;
  }

  if (version < 4) {
    migrateToV4(db);
    version = 4;
  }
}

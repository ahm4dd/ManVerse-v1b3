/**
 * Inlined SQLite schemas so compiled single-file sidecars never depend on
 * external `.sql` files at runtime.
 */

export const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS anilist_manga (
  id INTEGER PRIMARY KEY,
  title_romaji TEXT NOT NULL,
  title_english TEXT,
  title_native TEXT,
  description TEXT,
  cover_large TEXT,
  cover_medium TEXT,
  banner_image TEXT,
  status TEXT,
  format TEXT,
  chapters INTEGER,
  volumes INTEGER,
  genres TEXT,
  average_score REAL,
  popularity INTEGER,
  favourites INTEGER,
  updated_at INTEGER,
  country_of_origin TEXT,
  cached_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_anilist_title_romaji ON anilist_manga (title_romaji);
CREATE INDEX IF NOT EXISTS idx_anilist_status ON anilist_manga (status);

CREATE TABLE IF NOT EXISTS provider_manga (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  title TEXT NOT NULL,
  image TEXT,
  status TEXT,
  rating TEXT,
  chapters TEXT,
  genres TEXT,
  description TEXT,
  author TEXT,
  artist TEXT,
  serialization TEXT,
  updated_on TEXT,
  is_active INTEGER DEFAULT 1,
  domain_changed_from TEXT,
  last_scraped INTEGER,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch()),
  UNIQUE(provider, provider_id)
);

CREATE INDEX IF NOT EXISTS idx_provider_title ON provider_manga (title);

CREATE TABLE IF NOT EXISTS manga_mappings (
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
  FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mapping_active
  ON manga_mappings (anilist_id, provider)
  WHERE is_active = 1;
CREATE INDEX IF NOT EXISTS idx_mapping_provider_manga ON manga_mappings (provider_manga_id);
CREATE INDEX IF NOT EXISTS idx_mapping_anilist ON manga_mappings (anilist_id);

CREATE TABLE IF NOT EXISTS user_library (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  anilist_id INTEGER,
  provider TEXT,
  provider_manga_id INTEGER,
  anilist_entry_id INTEGER,
  status TEXT NOT NULL,
  progress REAL DEFAULT 0,
  score REAL,
  notes TEXT,
  is_favorite INTEGER DEFAULT 0,
  started_at INTEGER,
  completed_at INTEGER,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch()),
  FOREIGN KEY (anilist_id) REFERENCES anilist_manga (id) ON DELETE SET NULL,
  FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_library_user ON user_library (user_id);
CREATE INDEX IF NOT EXISTS idx_library_status ON user_library (status);
CREATE INDEX IF NOT EXISTS idx_library_user_status_updated
  ON user_library (user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_library_provider_manga ON user_library (provider_manga_id);
CREATE INDEX IF NOT EXISTS idx_library_anilist ON user_library (anilist_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_user_anilist ON user_library (user_id, anilist_id);

CREATE TABLE IF NOT EXISTS downloaded_chapters (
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

CREATE INDEX IF NOT EXISTS idx_downloads_downloaded_at ON downloaded_chapters (downloaded_at DESC);

CREATE TABLE IF NOT EXISTS anilist_sync_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  anilist_id INTEGER NOT NULL,
  local_status TEXT,
  local_progress REAL,
  local_score REAL,
  anilist_status TEXT,
  anilist_progress REAL,
  anilist_score REAL,
  needs_sync INTEGER DEFAULT 0,
  conflict_state TEXT,
  updated_at INTEGER DEFAULT (unixepoch()),
  FOREIGN KEY (anilist_id) REFERENCES anilist_manga (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sync_user ON anilist_sync_state (user_id);
CREATE INDEX IF NOT EXISTS idx_sync_user_needs_updated
  ON anilist_sync_state (user_id, needs_sync, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_user_anilist ON anilist_sync_state (user_id, anilist_id);

CREATE TABLE IF NOT EXISTS provider_domains (
  provider TEXT PRIMARY KEY,
  current_domain TEXT NOT NULL,
  previous_domains TEXT,
  is_active INTEGER DEFAULT 1,
  updated_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS custom_providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  selectors TEXT NOT NULL,
  is_active INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS provider_release_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_manga_id INTEGER NOT NULL,
  last_chapter TEXT,
  last_title TEXT,
  last_checked_at INTEGER DEFAULT (unixepoch()),
  last_seen_at INTEGER DEFAULT (unixepoch()),
  FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE CASCADE,
  UNIQUE(provider_manga_id)
);
`;

export const SCHEMA_V2_SQL = `
CREATE TABLE IF NOT EXISTS scraper_cache (
  cache_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scraper_cache_scope ON scraper_cache (provider, operation);
CREATE INDEX IF NOT EXISTS idx_scraper_cache_expires ON scraper_cache (expires_at);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  anilist_user_id INTEGER,
  anilist_token_enc TEXT,
  is_guest INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions (expires_at);
`;

export const REBUILD_TABLE_DEFS = {
  manga_mappings: {
    createSql: `
      CREATE TABLE manga_mappings__new (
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
        FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE CASCADE
      );
    `,
    columns: [
      'id',
      'anilist_id',
      'provider',
      'provider_manga_id',
      'mapping_source',
      'is_active',
      'replaced_by',
      'created_at',
      'updated_at',
    ],
    indexesSql: `
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mapping_active
        ON manga_mappings (anilist_id, provider)
        WHERE is_active = 1;
      CREATE INDEX IF NOT EXISTS idx_mapping_provider_manga ON manga_mappings (provider_manga_id);
      CREATE INDEX IF NOT EXISTS idx_mapping_anilist ON manga_mappings (anilist_id);
    `,
  },
  downloaded_chapters: {
    createSql: `
      CREATE TABLE downloaded_chapters__new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_manga_id INTEGER NOT NULL,
        chapter_number TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size INTEGER,
        pages_dir TEXT,
        user_id TEXT NOT NULL DEFAULT '',
        downloaded_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE CASCADE,
        UNIQUE(provider_manga_id, chapter_number, user_id)
      );
    `,
    columns: [
      'id',
      'provider_manga_id',
      'chapter_number',
      'file_path',
      'file_size',
      'pages_dir',
      'user_id',
      'downloaded_at',
    ],
    indexesSql: `
      CREATE INDEX IF NOT EXISTS idx_downloads_downloaded_at ON downloaded_chapters (downloaded_at DESC);
      CREATE INDEX IF NOT EXISTS idx_downloads_user ON downloaded_chapters (user_id);
    `,
  },
  user_library: {
    createSql: `
      CREATE TABLE user_library__new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        anilist_id INTEGER,
        provider TEXT,
        provider_manga_id INTEGER,
        anilist_entry_id INTEGER,
        status TEXT NOT NULL,
        progress REAL DEFAULT 0,
        score REAL,
        notes TEXT,
        is_favorite INTEGER DEFAULT 0,
        started_at INTEGER,
        completed_at INTEGER,
        created_at INTEGER DEFAULT (unixepoch()),
        updated_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (anilist_id) REFERENCES anilist_manga (id) ON DELETE SET NULL,
        FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE SET NULL
      );
    `,
    columns: [
      'id',
      'user_id',
      'anilist_id',
      'provider',
      'provider_manga_id',
      'anilist_entry_id',
      'status',
      'progress',
      'score',
      'notes',
      'is_favorite',
      'started_at',
      'completed_at',
      'created_at',
      'updated_at',
    ],
    indexesSql: `
      CREATE INDEX IF NOT EXISTS idx_library_user ON user_library (user_id);
      CREATE INDEX IF NOT EXISTS idx_library_status ON user_library (status);
      CREATE INDEX IF NOT EXISTS idx_library_user_status_updated
        ON user_library (user_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_library_provider_manga ON user_library (provider_manga_id);
      CREATE INDEX IF NOT EXISTS idx_library_anilist ON user_library (anilist_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_library_user_anilist ON user_library (user_id, anilist_id);
    `,
  },
  provider_release_state: {
    createSql: `
      CREATE TABLE provider_release_state__new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_manga_id INTEGER NOT NULL,
        last_chapter TEXT,
        last_title TEXT,
        last_checked_at INTEGER DEFAULT (unixepoch()),
        last_seen_at INTEGER DEFAULT (unixepoch()),
        FOREIGN KEY (provider_manga_id) REFERENCES provider_manga (id) ON DELETE CASCADE,
        UNIQUE(provider_manga_id)
      );
    `,
    columns: [
      'id',
      'provider_manga_id',
      'last_chapter',
      'last_title',
      'last_checked_at',
      'last_seen_at',
    ],
    indexesSql: '',
  },
} as const;

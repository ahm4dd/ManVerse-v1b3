import { getDatabase } from './db.ts';

export interface ScraperCacheEntry<T = unknown> {
  payload: T;
  expiresAt: number;
  updatedAt: number;
}

export interface SetScraperCacheInput<T = unknown> {
  key: string;
  provider: string;
  operation: string;
  payload: T;
  ttlMs: number;
  nowMs?: number;
}

export function getScraperCacheEntry<T = unknown>(
  key: string,
  nowMs: number = Date.now(),
): ScraperCacheEntry<T> | null {
  const db = getDatabase();
  const row = db
    .query(
      'SELECT payload, expires_at, updated_at FROM scraper_cache WHERE cache_key = ?',
    )
    .get<{ payload: string; expires_at: number; updated_at: number }>(key);

  if (!row) return null;

  if (row.expires_at <= nowMs) {
    deleteScraperCacheEntry(key);
    return null;
  }

  try {
    return {
      payload: JSON.parse(row.payload) as T,
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
    };
  } catch {
    // Delete corrupt cache payloads so callers cleanly re-fetch.
    deleteScraperCacheEntry(key);
    return null;
  }
}

export function setScraperCacheEntry<T = unknown>(input: SetScraperCacheInput<T>): void {
  const db = getDatabase();
  const now = input.nowMs ?? Date.now();
  const expiresAt = now + Math.max(0, input.ttlMs);
  const serialized = JSON.stringify(input.payload);

  db.query(
    `INSERT INTO scraper_cache (cache_key, provider, operation, payload, expires_at, updated_at)
     VALUES ($cache_key, $provider, $operation, $payload, $expires_at, $updated_at)
     ON CONFLICT(cache_key) DO UPDATE SET
       provider = excluded.provider,
       operation = excluded.operation,
       payload = excluded.payload,
       expires_at = excluded.expires_at,
       updated_at = excluded.updated_at`,
  ).run({
    $cache_key: input.key,
    $provider: input.provider,
    $operation: input.operation,
    $payload: serialized,
    $expires_at: expiresAt,
    $updated_at: now,
  });
}

export function deleteScraperCacheEntry(key: string): number {
  const db = getDatabase();
  return db.query('DELETE FROM scraper_cache WHERE cache_key = ?').run(key).changes;
}

export function clearScraperCache(options?: {
  provider?: string;
  operation?: string;
}): number {
  const db = getDatabase();
  const provider = options?.provider;
  const operation = options?.operation;

  if (provider && operation) {
    return db
      .query('DELETE FROM scraper_cache WHERE provider = ? AND operation = ?')
      .run(provider, operation).changes;
  }
  if (provider) {
    return db.query('DELETE FROM scraper_cache WHERE provider = ?').run(provider).changes;
  }
  if (operation) {
    return db.query('DELETE FROM scraper_cache WHERE operation = ?').run(operation).changes;
  }

  return db.query('DELETE FROM scraper_cache').run().changes;
}

export function pruneExpiredScraperCache(nowMs: number = Date.now()): number {
  const db = getDatabase();
  return db.query('DELETE FROM scraper_cache WHERE expires_at <= ?').run(nowMs).changes;
}

export function enforceScraperCacheLimit(maxRows: number): number {
  const safeMax = Math.max(0, Math.floor(maxRows));
  const db = getDatabase();

  if (safeMax === 0) {
    return db.query('DELETE FROM scraper_cache').run().changes;
  }

  return db
    .query(
      `DELETE FROM scraper_cache
       WHERE cache_key NOT IN (
         SELECT cache_key FROM scraper_cache ORDER BY updated_at DESC LIMIT ?
       )`,
    )
    .run(safeMax).changes;
}

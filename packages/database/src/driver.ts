import { createRequire } from 'node:module';

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface SqliteStatement {
  run(...params: unknown[]): SqliteRunResult;
  get<T = Record<string, unknown>>(...params: unknown[]): T | undefined;
  all<T = Record<string, unknown>>(...params: unknown[]): T[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  query(sql: string): SqliteStatement;
  transaction<T>(fn: () => T): () => T;
  close(): void;
  readonly path: string;
  readonly runtime: 'bun' | 'node';
}

interface RawStatement {
  run(...params: unknown[]): { changes?: number | bigint; lastInsertRowid?: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface RawDatabase {
  exec(sql: string): void;
  prepare(sql: string): RawStatement;
  close(): void;
}

type RawDatabaseConstructor = new (filePath: string) => RawDatabase;

const require = createRequire(import.meta.url);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeBindingValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function normalizeParams(params: unknown[]): unknown[] {
  if (params.length === 0) return [];
  if (params.length === 1 && isPlainObject(params[0])) {
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(params[0])) {
      normalized[key] = normalizeBindingValue(value);
    }
    return [normalized];
  }
  return params.map(normalizeBindingValue);
}

function wrapStatement(raw: RawStatement): SqliteStatement {
  return {
    run(...params: unknown[]): SqliteRunResult {
      const result = raw.run(...normalizeParams(params));
      return {
        changes: Number(result?.changes ?? 0),
        lastInsertRowid: Number(result?.lastInsertRowid ?? 0),
      };
    },
    get<T = Record<string, unknown>>(...params: unknown[]): T | undefined {
      const row = raw.get(...normalizeParams(params));
      return (row === null ? undefined : row) as T | undefined;
    },
    all<T = Record<string, unknown>>(...params: unknown[]): T[] {
      return raw.all(...normalizeParams(params)) as T[];
    },
  };
}

function loadRawDatabaseConstructor(): {
  DatabaseCtor: RawDatabaseConstructor;
  runtime: 'bun' | 'node';
} {
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
  if (isBun) {
    const bunSqlite = require('bun:sqlite') as { Database: RawDatabaseConstructor };
    return { DatabaseCtor: bunSqlite.Database, runtime: 'bun' };
  }

  const nodeSqlite = require('node:sqlite') as { DatabaseSync: RawDatabaseConstructor };
  return { DatabaseCtor: nodeSqlite.DatabaseSync, runtime: 'node' };
}

export function openSqliteDatabase(filePath: string): SqliteDatabase {
  const { DatabaseCtor, runtime } = loadRawDatabaseConstructor();
  const raw = new DatabaseCtor(filePath);
  const statementCache = new Map<string, SqliteStatement>();
  let txDepth = 0;

  // Mandatory durability, concurrency, and integrity pragmas.
  raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA busy_timeout = 5000;');
  raw.exec('PRAGMA synchronous = NORMAL;');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec('PRAGMA temp_store = MEMORY;');

  const getOrPrepare = (sql: string): SqliteStatement => {
    const cached = statementCache.get(sql);
    if (cached) return cached;
    const stmt = wrapStatement(raw.prepare(sql));
    statementCache.set(sql, stmt);
    return stmt;
  };

  return {
    path: filePath,
    runtime,
    exec(sql: string): void {
      raw.exec(sql);
    },
    prepare(sql: string): SqliteStatement {
      return getOrPrepare(sql);
    },
    query(sql: string): SqliteStatement {
      return getOrPrepare(sql);
    },
    transaction<T>(fn: () => T): () => T {
      return () => {
        const isTopLevel = txDepth === 0;
        const savepoint = `sp_${txDepth}`;
        if (isTopLevel) {
          raw.exec('BEGIN IMMEDIATE;');
        } else {
          raw.exec(`SAVEPOINT ${savepoint};`);
        }
        txDepth += 1;

        try {
          const result = fn();
          txDepth -= 1;
          if (isTopLevel) {
            raw.exec('COMMIT;');
          } else {
            raw.exec(`RELEASE SAVEPOINT ${savepoint};`);
          }
          return result;
        } catch (error) {
          txDepth -= 1;
          if (isTopLevel) {
            raw.exec('ROLLBACK;');
          } else {
            raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint};`);
            raw.exec(`RELEASE SAVEPOINT ${savepoint};`);
          }
          throw error;
        }
      };
    },
    close(): void {
      statementCache.clear();
      raw.close();
    },
  };
}

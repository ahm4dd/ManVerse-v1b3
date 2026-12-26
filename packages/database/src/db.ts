import { resolveAppPaths } from '@manverse/core/paths';
import fs from 'node:fs';
import path from 'node:path';
import { openSqliteDatabase, type SqliteDatabase } from './driver.ts';
import { migrateLegacyDbFileIfNeeded, runMigrations } from './migrations.ts';

let db: SqliteDatabase | null = null;
let currentDbPath: string | null = null;

function resolveTargetDbPath(dbPath?: string): string {
  if (dbPath && dbPath.trim().length > 0) {
    return dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath);
  }
  return resolveAppPaths().dbPath;
}

function ensureDirectory(filePath: string): void {
  if (filePath === ':memory:') return;
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function initDatabase(dbPath?: string): SqliteDatabase {
  const targetPath = resolveTargetDbPath(dbPath);

  if (db && currentDbPath === targetPath) {
    return db;
  }

  if (db && currentDbPath !== targetPath) {
    closeDatabase();
  }

  if (targetPath !== ':memory:') {
    migrateLegacyDbFileIfNeeded(targetPath);
    ensureDirectory(targetPath);
  }

  const instance = openSqliteDatabase(targetPath);
  try {
    runMigrations(instance);
  } catch (error) {
    instance.close();
    throw error;
  }

  db = instance;
  currentDbPath = targetPath;
  return db;
}

export function getDatabase(): SqliteDatabase {
  return db ?? initDatabase();
}

export function getDatabasePath(): string | null {
  return currentDbPath;
}

export function migrate(target: SqliteDatabase = getDatabase()): void {
  runMigrations(target);
}

export function runInTransaction<T>(fn: () => T): T {
  return getDatabase().transaction(fn)();
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
    currentDbPath = null;
  }
}

export function resetDatabase(dbPath?: string): void {
  const targetPath = resolveTargetDbPath(dbPath ?? currentDbPath ?? undefined);
  closeDatabase();

  if (targetPath === ':memory:') {
    return;
  }

  for (const file of [targetPath, `${targetPath}-wal`, `${targetPath}-shm`]) {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
  }
}

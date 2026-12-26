import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export interface AppPaths {
  dataDir: string;
  configDir: string;
  cacheDir: string;
  logDir: string;
  downloadsDir: string;
  dbPath: string;
}

export interface ResolvePathsOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function trimmedEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveAppPaths(options: ResolvePathsOptions = {}): AppPaths {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;

  let defaultDataDir: string;
  let defaultConfigDir: string;
  let defaultCacheDir: string;
  let defaultLogDir: string;
  let defaultDownloadsDir: string;

  if (platform === 'win32') {
    const appData = trimmedEnv(env, 'APPDATA') ?? pathImpl.join(homeDir, 'AppData', 'Roaming');
    const localAppData =
      trimmedEnv(env, 'LOCALAPPDATA') ?? pathImpl.join(homeDir, 'AppData', 'Local');

    defaultDataDir = pathImpl.join(appData, 'ManVerse');
    defaultConfigDir = defaultDataDir;
    defaultCacheDir = pathImpl.join(localAppData, 'ManVerse', 'cache');
    defaultLogDir = pathImpl.join(localAppData, 'ManVerse', 'logs');
    defaultDownloadsDir = pathImpl.join(localAppData, 'ManVerse', 'downloads');
  } else if (platform === 'darwin') {
    const appSupport = pathImpl.join(homeDir, 'Library', 'Application Support', 'ManVerse');
    defaultDataDir = appSupport;
    defaultConfigDir = appSupport;
    defaultCacheDir = pathImpl.join(homeDir, 'Library', 'Caches', 'ManVerse');
    defaultLogDir = pathImpl.join(homeDir, 'Library', 'Logs', 'ManVerse');
    defaultDownloadsDir = pathImpl.join(appSupport, 'downloads');
  } else {
    const xdgData = trimmedEnv(env, 'XDG_DATA_HOME') ?? pathImpl.join(homeDir, '.local', 'share');
    const xdgConfig = trimmedEnv(env, 'XDG_CONFIG_HOME') ?? pathImpl.join(homeDir, '.config');
    const xdgCache = trimmedEnv(env, 'XDG_CACHE_HOME') ?? pathImpl.join(homeDir, '.cache');
    const xdgState = trimmedEnv(env, 'XDG_STATE_HOME') ?? pathImpl.join(homeDir, '.local', 'state');

    defaultDataDir = pathImpl.join(xdgData, 'manverse');
    defaultConfigDir = pathImpl.join(xdgConfig, 'manverse');
    defaultCacheDir = pathImpl.join(xdgCache, 'manverse');
    defaultLogDir = pathImpl.join(xdgState, 'manverse', 'logs');
    defaultDownloadsDir = pathImpl.join(defaultDataDir, 'downloads');
  }

  const dataDir = trimmedEnv(env, 'MANVERSE_DATA_DIR') ?? defaultDataDir;
  const configDir = trimmedEnv(env, 'MANVERSE_CONFIG_DIR') ?? defaultConfigDir;
  const cacheDir = trimmedEnv(env, 'MANVERSE_CACHE_DIR') ?? defaultCacheDir;
  const logDir = trimmedEnv(env, 'MANVERSE_LOG_DIR') ?? defaultLogDir;
  const downloadsDir = trimmedEnv(env, 'MANVERSE_DOWNLOAD_PATH') ?? defaultDownloadsDir;
  const dbPath = trimmedEnv(env, 'MANVERSE_DB_PATH') ?? pathImpl.join(dataDir, 'data.db');

  return {
    dataDir,
    configDir,
    cacheDir,
    logDir,
    downloadsDir,
    dbPath,
  };
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

export function sanitizePathSegment(input: string, fallback = 'item'): string {
  const raw = typeof input === 'string' ? input : '';
  const trimmed = raw.trim();

  // If the input looks like a URL, hash it so schemes/hosts/colons never leak into filesystem paths.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    const safeFallback = fallback.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim() || 'item';
    return `${safeFallback}-${shortHash(trimmed)}`;
  }

  let cleaned = trimmed
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+/, '')
    .replace(/[.\s-]+$/, '');

  // Guard traversal tokens if somehow still present.
  if (cleaned === '..' || cleaned === '.') {
    cleaned = '';
  }

  if (cleaned.length > 120) {
    cleaned = cleaned.slice(0, 120).replace(/[.\s-]+$/, '');
  }

  if (!cleaned) {
    if (trimmed.length > 0) {
      const safeFallback = fallback.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim() || 'item';
      return `${safeFallback}-${shortHash(trimmed)}`;
    }
    return fallback;
  }

  if (WINDOWS_RESERVED_NAMES.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }

  return cleaned;
}

export function sanitizeDisplayPathSegment(value: string, maxLength = 120): string {
  const raw = typeof value === 'string' ? value : '';
  const trimmed = raw.trim();
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 120;

  // Never leak URLs/schemes/hosts into filesystem paths.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    return `item-${shortHash(trimmed)}`.slice(0, limit);
  }

  let cleaned = trimmed
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');

  if (cleaned === '.' || cleaned === '..') {
    cleaned = '';
  }

  if (cleaned.length > limit) {
    cleaned = cleaned.slice(0, limit).replace(/[.\s]+$/, '');
  }

  if (!cleaned) {
    if (trimmed.length > 0) {
      return `item-${shortHash(trimmed)}`.slice(0, limit);
    }
    return 'item';
  }

  if (WINDOWS_RESERVED_NAMES.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }

  return cleaned;
}

export function formatChapterFileNumber(chapterNumber: string): string {
  const trimmed = typeof chapterNumber === 'string' ? chapterNumber.trim() : '';
  const numericMatch = trimmed.match(/^(\d+)(?:\.(\d+))?$/);
  if (numericMatch) {
    const paddedInt = numericMatch[1].padStart(3, '0');
    return numericMatch[2] !== undefined ? `${paddedInt}.${numericMatch[2]}` : paddedInt;
  }

  return sanitizeDisplayPathSegment(trimmed || 'chapter');
}

export function assertPathInsideDir(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  const cmpRoot = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
  const cmpTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
  const rootWithSep = cmpRoot.endsWith(path.sep) ? cmpRoot : `${cmpRoot}${path.sep}`;

  if (cmpTarget !== cmpRoot && !cmpTarget.startsWith(rootWithSep)) {
    throw new Error('Path traversal detected: target escapes allowed root directory');
  }

  return resolvedTarget;
}

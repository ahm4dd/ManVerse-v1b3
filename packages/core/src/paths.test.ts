import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assertPathInsideDir,
  formatChapterFileNumber,
  resolveAppPaths,
  sanitizeDisplayPathSegment,
  sanitizePathSegment,
} from './paths.ts';

describe('resolveAppPaths', () => {
  it('resolves Windows paths under APPDATA and LOCALAPPDATA', () => {
    const paths = resolveAppPaths({
      platform: 'win32',
      homeDir: 'C:\\Users\\Alice',
      env: {
        APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
        LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
      },
    });

    assert.equal(paths.dataDir, 'C:\\Users\\Alice\\AppData\\Roaming\\ManVerse');
    assert.equal(paths.configDir, 'C:\\Users\\Alice\\AppData\\Roaming\\ManVerse');
    assert.equal(paths.cacheDir, 'C:\\Users\\Alice\\AppData\\Local\\ManVerse\\cache');
    assert.equal(paths.logDir, 'C:\\Users\\Alice\\AppData\\Local\\ManVerse\\logs');
    assert.equal(paths.downloadsDir, 'C:\\Users\\Alice\\AppData\\Local\\ManVerse\\downloads');
    assert.equal(paths.dbPath, 'C:\\Users\\Alice\\AppData\\Roaming\\ManVerse\\data.db');
  });

  it('resolves macOS paths under Library', () => {
    const paths = resolveAppPaths({
      platform: 'darwin',
      homeDir: '/Users/alice',
      env: {},
    });

    assert.equal(paths.dataDir, '/Users/alice/Library/Application Support/ManVerse');
    assert.equal(paths.cacheDir, '/Users/alice/Library/Caches/ManVerse');
    assert.equal(paths.logDir, '/Users/alice/Library/Logs/ManVerse');
    assert.equal(paths.downloadsDir, '/Users/alice/Library/Application Support/ManVerse/downloads');
    assert.equal(paths.dbPath, '/Users/alice/Library/Application Support/ManVerse/data.db');
  });

  it('resolves Linux XDG paths with fallbacks and explicit env overrides', () => {
    const paths = resolveAppPaths({
      platform: 'linux',
      homeDir: '/home/alice',
      env: {
        XDG_DATA_HOME: '/xdg/data',
        XDG_CACHE_HOME: '/xdg/cache',
        MANVERSE_LOG_DIR: '/custom/logs',
        MANVERSE_DB_PATH: '/custom/manverse.db',
      },
    });

    assert.equal(paths.dataDir, '/xdg/data/manverse');
    assert.equal(paths.configDir, '/home/alice/.config/manverse');
    assert.equal(paths.cacheDir, '/xdg/cache/manverse');
    assert.equal(paths.logDir, '/custom/logs');
    assert.equal(paths.downloadsDir, '/xdg/data/manverse/downloads');
    assert.equal(paths.dbPath, '/custom/manverse.db');
  });

  it('ignores blank env overrides', () => {
    const paths = resolveAppPaths({
      platform: 'linux',
      homeDir: '/home/alice',
      env: { MANVERSE_DATA_DIR: '   ', MANVERSE_DB_PATH: '' },
    });

    assert.equal(paths.dataDir, '/home/alice/.local/share/manverse');
    assert.equal(paths.dbPath, '/home/alice/.local/share/manverse/data.db');
  });
});

describe('sanitizePathSegment', () => {
  it('strips Windows-illegal chars, control chars, and trailing dots/spaces', () => {
    assert.equal(sanitizePathSegment('My: Series? <1> / "Vol"*\\  ... '), 'My-Series-1-Vol');
    assert.equal(sanitizePathSegment('hello\x00world\x1f'), 'helloworld');
  });

  it('guards Windows reserved device names', () => {
    assert.equal(sanitizePathSegment('CON'), '_CON');
    assert.equal(sanitizePathSegment('nul.txt'), '_nul.txt');
    assert.equal(sanitizePathSegment('COM1'), '_COM1');
  });

  it('hashes raw URLs instead of emitting colons or slashes', () => {
    const result = sanitizePathSegment('https://asuracomic.net/series/solo-leveling', 'series');
    assert.match(result, /^series-[a-f0-9]{12}$/);
    assert.equal(result.includes(':'), false);
    assert.equal(result.includes('/'), false);
  });

  it('falls back safely on empty or dot traversal inputs', () => {
    assert.equal(sanitizePathSegment(''), 'item');
    assert.match(sanitizePathSegment('..', 'chapter'), /^chapter-[a-f0-9]{12}$/);
    assert.equal(sanitizePathSegment('../../../etc/passwd').includes('..'), false);
  });
});

describe('assertPathInsideDir', () => {
  it('allows paths inside root and rejects traversal / prefix-sibling attacks', () => {
    const root = path.join(os.tmpdir(), 'manverse-root');
    const inside = path.join(root, 'AsuraScans', 'series-1', 'ch-1.pdf');
    assert.equal(assertPathInsideDir(root, inside), path.resolve(inside));
    assert.equal(assertPathInsideDir(root, root), path.resolve(root));

    assert.throws(
      () => assertPathInsideDir(root, path.join(root, '..', 'outside.pdf')),
      /Path traversal detected/,
    );
    assert.throws(
      () => assertPathInsideDir(root, `${root}-evil/file.pdf`),
      /Path traversal detected/,
    );
  });
});

describe('sanitizeDisplayPathSegment', () => {
  it('preserves single spaces for display titles while stripping illegal characters', () => {
    assert.equal(sanitizeDisplayPathSegment('Solo Leveling'), 'Solo Leveling');
    assert.equal(sanitizeDisplayPathSegment('  Re:   Zero  <Vol 1>?  '), 'Re Zero Vol 1');
    assert.equal(sanitizeDisplayPathSegment('hello\x00world\x1f'), 'helloworld');
    assert.equal(sanitizeDisplayPathSegment('...Leading and Trailing...'), 'Leading and Trailing');
  });

  it('guards traversal, URLs, Windows reserved names, and enforces maxLength', () => {
    assert.equal(sanitizeDisplayPathSegment('CON'), '_CON');
    assert.equal(sanitizeDisplayPathSegment('nul.txt'), '_nul.txt');
    assert.equal(sanitizeDisplayPathSegment('LPT9'), '_LPT9');
    assert.match(sanitizeDisplayPathSegment('..'), /^item-[a-f0-9]{12}$/);
    assert.match(
      sanitizeDisplayPathSegment('https://asuracomic.net/series/solo-leveling'),
      /^item-[a-f0-9]{12}$/,
    );
    assert.equal(sanitizeDisplayPathSegment(''), 'item');
    assert.equal(sanitizeDisplayPathSegment('A Very Long Title.', 10), 'A Very Lon');
  });
});

describe('formatChapterFileNumber', () => {
  it('zero-pads integer chapters and preserves decimals', () => {
    assert.equal(formatChapterFileNumber('1'), '001');
    assert.equal(formatChapterFileNumber('12'), '012');
    assert.equal(formatChapterFileNumber('123'), '123');
    assert.equal(formatChapterFileNumber('1234'), '1234');
    assert.equal(formatChapterFileNumber('12.5'), '012.5');
    assert.equal(formatChapterFileNumber(' 7.25 '), '007.25');
  });

  it('sanitizes non-numeric chapter numbers safely', () => {
    assert.equal(formatChapterFileNumber('Prologue: Part 1'), 'Prologue Part 1');
    assert.equal(formatChapterFileNumber(''), 'chapter');
    assert.match(formatChapterFileNumber('..'), /^item-[a-f0-9]{12}$/);
  });
});

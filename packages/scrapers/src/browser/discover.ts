import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface DiscoverBrowserOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  existsSync?: (target: string) => boolean;
  readdirSync?: (target: string) => string[];
}

function readSubdirsSafe(
  dir: string,
  readdirSync: (target: string) => string[],
): string[] {
  try {
    return readdirSync(dir);
  } catch {
    // Missing cache directory is expected when Puppeteer has not downloaded a browser.
    return [];
  }
}

function findInPuppeteerCache(
  cacheDir: string,
  platform: NodeJS.Platform,
  pathImpl: typeof path.posix | typeof path.win32,
  existsSync: (target: string) => boolean,
  readdirSync: (target: string) => string[],
): string | null {
  const groups: Array<{ root: string; relativeCandidates: string[] }> = [];

  if (platform === 'win32') {
    groups.push(
      {
        root: pathImpl.join(cacheDir, 'chrome'),
        relativeCandidates: [
          pathImpl.join('chrome-win64', 'chrome.exe'),
          pathImpl.join('chrome-win32', 'chrome.exe'),
        ],
      },
      {
        root: pathImpl.join(cacheDir, 'chrome-headless-shell'),
        relativeCandidates: [
          pathImpl.join('chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
        ],
      },
    );
  } else if (platform === 'darwin') {
    groups.push({
      root: pathImpl.join(cacheDir, 'chrome'),
      relativeCandidates: [
        pathImpl.join(
          'chrome-mac-arm64',
          'Google Chrome for Testing.app',
          'Contents',
          'MacOS',
          'Google Chrome for Testing',
        ),
        pathImpl.join(
          'chrome-mac-x64',
          'Google Chrome for Testing.app',
          'Contents',
          'MacOS',
          'Google Chrome for Testing',
        ),
      ],
    });
  } else {
    groups.push(
      {
        root: pathImpl.join(cacheDir, 'chrome'),
        relativeCandidates: [
          pathImpl.join('chrome-linux64', 'chrome'),
          pathImpl.join('chrome-linux', 'chrome'),
        ],
      },
      {
        root: pathImpl.join(cacheDir, 'chrome-headless-shell'),
        relativeCandidates: [
          pathImpl.join('chrome-headless-shell-linux64', 'chrome-headless-shell'),
        ],
      },
    );
  }

  for (const group of groups) {
    const entries = readSubdirsSafe(group.root, readdirSync);
    for (const entry of entries) {
      for (const rel of group.relativeCandidates) {
        const candidate = pathImpl.join(group.root, entry, rel);
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  return null;
}

export function discoverBrowserExecutable(options: DiscoverBrowserOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const existsSync = options.existsSync ?? fs.existsSync;
  const readdirSync =
    options.readdirSync ??
    ((target: string) =>
      fs
        .readdirSync(target, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name));
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;

  // 1. Explicit validated env override.
  for (const rawPath of [env.PUPPETEER_EXECUTABLE_PATH, env.CHROME_PATH]) {
    const candidate = rawPath?.trim();
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }

  // 2. System-installed browsers (on Windows, prefer Chrome before Edge/Brave).
  const systemCandidates: string[] = [];
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    const programFilesX86 =
      env['ProgramFiles(x86)'] || env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA || pathImpl.join(homeDir, 'AppData', 'Local');

    systemCandidates.push(
      pathImpl.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      pathImpl.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      pathImpl.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      pathImpl.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      pathImpl.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      pathImpl.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      pathImpl.join(programFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      pathImpl.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    );
  } else if (platform === 'darwin') {
    systemCandidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    systemCandidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/usr/bin/brave-browser',
      '/snap/bin/chromium',
      '/var/lib/flatpak/exports/bin/com.google.Chrome',
      '/var/lib/flatpak/exports/bin/org.chromium.Chromium',
    );
  }

  for (const candidate of systemCandidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  // 3. Puppeteer cache directory fallback.
  const cacheDirs = [
    env.PUPPETEER_CACHE_DIR?.trim(),
    pathImpl.join(homeDir, '.cache', 'puppeteer'),
  ].filter((dir): dir is string => Boolean(dir));

  for (const cacheDir of cacheDirs) {
    const cached = findInPuppeteerCache(cacheDir, platform, pathImpl, existsSync, readdirSync);
    if (cached) return cached;
  }

  return null;
}

export interface BrowserDetectionInfo {
  available: boolean;
  executablePath: string | null;
  name: string | null;
}

function classifyBrowserName(executablePath: string): string {
  const lower = executablePath.toLowerCase();
  if (lower.includes('msedge')) return 'Microsoft Edge';
  if (lower.includes('brave')) return 'Brave';
  if (lower.includes('chrome')) return 'Google Chrome';
  return 'Chromium';
}

export function detectBrowserInfo(options: DiscoverBrowserOptions = {}): BrowserDetectionInfo {
  const executablePath = discoverBrowserExecutable(options);
  return {
    available: Boolean(executablePath),
    executablePath,
    name: executablePath ? classifyBrowserName(executablePath) : null,
  };
}

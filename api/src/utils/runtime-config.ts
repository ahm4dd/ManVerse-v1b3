import { resolveAppPaths } from '@manverse/core/paths';
import fs from 'node:fs';
import path from 'node:path';

export type RuntimeConfig = {
  anilistClientId?: string;
  anilistClientSecret?: string;
  anilistRedirectUri?: string;
};

const DEFAULT_CONFIG: RuntimeConfig = {
  anilistClientId: '',
  anilistClientSecret: '',
  anilistRedirectUri: '',
};

let cachedConfig: RuntimeConfig | null = null;
let cachedPath: string | null = null;

function getConfigPath(): string {
  return path.join(resolveAppPaths().configDir, 'config.json');
}

function readConfigFile(targetPath: string): RuntimeConfig {
  try {
    if (!fs.existsSync(targetPath)) return { ...DEFAULT_CONFIG };
    const raw = fs.readFileSync(targetPath, 'utf8');
    const parsed = JSON.parse(raw) as RuntimeConfig;
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch {
    // Corrupt/unreadable config falls back to defaults safely.
    return { ...DEFAULT_CONFIG };
  }
}

export function resetRuntimeConfigCache(): void {
  cachedConfig = null;
  cachedPath = null;
}

export function getRuntimeConfig(): RuntimeConfig {
  const configPath = getConfigPath();
  if (!cachedConfig || cachedPath !== configPath) {
    cachedConfig = readConfigFile(configPath);
    cachedPath = configPath;
  }
  return cachedConfig;
}

export function updateRuntimeConfig(partial: RuntimeConfig): RuntimeConfig {
  const configPath = getConfigPath();
  const next = { ...getRuntimeConfig(), ...partial };
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, configPath);

  cachedConfig = next;
  cachedPath = configPath;
  return next;
}

export function getRuntimeConfigValue(name: string): string | undefined {
  const config = getRuntimeConfig();
  if (name === 'ANILIST_CLIENT_ID') return config.anilistClientId;
  if (name === 'ANILIST_CLIENT_SECRET') return config.anilistClientSecret;
  if (name === 'ANILIST_REDIRECT_URI') return config.anilistRedirectUri;
  return undefined;
}

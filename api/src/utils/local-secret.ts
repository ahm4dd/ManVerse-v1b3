import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SECRET_FILE = 'jwt-secret';

function readIfPresent(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The secret the desktop app keeps in settings.json. Read only: the Rust shell owns that file. */
function readDesktopSecret(configDir: string): string | null {
  const raw = readIfPresent(path.join(configDir, 'settings.json'));
  if (!raw) return null;
  try {
    const value = (JSON.parse(raw) as { jwtSecret?: unknown }).jwtSecret;
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  } catch {
    // A damaged settings file is the desktop app's to repair; fall back to our own secret file.
    return null;
  }
}

function readOrCreateSecretFile(configDir: string): string {
  const file = path.join(configDir, SECRET_FILE);
  const existing = readIfPresent(file)?.trim();
  if (existing) return existing;

  mkdirSync(configDir, { recursive: true });
  const secret = randomBytes(32).toString('hex');
  writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  return secret;
}

/**
 * Gives a locally run API a persistent random `JWT_SECRET` when none is configured.
 * Only for the compiled desktop binary: servers and containers must still set their own.
 */
export function provisionJwtSecret(configDir: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env.JWT_SECRET?.trim()) return;
  env.JWT_SECRET = readDesktopSecret(configDir) ?? readOrCreateSecretFile(configDir);
}

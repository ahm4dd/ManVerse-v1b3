import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { provisionJwtSecret } from './utils/local-secret.ts';

describe('provisionJwtSecret', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'manverse-secret-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps a configured secret and writes nothing', () => {
    const env: NodeJS.ProcessEnv = { JWT_SECRET: 'configured' };
    provisionJwtSecret(dir, env);
    assert.equal(env.JWT_SECRET, 'configured');
    assert.throws(() => statSync(path.join(dir, 'jwt-secret')));
  });

  it('generates a 256-bit owner-only secret once and reuses it', () => {
    const first: NodeJS.ProcessEnv = {};
    provisionJwtSecret(dir, first);
    assert.match(first.JWT_SECRET ?? '', /^[0-9a-f]{64}$/);

    const file = path.join(dir, 'jwt-secret');
    assert.equal(readFileSync(file, 'utf8').trim(), first.JWT_SECRET);
    if (process.platform !== 'win32') {
      assert.equal(statSync(file).mode & 0o777, 0o600);
    }

    const second: NodeJS.ProcessEnv = {};
    provisionJwtSecret(dir, second);
    assert.equal(second.JWT_SECRET, first.JWT_SECRET);
  });

  it('shares the desktop app secret from settings.json', () => {
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ jwtSecret: 'from-desktop' }));
    const env: NodeJS.ProcessEnv = {};
    provisionJwtSecret(dir, env);
    assert.equal(env.JWT_SECRET, 'from-desktop');
  });
});

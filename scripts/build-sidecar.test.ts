import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TARGET_MAP, detectHostTriple, resolveSidecarPlan } from './build-sidecar.ts';

const __filename = fileURLToPath(import.meta.url);
const rootDir = path.resolve(path.dirname(__filename), '..');

describe('build-sidecar.ts', () => {
  it('maps all 5 supported triples and enforces -baseline on every x64 target', () => {
    const triples = Object.keys(TARGET_MAP);
    assert.deepEqual(triples.sort(), [
      'aarch64-apple-darwin',
      'aarch64-unknown-linux-gnu',
      'x86_64-apple-darwin',
      'x86_64-pc-windows-msvc',
      'x86_64-unknown-linux-gnu',
    ]);

    for (const [triple, target] of Object.entries(TARGET_MAP)) {
      if (triple.startsWith('x86_64-')) {
        assert.ok(
          target.bunTarget.endsWith('-baseline'),
          `Expected -baseline Bun target for x64 triple ${triple}, got ${target.bunTarget}`,
        );
      }
      if (triple.includes('windows')) {
        assert.equal(target.ext, '.exe');
      } else {
        assert.equal(target.ext, '');
      }
    }
  });

  it('detects host triples across supported platforms', () => {
    assert.equal(detectHostTriple('win32', 'x64'), 'x86_64-pc-windows-msvc');
    assert.equal(detectHostTriple('linux', 'x64'), 'x86_64-unknown-linux-gnu');
    assert.equal(detectHostTriple('linux', 'arm64'), 'aarch64-unknown-linux-gnu');
    assert.equal(detectHostTriple('darwin', 'arm64'), 'aarch64-apple-darwin');
    assert.equal(detectHostTriple('darwin', 'x64'), 'x86_64-apple-darwin');
    assert.throws(() => detectHostTriple('freebsd' as NodeJS.Platform, 'x64'));
  });

  it('resolves exact baseline build plan and rejects unknown triples', () => {
    const winPlan = resolveSidecarPlan(rootDir, 'x86_64-pc-windows-msvc');
    assert.equal(winPlan.bunTarget, 'bun-windows-x64-baseline');
    assert.ok(
      winPlan.outPath.endsWith(
        path.join('src-tauri', 'binaries', 'manverse-api-x86_64-pc-windows-msvc.exe'),
      ),
    );
    assert.ok(winPlan.args.includes('--compile'));
    assert.ok(winPlan.args.includes('--target=bun-windows-x64-baseline'));

    assert.throws(() => resolveSidecarPlan(rootDir, 'riscv64-unknown-linux-gnu'));
  });

  it('supports --dry-run via Node CLI without requiring bun', () => {
    const res = spawnSync(
      process.execPath,
      [path.join(rootDir, 'scripts', 'build-sidecar.ts'), '--dry-run', '--target=x86_64-unknown-linux-gnu'],
      { encoding: 'utf8' },
    );
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /bun-linux-x64-baseline/);
    assert.match(res.stdout, /manverse-api-x86_64-unknown-linux-gnu/);
    assert.match(res.stdout, /dry-run complete/);
  });
});

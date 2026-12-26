import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { assertSha256, bumpPackaging, sha256File } from './bump-packaging.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SAMPLE_DEB_SHA = 'a'.repeat(64);
const SAMPLE_SETUP_SHA = 'b'.repeat(64);

function createFixtureRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mv-packaging-test-'));
  cpSync(join(REPO_ROOT, 'packaging'), join(dir, 'packaging'), { recursive: true });
  return dir;
}

describe('bump-packaging.ts', () => {
  it('supports --help via Node CLI without requiring --version', () => {
    const out = execFileSync(process.execPath, [resolve(REPO_ROOT, 'scripts/bump-packaging.ts'), '--help'], {
      encoding: 'utf8',
    });
    assert.match(out, /--deb-sha/);
    assert.match(out, /--setup-sha/);
    assert.match(out, /--dry-run/);
  });

  it('rejects invalid SHA256 values', () => {
    assert.throws(() => assertSha256('deb', 'not-a-sha'), /Invalid SHA256/);
    assert.throws(() => assertSha256('setup', 'abcd'), /Invalid SHA256/);
    assert.equal(assertSha256('deb', SAMPLE_DEB_SHA.toUpperCase()), SAMPLE_DEB_SHA);
  });

  it('updates AUR PKGBUILD/.SRCINFO, Winget, and Scoop manifests cleanly in a temp fixture', () => {
    const root = createFixtureRoot();
    try {
      const updated = bumpPackaging({
        version: '3.1.4',
        pkgrel: '2',
        rootDir: root,
        debSha: SAMPLE_DEB_SHA,
        setupSha: SAMPLE_SETUP_SHA,
        skipAur: false,
        skipWinget: false,
        skipScoop: false,
        dryRun: false,
      });
      assert.equal(updated.length, 6);

      const desktopSha = sha256File(join(root, 'packaging/aur/manverse.desktop'));
      const iconSha = sha256File(join(root, 'packaging/aur/manverse.png'));
      const licenseSha = sha256File(join(root, 'packaging/aur/LICENSE'));

      const pkgbuild = readFileSync(join(root, 'packaging/aur/PKGBUILD'), 'utf8');
      assert.match(pkgbuild, /^pkgver=3\.1\.4$/m);
      assert.match(pkgbuild, /^pkgrel=2$/m);
      assert.match(pkgbuild, /license=\('Apache-2\.0'\)/);
      assert.match(pkgbuild, /webkit2gtk-4\.1/);
      assert.doesNotMatch(pkgbuild, /fuse2/);
      assert.match(pkgbuild, /ManVerse_3\.1\.4_amd64\.deb/);
      assert.match(pkgbuild, new RegExp(SAMPLE_DEB_SHA));
      assert.match(pkgbuild, new RegExp(desktopSha));
      assert.match(pkgbuild, new RegExp(iconSha));
      assert.match(pkgbuild, new RegExp(licenseSha));

      const srcinfo = readFileSync(join(root, 'packaging/aur/.SRCINFO'), 'utf8');
      assert.match(srcinfo, /^\tpkgver = 3\.1\.4$/m);
      assert.match(srcinfo, /^\tpkgrel = 2$/m);
      assert.match(srcinfo, /^\tlicense = Apache-2\.0$/m);
      assert.match(srcinfo, /^\tdepends = webkit2gtk-4\.1$/m);
      assert.match(srcinfo, /ManVerse_3\.1\.4_amd64\.deb/);
      assert.doesNotMatch(srcinfo, /AppImage/);

      const wingetInstaller = readFileSync(join(root, 'packaging/winget/ManVerse.installer.yaml'), 'utf8');
      assert.match(wingetInstaller, /^PackageVersion: 3\.1\.4$/m);
      assert.match(wingetInstaller, /ManVerse_3\.1\.4_x64-setup\.exe/);
      assert.match(wingetInstaller, new RegExp(SAMPLE_SETUP_SHA));

      const scoop = JSON.parse(readFileSync(join(root, 'packaging/scoop/manverse.json'), 'utf8'));
      assert.equal(scoop.version, '3.1.4');
      assert.equal(
        scoop.architecture['64bit'].url,
        'https://github.com/ahm4dd/ManVerse-v1b3/releases/download/v3.1.4/ManVerse_3.1.4_x64-setup.exe',
      );
      assert.equal(scoop.architecture['64bit'].hash, SAMPLE_SETUP_SHA);
      assert.deepEqual(scoop.shortcuts, [['ManVerse.exe', 'ManVerse']]);
      assert.deepEqual(scoop.uninstaller, { file: 'uninstall.exe', args: ['/S'] });
      assert.equal(scoop.installer.args.includes('/D=$dir'), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

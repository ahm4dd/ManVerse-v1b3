import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA256_RE = /^[a-fA-F0-9]{64}$/;
const REPO_URL = 'https://github.com/ahm4dd/ManVerse-v1b3';
const AUR_DEPENDS = ['webkit2gtk-4.1', 'gtk3', 'libayatana-appindicator', 'openssl'];

export interface BumpPackagingOptions {
  version: string;
  pkgrel: string;
  rootDir: string;
  debPath?: string;
  debSha?: string;
  debName?: string;
  setupPath?: string;
  setupSha?: string;
  setupName?: string;
  skipAur: boolean;
  skipWinget: boolean;
  skipScoop: boolean;
  dryRun: boolean;
}

export interface AurManifestInput {
  version: string;
  pkgrel: string;
  debFileName: string;
  debSha: string;
  desktopSha: string;
  iconSha: string;
  licenseSha: string;
}

export function sha256File(filePath: string): string {
  const data = readFileSync(filePath);
  return createHash('sha256').update(data).digest('hex');
}

export function assertSha256(label: string, value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!SHA256_RE.test(normalized)) {
    throw new Error(`Invalid SHA256 for ${label}: expected 64 hex characters, got "${value}".`);
  }
  return normalized;
}

export function renderPkgbuild(input: AurManifestInput): string {
  const dependsLine = AUR_DEPENDS.map((dep) => `'${dep}'`).join(' ');
  const debUrl = `${REPO_URL}/releases/download/v${input.version}/${input.debFileName}`;
  const sums = [input.debSha, input.desktopSha, input.iconSha, input.licenseSha]
    .map((sha) => `'${sha}'`)
    .join(' ');

  return `# Maintainer: ahm4dd <ahmed.emad.edu@gmail.com>
pkgname=manverse-bin
pkgver=${input.version}
pkgrel=${input.pkgrel}
pkgdesc="Local-first manga/manhwa reader with AniList sync"
arch=('x86_64')
url="${REPO_URL}"
license=('Apache-2.0')
depends=(${dependsLine})
provides=('manverse')
conflicts=('manverse')
options=('!strip')
source=(
  "${input.debFileName}::${debUrl}"
  "manverse.desktop"
  "manverse.png"
  "LICENSE"
)
sha256sums=(${sums})

package() {
  bsdtar -xf "\${srcdir}"/data.tar.* -C "\${pkgdir}"
  install -Dm644 "\${srcdir}/manverse.desktop" "\${pkgdir}/usr/share/applications/manverse.desktop"
  install -Dm644 "\${srcdir}/manverse.png" "\${pkgdir}/usr/share/pixmaps/manverse.png"
  install -Dm644 "\${srcdir}/LICENSE" "\${pkgdir}/usr/share/licenses/\${pkgname}/LICENSE"
}
`;
}

export function renderSrcinfo(input: AurManifestInput): string {
  const debUrl = `${REPO_URL}/releases/download/v${input.version}/${input.debFileName}`;
  const dependsLines = AUR_DEPENDS.map((dep) => `\tdepends = ${dep}`).join('\n');

  return `pkgbase = manverse-bin
\tpkgdesc = Local-first manga/manhwa reader with AniList sync
\tpkgver = ${input.version}
\tpkgrel = ${input.pkgrel}
\turl = ${REPO_URL}
\tarch = x86_64
\tlicense = Apache-2.0
${dependsLines}
\tprovides = manverse
\tconflicts = manverse
\toptions = !strip
\tsource = ${input.debFileName}::${debUrl}
\tsource = manverse.desktop
\tsource = manverse.png
\tsource = LICENSE
\tsha256sums = ${input.debSha}
\tsha256sums = ${input.desktopSha}
\tsha256sums = ${input.iconSha}
\tsha256sums = ${input.licenseSha}

pkgname = manverse-bin
`;
}

function replaceOrThrow(label: string, text: string, pattern: RegExp, replacement: string): string {
  if (!pattern.test(text)) {
    throw new Error(`Failed to update ${label}. Pattern not found.`);
  }
  return text.replace(pattern, replacement);
}

function resolveSha(label: string, filePath?: string, providedSha?: string): string | undefined {
  if (providedSha) {
    return assertSha256(label, providedSha);
  }
  if (filePath) {
    return assertSha256(label, sha256File(filePath));
  }
  return undefined;
}

export function bumpPackaging(options: BumpPackagingOptions): string[] {
  const updated: string[] = [];
  const root = resolve(options.rootDir);

  if (!options.skipAur) {
    const debSha = resolveSha('deb', options.debPath, options.debSha);
    if (!debSha) {
      throw new Error('Missing .deb SHA256. Provide --deb or --deb-sha, or use --skip-aur.');
    }
    const debFileName =
      options.debName ??
      (options.debPath ? basename(options.debPath) : `ManVerse_${options.version}_amd64.deb`);

    const aurDir = resolve(root, 'packaging/aur');
    const desktopSha = sha256File(resolve(aurDir, 'manverse.desktop'));
    const iconSha = sha256File(resolve(aurDir, 'manverse.png'));
    const licenseSha = sha256File(resolve(aurDir, 'LICENSE'));

    const aurInput: AurManifestInput = {
      version: options.version,
      pkgrel: options.pkgrel,
      debFileName,
      debSha,
      desktopSha,
      iconSha,
      licenseSha,
    };

    const pkgbuildPath = resolve(aurDir, 'PKGBUILD');
    const srcinfoPath = resolve(aurDir, '.SRCINFO');
    if (!options.dryRun) {
      writeFileSync(pkgbuildPath, renderPkgbuild(aurInput));
      writeFileSync(srcinfoPath, renderSrcinfo(aurInput));
    }
    updated.push(pkgbuildPath, srcinfoPath);
  }

  const needsSetup = !options.skipWinget || !options.skipScoop;
  const setupSha = needsSetup ? resolveSha('setup', options.setupPath, options.setupSha) : undefined;
  const setupFileName =
    options.setupName ??
    (options.setupPath ? basename(options.setupPath) : `ManVerse_${options.version}_x64-setup.exe`);
  const setupUrl = `${REPO_URL}/releases/download/v${options.version}/${setupFileName}`;

  if (!options.skipWinget) {
    if (!setupSha) {
      throw new Error('Missing setup SHA256. Provide --setup or --setup-sha, or use --skip-winget.');
    }
    const wingetDir = resolve(root, 'packaging/winget');
    const versionPath = resolve(wingetDir, 'ManVerse.yaml');
    const localePath = resolve(wingetDir, 'ManVerse.locale.en-US.yaml');
    const installerPath = resolve(wingetDir, 'ManVerse.installer.yaml');

    const versionYaml = replaceOrThrow(
      'ManVerse.yaml PackageVersion',
      readFileSync(versionPath, 'utf-8'),
      /^PackageVersion: .*$/m,
      `PackageVersion: ${options.version}`,
    );
    const localeYaml = replaceOrThrow(
      'ManVerse.locale.en-US.yaml PackageVersion',
      readFileSync(localePath, 'utf-8'),
      /^PackageVersion: .*$/m,
      `PackageVersion: ${options.version}`,
    );
    let installerYaml = readFileSync(installerPath, 'utf-8');
    installerYaml = replaceOrThrow(
      'ManVerse.installer.yaml PackageVersion',
      installerYaml,
      /^PackageVersion: .*$/m,
      `PackageVersion: ${options.version}`,
    );
    installerYaml = replaceOrThrow(
      'ManVerse.installer.yaml InstallerUrl',
      installerYaml,
      /^\s*InstallerUrl: .*$/m,
      `    InstallerUrl: ${setupUrl}`,
    );
    installerYaml = replaceOrThrow(
      'ManVerse.installer.yaml InstallerSha256',
      installerYaml,
      /^\s*InstallerSha256: .*$/m,
      `    InstallerSha256: ${setupSha}`,
    );

    if (!options.dryRun) {
      writeFileSync(versionPath, versionYaml);
      writeFileSync(localePath, localeYaml);
      writeFileSync(installerPath, installerYaml);
    }
    updated.push(versionPath, localePath, installerPath);
  }

  if (!options.skipScoop) {
    if (!setupSha) {
      throw new Error('Missing setup SHA256. Provide --setup or --setup-sha, or use --skip-scoop.');
    }
    const scoopPath = resolve(root, 'packaging/scoop/manverse.json');
    const scoop = JSON.parse(readFileSync(scoopPath, 'utf-8')) as {
      version: string;
      architecture: { '64bit': { url: string; hash: string } };
      installer: { args: string[] };
      uninstaller: { file: string; args: string[] };
      shortcuts: string[][];
      checkver?: string;
      autoupdate?: { architecture: { '64bit': { url: string } } };
    };
    scoop.version = options.version;
    scoop.architecture['64bit'].url = setupUrl;
    scoop.architecture['64bit'].hash = setupSha;
    scoop.installer = { args: ['/S', '/D=$dir'] };
    scoop.uninstaller = { file: 'uninstall.exe', args: ['/S'] };
    scoop.shortcuts = [['ManVerse.exe', 'ManVerse']];
    scoop.checkver = 'github';
    scoop.autoupdate = {
      architecture: {
        '64bit': {
          url: `${REPO_URL}/releases/download/v$version/ManVerse_$version_x64-setup.exe`,
        },
      },
    };
    if (!options.dryRun) {
      writeFileSync(scoopPath, JSON.stringify(scoop, null, 2) + '\n');
    }
    updated.push(scoopPath);
  }

  return updated;
}

function printHelp(): void {
  console.log(`Usage: node ./scripts/bump-packaging.ts --version <x.y.z> [options]

Options:
  --version <x.y.z>   Release version (required)
  --pkgrel <n>        AUR pkgrel (default: 1)
  --deb <path>        Path to ManVerse_<version>_amd64.deb
  --deb-sha <hex>     64-char hex SHA256 for the .deb artifact
  --deb-name <name>   Override .deb filename (default: ManVerse_<version>_amd64.deb)
  --setup <path>      Path to ManVerse_<version>_x64-setup.exe
  --setup-sha <hex>   64-char hex SHA256 for the Windows setup exe
  --setup-name <name> Override setup exe filename (default: ManVerse_<version>_x64-setup.exe)
  --root <dir>        Repository root directory (default: cwd)
  --skip-aur          Skip packaging/aur/{PKGBUILD,.SRCINFO}
  --skip-winget       Skip packaging/winget/*.yaml
  --skip-scoop        Skip packaging/scoop/manverse.json
  --dry-run           Validate and compute outputs without writing files
  --help              Show this help message`);
}

function runCli(): void {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const getArg = (name: string): string | undefined => {
    const idx = args.indexOf(name);
    if (idx === -1) return undefined;
    return args[idx + 1];
  };

  const version = getArg('--version');
  if (!version) {
    console.error('Missing --version <x.y.z>. Run with --help for usage.');
    process.exit(1);
  }

  const updated = bumpPackaging({
    version,
    pkgrel: getArg('--pkgrel') ?? '1',
    rootDir: getArg('--root') ?? process.cwd(),
    debPath: getArg('--deb'),
    debSha: getArg('--deb-sha'),
    debName: getArg('--deb-name'),
    setupPath: getArg('--setup'),
    setupSha: getArg('--setup-sha'),
    setupName: getArg('--setup-name'),
    skipAur: args.includes('--skip-aur'),
    skipWinget: args.includes('--skip-winget'),
    skipScoop: args.includes('--skip-scoop'),
    dryRun: args.includes('--dry-run'),
  });

  const action = args.includes('--dry-run') ? 'Would update' : 'Updated';
  console.log(`[packaging] ${action} ${updated.length} manifest file(s).`);
}

const isMain = resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    runCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

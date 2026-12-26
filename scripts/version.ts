import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

type BumpKind = 'major' | 'minor' | 'patch';

const args = process.argv.slice(2);
const getArgValue = (flag: string) => {
  const index = args.indexOf(flag);
  if (index === -1) return null;
  return args[index + 1] ?? null;
};

const bumpKind = getArgValue('--bump') as BumpKind | null;
const setVersion = getArgValue('--set');
const dryRun = args.includes('--dry-run');

const root = process.cwd();
const rootPackagePath = resolve(root, 'package.json');

const semverPattern = /^\d+\.\d+\.\d+$/;

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

const bumpVersion = (current: string, kind: BumpKind): string => {
  if (!semverPattern.test(current)) {
    throw new Error(`Invalid current version: ${current}`);
  }
  const [major, minor, patch] = current.split('.').map((part) => Number(part));
  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
};

const getPackageJsonPaths = () => {
  const paths = [
    rootPackagePath,
    resolve(root, 'app', 'package.json'),
    resolve(root, 'api', 'package.json'),
  ];
  const packagesDir = resolve(root, 'packages');
  if (existsSync(packagesDir)) {
    const entries = readdirSync(packagesDir, { withFileTypes: true });
    entries.forEach((entry) => {
      if (!entry.isDirectory()) return;
      const pkgPath = resolve(packagesDir, entry.name, 'package.json');
      if (existsSync(pkgPath)) {
        paths.push(pkgPath);
      }
    });
  }
  return paths;
};

const updatePackageVersion = (path: string, version: string) => {
  if (!existsSync(path)) return false;
  const pkg = readJson<{ version?: string }>(path);
  if (!pkg.version || pkg.version === version) return false;
  pkg.version = version;
  if (!dryRun) {
    writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  }
  return true;
};

const updateApiOpenApiVersion = (version: string) => {
  const indexPath = resolve(root, 'api', 'src', 'index.ts');
  if (!existsSync(indexPath)) return false;
  const file = readFileSync(indexPath, 'utf8');
  const updated = file.replace(
    /version:\s*['"]\d+\.\d+\.\d+['"]/,
    `version: '${version}'`,
  );
  if (updated === file) return false;
  if (!dryRun) {
    writeFileSync(indexPath, updated, 'utf8');
  }
  return true;
};

const updateTauriConfigVersion = (version: string) => {
  const tauriConfPath = resolve(root, 'src-tauri', 'tauri.conf.json');
  if (!existsSync(tauriConfPath)) return false;
  const conf = readJson<{ version?: string }>(tauriConfPath);
  if (conf.version === version) return false;
  conf.version = version;
  if (!dryRun) {
    writeFileSync(tauriConfPath, `${JSON.stringify(conf, null, 2)}\n`, 'utf8');
  }
  return true;
};

const updateCargoTomlVersion = (version: string) => {
  const cargoPath = resolve(root, 'src-tauri', 'Cargo.toml');
  if (!existsSync(cargoPath)) return false;
  const file = readFileSync(cargoPath, 'utf8');
  const updated = file.replace(
    /^(\[package\][\s\S]*?^version\s*=\s*")\d+\.\d+\.\d+(")/m,
    `$1${version}$2`,
  );
  if (updated === file) return false;
  if (!dryRun) {
    writeFileSync(cargoPath, updated, 'utf8');
  }
  return true;
};

const currentRoot = readJson<{ version?: string }>(rootPackagePath).version;
if (!currentRoot) {
  throw new Error('package.json is missing a version.');
}

const nextVersion = setVersion
  ? setVersion
  : bumpKind
    ? bumpVersion(currentRoot, bumpKind)
    : currentRoot;

if (!semverPattern.test(nextVersion)) {
  throw new Error(`Invalid version "${nextVersion}". Use x.y.z`);
}

const packagePaths = getPackageJsonPaths();
const changed = packagePaths.filter((path) => updatePackageVersion(path, nextVersion));
const openApiChanged = updateApiOpenApiVersion(nextVersion);
const tauriConfChanged = updateTauriConfigVersion(nextVersion);
const cargoChanged = updateCargoTomlVersion(nextVersion);

if (dryRun) {
  console.log(
    `[manverse] dry-run version -> ${nextVersion} (packages: ${changed.length}, openapi: ${openApiChanged}, tauri.conf: ${tauriConfChanged}, Cargo.toml: ${cargoChanged})`,
  );
} else {
  console.log(`[manverse] version -> ${nextVersion}`);
  if (changed.length) {
    console.log(`[manverse] updated ${changed.length} package.json files`);
  }
  if (openApiChanged) {
    console.log('[manverse] updated api/src/index.ts OpenAPI version');
  }
  if (tauriConfChanged) {
    console.log('[manverse] updated src-tauri/tauri.conf.json version');
  }
  if (cargoChanged) {
    console.log('[manverse] updated src-tauri/Cargo.toml version');
  }
}

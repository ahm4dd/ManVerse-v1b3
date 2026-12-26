import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface SidecarTarget {
  triple: string;
  bunTarget: string;
  ext: string;
}

/**
 * Canonical Rust target triple -> Bun compile target map.
 * INVARIANT: Every x64 target MUST use `-baseline` to avoid AVX2 SIGILL / 0xC000001D crashes.
 */
export const TARGET_MAP: Record<string, SidecarTarget> = {
  'x86_64-pc-windows-msvc': {
    triple: 'x86_64-pc-windows-msvc',
    bunTarget: 'bun-windows-x64-baseline',
    ext: '.exe',
  },
  'x86_64-unknown-linux-gnu': {
    triple: 'x86_64-unknown-linux-gnu',
    bunTarget: 'bun-linux-x64-baseline',
    ext: '',
  },
  'aarch64-unknown-linux-gnu': {
    triple: 'aarch64-unknown-linux-gnu',
    bunTarget: 'bun-linux-arm64',
    ext: '',
  },
  'aarch64-apple-darwin': {
    triple: 'aarch64-apple-darwin',
    bunTarget: 'bun-darwin-arm64',
    ext: '',
  },
  'x86_64-apple-darwin': {
    triple: 'x86_64-apple-darwin',
    bunTarget: 'bun-darwin-x64-baseline',
    ext: '',
  },
};

export function detectHostTriple(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc';
  if (platform === 'linux' && arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (platform === 'linux' && arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin';
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin';
  throw new Error(`Unsupported host platform/arch for sidecar build: ${platform}/${arch}`);
}

export function resolveSidecarPlan(rootDir: string, tripleInput?: string) {
  const triple = tripleInput?.trim() || detectHostTriple();
  const target = TARGET_MAP[triple];
  if (!target) {
    const supported = Object.keys(TARGET_MAP).join(', ');
    throw new Error(`Unsupported target triple "${triple}". Supported: ${supported}`);
  }
  const entry = path.join(rootDir, 'api', 'src', 'sidecar.ts');
  const outDir = path.join(rootDir, 'src-tauri', 'binaries');
  const outPath = path.join(outDir, `manverse-api-${target.triple}${target.ext}`);
  const args = [
    'build',
    '--compile',
    '--minify',
    `--target=${target.bunTarget}`,
    entry,
    '--outfile',
    outPath,
  ];
  return {
    ...target,
    entry,
    outDir,
    outPath,
    command: 'bun',
    args,
  };
}

async function smokeCheckBinary(binPath: string): Promise<void> {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'manverse-sidecar-smoke-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // Left empty on purpose: the binary must start on its own, with no configured secret.
    NODE_ENV: '',
    JWT_SECRET: '',
    PORT: '0',
    MANVERSE_API_HOST: '127.0.0.1',
    MANVERSE_DATA_DIR: tempDir,
    MANVERSE_CONFIG_DIR: path.join(tempDir, 'config'),
    MANVERSE_CACHE_DIR: path.join(tempDir, 'cache'),
    MANVERSE_LOG_DIR: path.join(tempDir, 'logs'),
    MANVERSE_DOWNLOAD_PATH: path.join(tempDir, 'downloads'),
    MANVERSE_DB_PATH: path.join(tempDir, 'data.db'),
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(binPath, [], {
        cwd: tempDir, // away from the repository, so no `.env` can supply settings
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';
      let checked = false;
      let smokePassed = false;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Sidecar smoke check timed out. stdout=${stdout} stderr=${stderr}`));
      }, 15_000);

      child.stdout.on('data', async (chunk) => {
        stdout += chunk.toString();
        const match = stdout.match(/listening on (http:\/\/[^\s]+)/);
        if (!match || checked) return;
        checked = true;
        try {
          const res = await fetch(`${match[1]}/health`);
          const body = (await res.json()) as { success?: boolean; data?: { status?: string } };
          if (res.status !== 200 || body.success !== true || body.data?.status !== 'ok') {
            throw new Error(
              `Unexpected /health response: ${res.status} ${JSON.stringify(body)} stderr=${stderr.trim()}`,
            );
          }
          smokePassed = true;
          child.kill('SIGTERM');
        } catch (err) {
          clearTimeout(timer);
          child.kill('SIGKILL');
          reject(err);
        }
      });

      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        if (!checked) {
          reject(new Error(`Sidecar exited before ready (code=${code}, signal=${signal}): ${stderr}`));
          return;
        }
        // On Windows, `child.kill('SIGTERM')` terminates with code=1 and signal=null after `/health` passes.
        if (!smokePassed && code !== 0 && signal !== 'SIGTERM') {
          reject(new Error(`Sidecar exited abnormally (code=${code}, signal=${signal}): ${stderr}`));
          return;
        }
        resolve();
      });
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function printHelp(): void {
  console.log(`Usage: node ./scripts/build-sidecar.ts [options]

Options:
  --target=<triple>   Rust target triple (defaults to host platform/arch)
  --dry-run           Print resolved build command without invoking bun
  --skip-smoke        Skip executing the compiled binary /health smoke test
  --help              Show this help message

Supported targets:
  ${Object.keys(TARGET_MAP).join('\n  ')}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  const dryRun = args.includes('--dry-run');
  const skipSmoke = args.includes('--skip-smoke');
  const targetArg = args.find((arg) => arg.startsWith('--target='));
  const targetValue = targetArg ? targetArg.slice('--target='.length) : undefined;

  const __filename = fileURLToPath(import.meta.url);
  const rootDir = path.resolve(path.dirname(__filename), '..');
  const plan = resolveSidecarPlan(rootDir, targetValue);

  console.log(`[sidecar] target triple : ${plan.triple}`);
  console.log(`[sidecar] bun target    : ${plan.bunTarget}`);
  console.log(`[sidecar] entry         : ${plan.entry}`);
  console.log(`[sidecar] output        : ${plan.outPath}`);
  console.log(`[sidecar] command       : ${plan.command} ${plan.args.join(' ')}`);

  if (dryRun) {
    console.log('[sidecar] dry-run complete (no binary compiled).');
    return;
  }

  if (!existsSync(plan.entry)) {
    throw new Error(`API entrypoint not found: ${plan.entry}`);
  }
  mkdirSync(plan.outDir, { recursive: true });

  let result = spawnSync(plan.command, plan.args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (result.error) {
    throw new Error(`Failed to execute "${plan.command}": ${result.error.message}`);
  }
  if (result.status !== 0 && process.platform === 'win32') {
    console.warn('[sidecar] compile failed on Windows (retrying once after 1.5s)...');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    result = spawnSync(plan.command, plan.args, {
      cwd: rootDir,
      stdio: 'inherit',
      shell: true,
    });
    if (result.error) {
      throw new Error(`Failed to execute "${plan.command}": ${result.error.message}`);
    }
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }

  const isNative = plan.triple === detectHostTriple();
  if (!skipSmoke && isNative) {
    console.log('[sidecar] running /health smoke check...');
    await smokeCheckBinary(plan.outPath);
    console.log('[sidecar] smoke check passed.');
  } else if (!skipSmoke && !isNative) {
    console.log('[sidecar] skipping smoke check for cross-compiled target.');
  }
}

const isMainModule =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main().catch((err) => {
    console.error(`[sidecar] error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

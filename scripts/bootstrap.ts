import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = new Set(process.argv.slice(2));

if (args.has('--help') || args.has('-h')) {
  console.log(
    [
      'Usage: node ./scripts/bootstrap.ts [options]',
      '',
      'Creates local development environment files (skipped automatically in CI).',
      '',
      'Options:',
      '  --with-app-env  Also create app/.env.local with VITE_API_URL=http://localhost:3001',
      '  -h, --help      Show this help message',
    ].join('\n'),
  );
  process.exit(0);
}

if (process.env.CI === 'true' || process.env.CI === '1') {
  console.log('[manverse] skipping bootstrap in CI');
  process.exit(0);
}

function ensureFile(targetPath: string, content: string, mode?: number): void {
  if (existsSync(targetPath)) {
    return;
  }

  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, content, { encoding: 'utf8', mode });
  console.log(`[manverse] created ${targetPath}`);
}

const root = process.cwd();
const jwtSecret = randomBytes(32).toString('hex');

const apiEnvPath = resolve(root, 'api', '.env');
const apiEnvContent = [
  'PORT=3001',
  'FRONTEND_URL=http://localhost:3000',
  'FRONTEND_AUTH_PATH=/',
  'CORS_ORIGIN=http://localhost:3000',
  `JWT_SECRET=${jwtSecret}`,
  'ANILIST_CLIENT_ID=',
  'ANILIST_CLIENT_SECRET=',
  'ANILIST_REDIRECT_URI=http://localhost:3001/api/auth/anilist/callback',
  'ANILIST_RPM=30',
  '',
].join('\n');

ensureFile(apiEnvPath, apiEnvContent, 0o600);

if (args.has('--with-app-env')) {
  const appEnvPath = resolve(root, 'app', '.env.local');
  const appEnvContent = ['VITE_API_URL=http://localhost:3001', ''].join('\n');
  ensureFile(appEnvPath, appEnvContent);
}

import { serve } from '@hono/node-server';
import { closeDatabase } from '@manverse/database';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createApp } from './index.ts';
import { DownloadService } from './services/download-service.ts';
import { scraperLogger } from './services/scraper-logger.ts';
import { ScraperService } from './services/scraper-service.ts';
import { assertJwtSecretConfigured } from './utils/jwt.ts';

const MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024;
const REQUEST_IDLE_TIMEOUT_SECONDS = 120;
const DRAIN_TIMEOUT_MS = 1_500;
const SHUTDOWN_DEADLINE_MS = 5_000;

interface BunServerLike {
  stop: (closeActiveConnections?: boolean) => Promise<void>;
  port: number;
  requestIP?: (request: Request) => { address: string } | null;
}

interface BunGlobalLike {
  serve: (options: {
    port: number;
    hostname?: string;
    fetch: (request: Request, server: BunServerLike) => Response | Promise<Response>;
    idleTimeout: number;
    maxRequestBodySize: number;
  }) => BunServerLike;
}

function getBunRuntime(): BunGlobalLike | null {
  const candidate = (globalThis as { Bun?: BunGlobalLike }).Bun;
  return candidate && typeof candidate.serve === 'function' ? candidate : null;
}

function parsePort(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '3001', 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid PORT value: ${raw}`);
  }
  return parsed;
}

function loadDotEnvIfPresent(): void {
  const serverDir = import.meta.dirname ?? process.cwd();
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(serverDir, '../.env'),
  ];
  const seen = new Set<string>();

  for (const filePath of candidates) {
    if (seen.has(filePath) || !existsSync(filePath)) continue;
    seen.add(filePath);

    let content: string;
    try {
      content = readFileSync(filePath, 'utf8');
    } catch {
      // Unreadable .env files are skipped; required variables are validated below.
      continue;
    }

    for (const rawLine of content.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const withoutExport = trimmed.replace(/^export\s+/, '');
      const eqIndex = withoutExport.indexOf('=');
      if (eqIndex <= 0) continue;

      const key = withoutExport.slice(0, eqIndex).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined) continue;

      let value = withoutExport.slice(eqIndex + 1).trim();
      if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      }

      process.env[key] = value;
    }
  }
}

loadDotEnvIfPresent();

try {
  assertJwtSecretConfigured();
} catch (error) {
  console.error(
    error instanceof Error && error.message === 'JWT_SECRET is not configured'
      ? '[ManVerse API] JWT_SECRET is not configured. Launch the desktop app ("manverse") or set JWT_SECRET (e.g. JWT_SECRET="$(openssl rand -hex 32)").'
      : `[ManVerse API] Startup failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

const port = parsePort(process.env.PORT);
const rawHost = process.env.MANVERSE_API_HOST?.trim();
const hostname = rawHost && rawHost.length > 0 ? rawHost : undefined;
const app = createApp();

let closeServer: () => Promise<void> = async () => {};
let boundPort = port;

const displayHost =
  hostname && hostname !== '0.0.0.0' && hostname !== '::' ? hostname : 'localhost';

const bun = getBunRuntime();
if (bun) {
  const bunServer = bun.serve({
    port,
    hostname,
    fetch: (req, server) =>
      app.fetch(req, {
        remoteAddress: server.requestIP?.(req)?.address ?? undefined,
      }),
    idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
  });
  boundPort = bunServer.port;
  console.log(`ManVerse API listening on http://${displayHost}:${boundPort}`);
  closeServer = async () => {
    // Let requests in flight finish (a progress save, say) before cutting the rest off.
    await Promise.race([
      bunServer.stop(false),
      new Promise((resolve) => setTimeout(resolve, DRAIN_TIMEOUT_MS)),
    ]);
    await bunServer.stop(true);
  };
} else {
  const nodeServer = serve(
    {
      fetch: app.fetch,
      port,
      hostname,
    },
    (info) => {
      boundPort = info.port;
      console.log(`ManVerse API listening on http://${displayHost}:${boundPort}`);
    },
  );
  if ('requestTimeout' in nodeServer) {
    nodeServer.requestTimeout = REQUEST_IDLE_TIMEOUT_SECONDS * 1000;
  }
  if ('headersTimeout' in nodeServer) {
    nodeServer.headersTimeout = (REQUEST_IDLE_TIMEOUT_SECONDS + 5) * 1000;
  }
  closeServer = () =>
    new Promise<void>((resolve) => {
      const force = setTimeout(() => {
        if ('closeAllConnections' in nodeServer) nodeServer.closeAllConnections();
      }, DRAIN_TIMEOUT_MS);
      nodeServer.close(() => {
        clearTimeout(force);
        resolve();
      });
    });
}

console.log(`ManVerse page solver: ${ScraperService.getPageSolverId() ?? 'none'}`);

let shutdownPromise: Promise<void> | null = null;

function shutdown(reason: string): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    try {
      await closeServer();
    } catch (error) {
      console.warn(`Failed to close HTTP server during ${reason}`, error);
    }

    try {
      DownloadService.getInstance().shutdown();
    } catch (error) {
      console.warn(`Failed to shutdown download service during ${reason}`, error);
    }

    try {
      await ScraperService.shutdown();
    } catch (error) {
      console.warn(`Failed to shutdown scraper service during ${reason}`, error);
    }

    try {
      await scraperLogger.flush();
    } catch (error) {
      console.warn(`Failed to flush scraper logger during ${reason}`, error);
    }

    try {
      closeDatabase();
    } catch (error) {
      console.warn(`Failed to close database during ${reason}`, error);
    }
  })();

  return shutdownPromise;
}

process.on('unhandledRejection', (reason) => {
  console.error('[ManVerse API] Unhandled promise rejection:', reason);
});

/** Shuts down, and exits even if some cleanup step hangs. */
function exitAfterShutdown(reason: string, code: number): void {
  const deadline = setTimeout(() => process.exit(code), SHUTDOWN_DEADLINE_MS);
  void shutdown(reason).finally(() => {
    clearTimeout(deadline);
    process.exit(code);
  });
}

process.on('uncaughtException', (error) => {
  console.error('[ManVerse API] Uncaught exception:', error);
  exitAfterShutdown('uncaughtException', 1);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => exitAfterShutdown(signal, 0));
}

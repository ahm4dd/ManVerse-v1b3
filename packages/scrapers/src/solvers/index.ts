import type { ProviderType } from '@manverse/core';
import { ScraperError } from '../types.ts';
import { EzSolverPageSolver } from './ezsolver-page-solver.ts';
import { DEFAULT_FLARESOLVERR_URL, FlareSolverrPageSolver } from './flaresolverr.ts';
import type {
  PageRequest,
  PageSolver,
  ResourceRequest,
  SolvedPage,
  SolvedResource,
} from './types.ts';

export * from './types.ts';
export { statusError } from './status.ts';
export { EzSolverPageSolver, FlareSolverrPageSolver, DEFAULT_FLARESOLVERR_URL };

const DEFAULT_FLARESOLVERR_COOLDOWN_MS = 60_000;
const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EHOSTUNREACH']);

function isSolverUnreachableError(error: unknown): boolean {
  if (error instanceof ScraperError && error.code === 'BROWSER_UNAVAILABLE') {
    return true;
  }
  if (error instanceof TypeError) {
    return true;
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return Boolean(code && CONNECTION_ERROR_CODES.has(code));
}

export interface AutoPageSolverOptions {
  flaresolverrUrl?: string;
  flaresolverr?: PageSolver;
  createEzSolver?: () => PageSolver;
  cooldownMs?: number;
  now?: () => number;
}

/**
 * Tries FlareSolverr first; if it is unreachable (`BROWSER_UNAVAILABLE` or connection error),
 * caches that state for 60s and delegates to a lazily constructed `EzSolverPageSolver`.
 */
export class AutoPageSolver implements PageSolver {
  readonly id = 'auto';
  private readonly flaresolverr: PageSolver;
  private readonly createEzSolver: () => PageSolver;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private ezsolver: PageSolver | null = null;
  private flareSolverrDownUntil = 0;
  private flareSolverrFallbackProbe: Promise<void> | null = null;

  constructor(options: AutoPageSolverOptions = {}) {
    this.flaresolverr =
      options.flaresolverr ??
      new FlareSolverrPageSolver(options.flaresolverrUrl || DEFAULT_FLARESOLVERR_URL);
    this.createEzSolver = options.createEzSolver ?? (() => new EzSolverPageSolver());
    this.cooldownMs = options.cooldownMs ?? DEFAULT_FLARESOLVERR_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private getEzSolver(): PageSolver {
    this.ezsolver ??= this.createEzSolver();
    return this.ezsolver;
  }

  private async runWithFallback<T>(
    runFlareSolverr: () => Promise<T>,
    runEzSolver: (ezsolver: PageSolver) => Promise<T>,
  ): Promise<T> {
    if (this.flareSolverrFallbackProbe) {
      await this.flareSolverrFallbackProbe.catch(() => {});
    }
    if (this.now() < this.flareSolverrDownUntil) {
      return runEzSolver(this.getEzSolver());
    }

    let resolveProbe: (() => void) | undefined;
    const probe = new Promise<void>((resolve) => {
      resolveProbe = resolve;
    });
    this.flareSolverrFallbackProbe = probe;
    try {
      return await runFlareSolverr();
    } catch (error) {
      if (!isSolverUnreachableError(error)) {
        throw error;
      }
      this.flareSolverrDownUntil = this.now() + this.cooldownMs;
      return runEzSolver(this.getEzSolver());
    } finally {
      if (this.flareSolverrFallbackProbe === probe) {
        this.flareSolverrFallbackProbe = null;
      }
      resolveProbe?.();
    }
  }

  fetchPage(provider: ProviderType, request: PageRequest): Promise<SolvedPage> {
    return this.runWithFallback(
      () => this.flaresolverr.fetchPage(provider, request),
      (ezsolver) => ezsolver.fetchPage(provider, request),
    );
  }

  fetchResource(provider: ProviderType, request: ResourceRequest): Promise<SolvedResource> {
    return this.runWithFallback(
      () => this.flaresolverr.fetchResource(provider, request),
      (ezsolver) => ezsolver.fetchResource(provider, request),
    );
  }

  async close(): Promise<void> {
    await Promise.all([this.flaresolverr.close(), this.ezsolver?.close()]);
  }
}

/**
 * Pick the page solver from `MANVERSE_SOLVER`: `flaresolverr` (the default),
 * `ezsolver`, `auto`, or `none`. `flaresolverr` means any server speaking that API at
 * `MANVERSE_SOLVER_URL`, so a rewrite plugs in by changing the URL.
 */
export function createPageSolver(env: NodeJS.ProcessEnv = process.env): PageSolver | undefined {
  const name = env.MANVERSE_SOLVER?.trim().toLowerCase() || 'flaresolverr';
  if (name === 'none') return undefined;
  if (name === 'flaresolverr') {
    const url = env.MANVERSE_SOLVER_URL?.trim() || env.FLARESOLVERR_URL?.trim();
    return new FlareSolverrPageSolver(url || DEFAULT_FLARESOLVERR_URL);
  }
  if (name === 'ezsolver') return new EzSolverPageSolver();
  if (name === 'auto') {
    const url = env.MANVERSE_SOLVER_URL?.trim() || env.FLARESOLVERR_URL?.trim();
    return new AutoPageSolver({ flaresolverrUrl: url || DEFAULT_FLARESOLVERR_URL });
  }
  throw new Error(`Unknown MANVERSE_SOLVER "${name}". Use flaresolverr, ezsolver, auto or none.`);
}

import { EzSolverPageSolver } from './ezsolver-page-solver.ts';
import { DEFAULT_FLARESOLVERR_URL, FlareSolverrPageSolver } from './flaresolverr.ts';
import type { PageSolver } from './types.ts';

export * from './types.ts';
export { statusError } from './status.ts';
export { EzSolverPageSolver, FlareSolverrPageSolver, DEFAULT_FLARESOLVERR_URL };

/**
 * Pick the page solver from `MANVERSE_SOLVER`: `flaresolverr` (the default),
 * `ezsolver`, or `none`. `flaresolverr` means any server speaking that API at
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
  throw new Error(`Unknown MANVERSE_SOLVER "${name}". Use flaresolverr, ezsolver or none.`);
}

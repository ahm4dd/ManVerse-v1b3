import { anilistConfig } from '../config/anilist.config.ts';

export interface RateLimiterOptions {
  maxRequests?: number;
  window?: number;
}

/**
 * Serialized FIFO sliding-window rate limiter for AniList API.
 * Prevents check-then-act bursts and thundering-herd wakeups.
 */
export class RateLimiter {
  private timestamps: number[] = [];
  private chain: Promise<void> = Promise.resolve();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(options: RateLimiterOptions = {}) {
    this.maxRequests =
      options.maxRequests ??
      getEnvNumber('ANILIST_RPM') ??
      getEnvNumber('ANILIST_RATE_LIMIT') ??
      anilistConfig.rateLimit.maxRequests;
    this.windowMs =
      options.window ??
      getEnvNumber('ANILIST_RATE_LIMIT_WINDOW_MS') ??
      anilistConfig.rateLimit.window;
  }

  /**
   * Wait in strict FIFO order until a request slot is available, then reserve it.
   */
  waitForSlot(): Promise<void> {
    const next = this.chain.then(() => this.acquireSlot());
    this.chain = next.catch(() => {
      // Keep the FIFO chain alive even if a caller error somehow occurred.
    });
    return next;
  }

  private async acquireSlot(): Promise<void> {
    while (true) {
      const now = Date.now();
      this.timestamps = this.timestamps.filter((ts) => now - ts < this.windowMs);

      if (this.timestamps.length < this.maxRequests) {
        this.timestamps.push(now);
        return;
      }

      const oldest = this.timestamps[0];
      const waitTime = Math.max(1, this.windowMs - (now - oldest));
      await new Promise<void>((resolve) => setTimeout(resolve, waitTime));
    }
  }

  getRequestCount(): number {
    const now = Date.now();
    this.timestamps = this.timestamps.filter((ts) => now - ts < this.windowMs);
    return this.timestamps.length;
  }
}

function getEnvNumber(name: string): number | undefined {
  if (typeof process === 'undefined' || !process.env) return undefined;
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

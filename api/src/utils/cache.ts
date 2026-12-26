export interface LruCacheOptions {
  maxEntries?: number;
  sweepIntervalMs?: number;
}

export interface GetOrLoadOptions<T> {
  signal?: AbortSignal;
  forceRefresh?: boolean;
  validate?: (value: T) => boolean;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface InFlightEntry<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
  generation: number;
}

const DEFAULT_MAX_ENTRIES = 1000;

export class LruCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private inFlight = new Map<string, InFlightEntry<unknown>>();
  private readonly maxEntries: number;
  private generation = 0;
  private keyGenerations = new Map<string, number>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: LruCacheOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES));
    const sweepMs = options.sweepIntervalMs ?? 0;
    if (sweepMs > 0) {
      this.sweepTimer = setInterval(() => this.pruneExpired(), sweepMs);
      this.sweepTimer.unref?.();
    }
  }

  private getKeyGeneration(key: string): number {
    return this.keyGenerations.get(key) ?? 0;
  }

  private bumpKeyGeneration(key: string): void {
    this.keyGenerations.set(key, this.getKeyGeneration(key) + 1);
  }

  get<T>(key: string, nowMs: number = Date.now()): T | null {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (!entry) return null;
    if (entry.expiresAt <= nowMs) {
      this.store.delete(key);
      return null;
    }
    // Refresh recency for LRU ordering.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set<T>(key: string, value: T, ttlMs: number, nowMs: number = Date.now()): void {
    if (ttlMs <= 0) {
      this.store.delete(key);
      return;
    }
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
        this.keyGenerations.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: nowMs + ttlMs });
  }

  delete(key: string): boolean {
    this.bumpKeyGeneration(key);
    this.inFlight.delete(key);
    return this.store.delete(key);
  }

  clearAll(): number {
    this.generation += 1;
    this.keyGenerations.clear();
    this.inFlight.clear();
    const count = this.store.size;
    this.store.clear();
    return count;
  }

  clearMatching(predicate: (key: string) => boolean): number {
    let removed = 0;
    for (const key of Array.from(this.store.keys())) {
      if (!predicate(key)) continue;
      this.bumpKeyGeneration(key);
      this.store.delete(key);
      removed += 1;
    }
    for (const key of Array.from(this.inFlight.keys())) {
      if (!predicate(key)) continue;
      this.bumpKeyGeneration(key);
      this.inFlight.delete(key);
    }
    return removed;
  }

  pruneExpired(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= nowMs) {
        this.store.delete(key);
        this.keyGenerations.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  size(): number {
    return this.store.size;
  }

  dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: (signal: AbortSignal) => Promise<T>,
    options: GetOrLoadOptions<T> = {},
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    if (!options.forceRefresh && ttlMs > 0) {
      const cached = this.get<T>(key);
      if (cached !== null) {
        return cached;
      }
    }

    const startGeneration = this.generation;
    const startKeyGeneration = this.getKeyGeneration(key);

    let flight = !options.forceRefresh
      ? (this.inFlight.get(key) as InFlightEntry<T> | undefined)
      : undefined;

    if (!flight) {
      const controller = new AbortController();
      const entry: InFlightEntry<T> = {
        promise: null as unknown as Promise<T>,
        controller,
        waiters: 0,
        generation: startGeneration,
      };

      const promise = Promise.resolve()
        .then(() => loader(controller.signal))
        .then((value) => {
          const isValid = options.validate ? options.validate(value) : value !== undefined;
          const notCleared =
            this.generation === startGeneration &&
            this.getKeyGeneration(key) === startKeyGeneration;

          if (isValid && notCleared && ttlMs > 0) {
            this.set(key, value, ttlMs);
          }
          return value;
        })
        .finally(() => {
          if (this.inFlight.get(key) === entry) {
            this.inFlight.delete(key);
          }
        });

      entry.promise = promise;
      flight = entry;
      if (!options.forceRefresh) {
        this.inFlight.set(key, entry as InFlightEntry<unknown>);
      }
    }

    return this.attachWaiter(flight, options.signal);
  }

  private attachWaiter<T>(flight: InFlightEntry<T>, signal?: AbortSignal): Promise<T> {
    flight.waiters += 1;

    if (!signal) {
      return flight.promise.finally(() => {
        flight.waiters = Math.max(0, flight.waiters - 1);
      });
    }

    return new Promise<T>((resolve, reject) => {
      let detached = false;
      const detach = (fromAbort: boolean) => {
        if (detached) return;
        detached = true;
        signal.removeEventListener('abort', onAbort);
        flight.waiters = Math.max(0, flight.waiters - 1);
        if (fromAbort && flight.waiters === 0) {
          flight.controller.abort(signal.reason ?? new Error('All waiters aborted'));
        }
      };

      const onAbort = () => {
        detach(true);
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };

      if (signal.aborted) {
        onAbort();
        return;
      }

      signal.addEventListener('abort', onAbort, { once: true });

      flight.promise.then(
        (value) => {
          detach(false);
          resolve(value);
        },
        (error) => {
          detach(false);
          reject(error);
        },
      );
    });
  }
}

export { LruCache as MemoryCache };

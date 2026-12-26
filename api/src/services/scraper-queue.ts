import { Providers, type ProviderType } from '@manverse/core';
import { ScraperError } from '@manverse/scrapers';
import { randomUUID } from 'node:crypto';
import { perfMonitor } from './perf-monitor.ts';

export type Provider = ProviderType;
export type ScraperOperation = 'search' | 'details' | 'chapters' | 'chapter' | 'image';
export type ScraperLane = 'http' | 'browser';

export type ScraperQueueLimits = {
  enabled: boolean;
  globalLimit: number;
  providerLimits: Record<Provider, number>;
};

export type ScraperQueueGlobalStatus = {
  limit: number;
  active: number;
  queued: number;
};

export type ScraperQueueProviderStatus = {
  provider: Provider;
  limit: number;
  active: number;
  queued: number;
};

export type ScraperQueueStatus = {
  updatedAt: string;
  global: ScraperQueueGlobalStatus;
  providers: ScraperQueueProviderStatus[];
  lanes?: {
    http: ScraperQueueGlobalStatus;
    browser: ScraperQueueGlobalStatus;
  };
};

export type ScraperQueueSnapshot = {
  limits: ScraperQueueLimits;
  defaults: ScraperQueueLimits;
  status: ScraperQueueStatus;
};

const ALL_PROVIDERS = Object.values(Providers) as Provider[];

const DEFAULT_HTTP_GLOBAL_LIMIT = 12;
const DEFAULT_HTTP_PROVIDER_LIMITS: Record<Provider, number> = {
  [Providers.AsuraScans]: 6,
  [Providers.MangaGG]: 4,
  [Providers.MangaFire]: 4,
  [Providers.Toonily]: 4,
};

const DEFAULT_BROWSER_GLOBAL_LIMIT = 2;
const DEFAULT_BROWSER_PROVIDER_LIMIT = 1;
const SAFETY_CAP_WHEN_DISABLED = { http: 20, browser: 4 };
const DEFAULT_MAX_QUEUE_DEPTH = 64;
const DEFAULT_QUEUE_WAIT_TIMEOUT_MS = 30_000;

const clampLimit = (value: number, fallback: number): number => {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(Math.floor(value), 20));
};

interface QueueTask<T> {
  id: string;
  provider: Provider;
  operation: ScraperOperation;
  lane: ScraperLane;
  enqueuedAt: number;
  enqueuedPerf: number;
  run: () => Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
  signal?: AbortSignal;
  abortHandler?: () => void;
  waitTimer?: ReturnType<typeof setTimeout>;
  started?: boolean;
  settled?: boolean;
}

class LaneState {
  activeGlobal = 0;
  activeByProvider = new Map<Provider, number>();
  queues = new Map<Provider, QueueTask<unknown>[]>();
  cursor = 0;
  globalLimit: number;
  providerLimits: Map<Provider, number>;

  constructor(globalLimit: number, providerLimits: Record<Provider, number>) {
    this.globalLimit = globalLimit;
    this.providerLimits = new Map(Object.entries(providerLimits) as Array<[Provider, number]>);
  }

  getQueue(provider: Provider): QueueTask<unknown>[] {
    let q = this.queues.get(provider);
    if (!q) {
      q = [];
      this.queues.set(provider, q);
    }
    return q;
  }

  totalQueued(): number {
    let sum = 0;
    for (const q of this.queues.values()) sum += q.length;
    return sum;
  }

  getProviderLimit(provider: Provider): number {
    return this.providerLimits.get(provider) ?? 1;
  }

  removeTask(task: QueueTask<unknown>): void {
    const q = this.getQueue(task.provider);
    const idx = q.indexOf(task);
    if (idx >= 0) q.splice(idx, 1);
  }
}

export class ScraperQueue {
  private enabled = true;
  private readonly maxQueueDepth: number;
  private readonly queueWaitTimeoutMs: number;
  private readonly httpLane: LaneState;
  private readonly browserLane: LaneState;
  private draining = false;

  constructor(options?: { maxQueueDepth?: number; queueWaitTimeoutMs?: number }) {
    this.maxQueueDepth = options?.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH;
    this.queueWaitTimeoutMs = options?.queueWaitTimeoutMs ?? DEFAULT_QUEUE_WAIT_TIMEOUT_MS;
    this.httpLane = new LaneState(DEFAULT_HTTP_GLOBAL_LIMIT, DEFAULT_HTTP_PROVIDER_LIMITS);
    this.browserLane = new LaneState(DEFAULT_BROWSER_GLOBAL_LIMIT, {
      [Providers.AsuraScans]: DEFAULT_BROWSER_PROVIDER_LIMIT,
      [Providers.MangaGG]: DEFAULT_BROWSER_PROVIDER_LIMIT,
      [Providers.MangaFire]: DEFAULT_BROWSER_PROVIDER_LIMIT,
      [Providers.Toonily]: DEFAULT_BROWSER_PROVIDER_LIMIT,
    });
  }

  private laneFor(lane: ScraperLane): LaneState {
    return lane === 'browser' ? this.browserLane : this.httpLane;
  }

  getDefaults(): ScraperQueueLimits {
    return {
      enabled: true,
      globalLimit: DEFAULT_HTTP_GLOBAL_LIMIT,
      providerLimits: { ...DEFAULT_HTTP_PROVIDER_LIMITS },
    };
  }

  getLimits(): ScraperQueueLimits {
    return {
      enabled: this.enabled,
      globalLimit: this.httpLane.globalLimit,
      providerLimits: {
        [Providers.AsuraScans]: this.httpLane.getProviderLimit(Providers.AsuraScans),
        [Providers.MangaGG]: this.httpLane.getProviderLimit(Providers.MangaGG),
        [Providers.MangaFire]: this.httpLane.getProviderLimit(Providers.MangaFire),
        [Providers.Toonily]: this.httpLane.getProviderLimit(Providers.Toonily),
      },
    };
  }

  updateLimits(limits: {
    enabled?: boolean;
    globalLimit?: number;
    providerLimits?: Partial<Record<Provider, number>>;
  }): ScraperQueueLimits {
    if (typeof limits.enabled === 'boolean') {
      this.enabled = limits.enabled;
    }
    if (typeof limits.globalLimit === 'number') {
      this.httpLane.globalLimit = clampLimit(limits.globalLimit, this.httpLane.globalLimit);
    }
    if (limits.providerLimits) {
      for (const [provider, limit] of Object.entries(limits.providerLimits)) {
        if (!ALL_PROVIDERS.includes(provider as Provider) || typeof limit !== 'number') continue;
        this.httpLane.providerLimits.set(
          provider as Provider,
          clampLimit(limit, this.httpLane.getProviderLimit(provider as Provider)),
        );
      }
    }
    this.scheduleDrain();
    return this.getLimits();
  }

  status(): ScraperQueueStatus {
    const providers = ALL_PROVIDERS.map((provider) => ({
      provider,
      limit: this.httpLane.getProviderLimit(provider),
      active:
        (this.httpLane.activeByProvider.get(provider) ?? 0) +
        (this.browserLane.activeByProvider.get(provider) ?? 0),
      queued:
        this.httpLane.getQueue(provider).length + this.browserLane.getQueue(provider).length,
    }));

    return {
      updatedAt: new Date().toISOString(),
      global: {
        limit: this.httpLane.globalLimit,
        active: this.httpLane.activeGlobal + this.browserLane.activeGlobal,
        queued: this.httpLane.totalQueued() + this.browserLane.totalQueued(),
      },
      providers,
      lanes: {
        http: {
          limit: this.httpLane.globalLimit,
          active: this.httpLane.activeGlobal,
          queued: this.httpLane.totalQueued(),
        },
        browser: {
          limit: this.browserLane.globalLimit,
          active: this.browserLane.activeGlobal,
          queued: this.browserLane.totalQueued(),
        },
      },
    };
  }

  snapshot(): ScraperQueueSnapshot {
    return {
      limits: this.getLimits(),
      defaults: this.getDefaults(),
      status: this.status(),
    };
  }

  enqueue<T>(
    provider: Provider,
    operation: ScraperOperation,
    run: () => Promise<T>,
    signal?: AbortSignal,
    lane: ScraperLane = 'http',
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new ScraperError('ABORTED', 'Request aborted', { provider }));
        return;
      }

      const targetLane = this.laneFor(lane);
      const totalQueued = this.httpLane.totalQueued() + this.browserLane.totalQueued();
      if (totalQueued >= this.maxQueueDepth) {
        reject(
          new ScraperError('RATE_LIMITED', 'Scraper queue is full; please retry shortly', {
            provider,
            status: 503,
            retryAfterMs: 3000,
          }),
        );
        return;
      }

      const task: QueueTask<T> = {
        id: randomUUID(),
        provider,
        operation,
        lane,
        enqueuedAt: Date.now(),
        enqueuedPerf: performance.now(),
        run,
        resolve,
        reject,
        signal,
      };

      const rejectAndCleanup = (reason: unknown) => {
        if (task.settled || task.started) return;
        task.settled = true;
        if (task.waitTimer) clearTimeout(task.waitTimer);
        if (task.signal && task.abortHandler) {
          task.signal.removeEventListener('abort', task.abortHandler);
        }
        targetLane.removeTask(task as QueueTask<unknown>);
        reject(reason);
      };

      task.abortHandler = () => {
        rejectAndCleanup(new ScraperError('ABORTED', 'Request aborted', { provider }));
      };
      if (signal) {
        signal.addEventListener('abort', task.abortHandler, { once: true });
      }

      task.waitTimer = setTimeout(() => {
        rejectAndCleanup(
          new ScraperError(
            'UPSTREAM_TIMEOUT',
            `Scraper task timed out waiting in queue (${this.queueWaitTimeoutMs}ms)`,
            { provider, status: 504 },
          ),
        );
      }, this.queueWaitTimeoutMs);
      task.waitTimer.unref?.();

      targetLane.getQueue(provider).push(task as QueueTask<unknown>);
      this.scheduleDrain();
    });
  }

  private scheduleDrain(): void {
    if (this.draining) return;
    this.draining = true;
    queueMicrotask(() => {
      this.draining = false;
      this.drainLane(this.httpLane, 'http');
      this.drainLane(this.browserLane, 'browser');
    });
  }

  private shiftNextTask(queue: QueueTask<unknown>[]): QueueTask<unknown> | undefined {
    if (queue.length === 0) return undefined;
    const priorityIdx = queue.findIndex((task) => task.operation !== 'image');
    if (priorityIdx <= 0) {
      return queue.shift();
    }
    const [task] = queue.splice(priorityIdx, 1);
    return task;
  }

  private drainLane(laneState: LaneState, laneName: ScraperLane): void {
    const effectiveGlobalLimit = this.enabled
      ? laneState.globalLimit
      : SAFETY_CAP_WHEN_DISABLED[laneName];

    let progressed = true;
    while (progressed) {
      progressed = false;
      if (laneState.activeGlobal >= effectiveGlobalLimit) return;

      for (let offset = 0; offset < ALL_PROVIDERS.length; offset += 1) {
        if (laneState.activeGlobal >= effectiveGlobalLimit) return;

        const index = (laneState.cursor + offset) % ALL_PROVIDERS.length;
        const provider = ALL_PROVIDERS[index];
        const queue = laneState.getQueue(provider);
        if (queue.length === 0) continue;

        if (this.enabled) {
          const active = laneState.activeByProvider.get(provider) ?? 0;
          if (active >= laneState.getProviderLimit(provider)) continue;
        }

        const task = this.shiftNextTask(queue);
        if (!task) continue;

        // Always advance cursor and set progressed = true so aborted/settled tasks never stall the drain loop.
        laneState.cursor = (index + 1) % ALL_PROVIDERS.length;
        progressed = true;

        if (task.settled) {
          continue;
        }

        if (task.signal?.aborted) {
          task.settled = true;
          if (task.waitTimer) clearTimeout(task.waitTimer);
          if (task.abortHandler) {
            task.signal.removeEventListener('abort', task.abortHandler);
          }
          task.reject(new ScraperError('ABORTED', 'Request aborted', { provider: task.provider }));
          continue;
        }

        this.startTask(laneState, task);
      }
    }
  }

  private startTask(laneState: LaneState, task: QueueTask<unknown>): void {
    task.started = true;
    task.settled = true;
    if (task.waitTimer) {
      clearTimeout(task.waitTimer);
      task.waitTimer = undefined;
    }
    if (task.signal && task.abortHandler) {
      task.signal.removeEventListener('abort', task.abortHandler);
    }

    const queueWaitMs = Math.max(0, performance.now() - task.enqueuedPerf);
    perfMonitor.record({
      category: 'queue',
      name: 'scraper.queue.wait',
      provider: task.provider,
      operation: task.operation,
      requestId: task.id,
      ok: true,
      durationMs: queueWaitMs,
    });

    laneState.activeGlobal += 1;
    laneState.activeByProvider.set(
      task.provider,
      (laneState.activeByProvider.get(task.provider) ?? 0) + 1,
    );

    const execStart = performance.now();
    let failed = false;
    let errorMessage: string | undefined;
    let errorCode: string | undefined;

    Promise.resolve()
      .then(() => task.run())
      .then((value) => task.resolve(value))
      .catch((error) => {
        failed = true;
        errorMessage = error instanceof Error ? error.message : String(error);
        errorCode = error instanceof ScraperError ? error.code : undefined;
        task.reject(error);
      })
      .finally(() => {
        perfMonitor.record({
          category: 'scraper',
          name: 'scraper.task.exec',
          provider: task.provider,
          operation: task.operation,
          requestId: task.id,
          ok: !failed,
          durationMs: Math.max(0, performance.now() - execStart),
          errorCode,
          message: failed ? errorMessage : undefined,
        });

        laneState.activeGlobal = Math.max(0, laneState.activeGlobal - 1);
        const current = laneState.activeByProvider.get(task.provider) ?? 1;
        laneState.activeByProvider.set(task.provider, Math.max(0, current - 1));
        this.scheduleDrain();
      });
  }
}

export const scraperQueue = new ScraperQueue();

import { randomUUID } from 'node:crypto';
import type { ProviderType } from '@manverse/core';

export type PerfEventCategory = 'http' | 'queue' | 'scraper';
export type PerfOperation = 'search' | 'details' | 'chapters' | 'chapter' | 'image';

export interface PerfEvent {
  id: string;
  timestamp: number;
  category: PerfEventCategory;
  name: string;
  method?: string;
  path?: string;
  requestId?: string;
  provider?: ProviderType;
  operation?: PerfOperation;
  ok: boolean;
  statusCode?: number;
  durationMs: number;
  errorCode?: string;
  message?: string;
}

export interface PerfBucket {
  key: string;
  category: PerfEventCategory;
  count: number;
  errors: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  lastAt: string;
}

export interface PerfSummary {
  updatedAt: string;
  windowMs: number;
  total: number;
  buckets: PerfBucket[];
}

const MAX_EVENTS = 4000;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

export function redactSensitiveText(value?: string): string | undefined {
  if (!value) return value;
  return value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer REDACTED')
    .replace(
      /(access_token|token|authorization|client_secret|client_id|x-settings-token|x-manverse-token)=([^\s&]+)/gi,
      '$1=REDACTED',
    )
    .replace(
      /"(access_token|anilistToken|token|authorization|client_secret|clientSecret)"\s*:\s*"[^"]*"/gi,
      '"$1":"REDACTED"',
    )
    .replace(/(https?:\/\/[^\s?]+)\?[^\s]+/gi, '$1?[redacted]');
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return Math.round(sorted[index]);
}

class RingBuffer<T> {
  private buffer: Array<T | undefined>;
  private head = 0;
  private count = 0;
  private readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.buffer = new Array<T | undefined>(capacity);
  }

  push(item: T): void {
    this.buffer[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }
  }

  size(): number {
    return this.count;
  }

  clear(): number {
    const cleared = this.count;
    this.buffer = new Array<T | undefined>(this.capacity);
    this.head = 0;
    this.count = 0;
    return cleared;
  }

  toArrayNewestFirst(limit?: number): T[] {
    const max = limit !== undefined ? Math.min(this.count, Math.max(0, limit)) : this.count;
    const out: T[] = [];
    for (let i = 0; i < max; i += 1) {
      const idx = (this.head - 1 - i + this.capacity) % this.capacity;
      const item = this.buffer[idx];
      if (item !== undefined) out.push(item);
    }
    return out;
  }
}

export class PerfMonitor {
  private ring = new RingBuffer<PerfEvent>(MAX_EVENTS);

  record(input: Omit<PerfEvent, 'id' | 'timestamp'>): PerfEvent {
    const event: PerfEvent = {
      id: randomUUID(),
      timestamp: Date.now(),
      ...input,
      durationMs: Math.max(0, Math.round(input.durationMs * 100) / 100),
      message: redactSensitiveText(input.message),
    };
    this.ring.push(event);
    return event;
  }

  list(options?: {
    limit?: number;
    category?: PerfEventCategory;
    provider?: ProviderType;
    operation?: PerfOperation;
    windowMs?: number;
  }): PerfEvent[] {
    const limit = Math.min(Math.max(1, options?.limit ?? 100), 1000);
    const minTimestamp = options?.windowMs ? Date.now() - options.windowMs : 0;
    const result: PerfEvent[] = [];

    for (const event of this.ring.toArrayNewestFirst()) {
      if (minTimestamp > 0 && event.timestamp < minTimestamp) break;
      if (options?.category && event.category !== options.category) continue;
      if (options?.provider && event.provider !== options.provider) continue;
      if (options?.operation && event.operation !== options.operation) continue;
      result.push(event);
      if (result.length >= limit) break;
    }

    return result;
  }

  summary(windowMs: number = DEFAULT_WINDOW_MS): PerfSummary {
    const safeWindow = Math.max(1000, windowMs);
    const minTimestamp = Date.now() - safeWindow;
    const groups = new Map<
      string,
      {
        category: PerfEventCategory;
        durations: number[];
        sum: number;
        max: number;
        errors: number;
        lastTimestamp: number;
      }
    >();

    let total = 0;
    for (const event of this.ring.toArrayNewestFirst()) {
      if (event.timestamp < minTimestamp) break;
      total += 1;

      const key =
        event.category === 'http'
          ? `http:${event.method ?? 'GET'}:${event.path ?? '/'}`
          : `${event.category}:${event.provider ?? 'all'}:${event.operation ?? event.name}`;

      let bucket = groups.get(key);
      if (!bucket) {
        bucket = {
          category: event.category,
          durations: [],
          sum: 0,
          max: 0,
          errors: 0,
          lastTimestamp: event.timestamp,
        };
        groups.set(key, bucket);
      }

      bucket.durations.push(event.durationMs);
      bucket.sum += event.durationMs;
      if (event.durationMs > bucket.max) bucket.max = event.durationMs;
      if (!event.ok) bucket.errors += 1;
      if (event.timestamp > bucket.lastTimestamp) bucket.lastTimestamp = event.timestamp;
    }

    const buckets: PerfBucket[] = [];
    for (const [key, entry] of groups.entries()) {
      // Single sort per bucket for p50/p95/p99.
      const sorted = entry.durations.slice().sort((a, b) => a - b);
      const count = sorted.length;
      buckets.push({
        key,
        category: entry.category,
        count,
        errors: entry.errors,
        avgMs: count > 0 ? Math.round(entry.sum / count) : 0,
        p50Ms: percentile(sorted, 0.5),
        p95Ms: percentile(sorted, 0.95),
        p99Ms: percentile(sorted, 0.99),
        maxMs: Math.round(entry.max),
        lastAt: new Date(entry.lastTimestamp).toISOString(),
      });
    }

    buckets.sort((a, b) => b.count - a.count || b.p95Ms - a.p95Ms);

    return {
      updatedAt: new Date().toISOString(),
      windowMs: safeWindow,
      total,
      buckets,
    };
  }

  clear(): number {
    return this.ring.clear();
  }
}

export const perfMonitor = new PerfMonitor();

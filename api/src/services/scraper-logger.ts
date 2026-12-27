import { resolveAppPaths } from '@manverse/core/paths';
import type { ProviderType } from '@manverse/core';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { appendFile, mkdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { redactSensitiveText } from './perf-monitor.ts';

import type { ScraperCapabilities } from './scraper-service.ts';

export type ScraperOperation = 'search' | 'details' | 'chapters' | 'chapter' | 'image';

export interface ScraperLogEvent {
  id: string;
  timestamp: number;
  requestId?: string;
  provider: ProviderType;
  operation: ScraperOperation;
  ok: boolean;
  durationMs: number;
  errorCode?: string;
  message?: string;
}

export interface ScraperActionHealth {
  operation: ScraperOperation;
  total: number;
  success: number;
  failed: number;
  avgDurationMs: number;
  lastError?: { message?: string; code?: string; at?: string };
}

export interface ScraperProviderHealth {
  provider: ProviderType;
  total: number;
  success: number;
  failed: number;
  avgDurationMs: number;
  lastError?: {
    message?: string;
    code?: string;
    at?: string;
    operation?: ScraperOperation;
  };
  actions: ScraperActionHealth[];
}

export interface ScraperLogHealth {
  updatedAt: string;
  total: number;
  success: number;
  failed: number;
  avgDurationMs: number;
  providers: ScraperProviderHealth[];
  recentErrors: ScraperLogEvent[];
  capabilities?: ScraperCapabilities;
}

export interface ScraperLoggingStatus {
  enabled: boolean;
  logFile: string | null;
  sizeBytes: number;
  maxBytes: number;
  maxFiles: number;
}

export interface ScraperLogBundle {
  generatedAt: string;
  status: ScraperLoggingStatus;
  health: ScraperLogHealth;
  recentEvents: ScraperLogEvent[];
  fileTail: string[];
}

const MAX_EVENTS = 200;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_FILES = 5;

function getLogDir(): string {
  return resolveAppPaths().logDir;
}

function getLogFilePath(): string {
  return path.join(getLogDir(), 'scraper.jsonl');
}

function redactScraperMessage(value?: string): string | undefined {
  const redacted = redactSensitiveText(value);
  if (!redacted) return redacted;
  return redacted
    .replace(/\b(pair|pairCode|pair_code)=([^\s&]+)/gi, '$1=REDACTED')
    .replace(/"(pair|pairCode|pair_code)"\s*:\s*"[^"]*"/gi, '"$1":"REDACTED"');
}

class ScraperLogger {
  private events: Array<ScraperLogEvent | undefined> = new Array(MAX_EVENTS);
  private head = 0;
  private count = 0;
  private enabled = false;
  private readonly maxBytes = DEFAULT_MAX_BYTES;
  private readonly maxFiles = DEFAULT_MAX_FILES;
  private writeChain: Promise<void> = Promise.resolve();
  private pendingLines: string[] = [];
  private flushScheduled = false;

  record(input: Omit<ScraperLogEvent, 'id' | 'timestamp'>): ScraperLogEvent {
    const event: ScraperLogEvent = {
      id: randomUUID(),
      timestamp: Date.now(),
      ...input,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      message: redactScraperMessage(input.message),
    };

    // O(1) circular ring buffer write.
    this.events[this.head] = event;
    this.head = (this.head + 1) % MAX_EVENTS;
    if (this.count < MAX_EVENTS) this.count += 1;

    if (this.enabled) {
      this.pendingLines.push(JSON.stringify(event));
      this.scheduleFlush();
    }

    return event;
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      void this.flush();
    });
  }

  async flush(): Promise<void> {
    if (this.pendingLines.length === 0) {
      return this.writeChain;
    }
    const batch = this.pendingLines.splice(0, this.pendingLines.length);
    const chunk = `${batch.join('\n')}\n`;

    this.writeChain = this.writeChain
      .then(async () => {
        const logDir = getLogDir();
        const logFile = getLogFilePath();
        await mkdir(logDir, { recursive: true });
        await this.rotateIfNeeded(logFile);
        await appendFile(logFile, chunk, 'utf8');
      })
      .catch(() => {
        // Ignore transient disk/AV lock errors so logging never crashes API requests.
      });

    return this.writeChain;
  }

  private async rotateIfNeeded(logFile: string): Promise<void> {
    try {
      const info = await stat(logFile);
      if (info.size <= this.maxBytes) return;

      for (let i = this.maxFiles - 1; i >= 1; i -= 1) {
        const from = `${logFile}.${i}`;
        const to = `${logFile}.${i + 1}`;
        if (!fs.existsSync(from)) continue;
        if (i + 1 > this.maxFiles) {
          await unlink(from).catch(() => {});
        } else {
          await rename(from, to).catch(() => {
            // Windows AV or concurrent reader may hold EPERM/EBUSY temporarily.
          });
        }
      }
      await rename(logFile, `${logFile}.1`).catch(() => {
        // Skip rotation safely on transient Windows file locks.
      });
    } catch {
      // Missing log file before first write is expected.
    }
  }

  private getOrderedNewestFirst(): ScraperLogEvent[] {
    const out: ScraperLogEvent[] = [];
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.head - 1 - i + MAX_EVENTS) % MAX_EVENTS;
      const item = this.events[idx];
      if (item) out.push(item);
    }
    return out;
  }

  list(limit = 50): ScraperLogEvent[] {
    const safeLimit = Math.min(Math.max(1, limit), MAX_EVENTS);
    return this.getOrderedNewestFirst().slice(0, safeLimit);
  }

  clearBuffer(): void {
    this.events = new Array(MAX_EVENTS);
    this.head = 0;
    this.count = 0;
    this.pendingLines = [];
  }

  setLoggingEnabled(enabled: boolean): ScraperLoggingStatus {
    this.enabled = Boolean(enabled);
    return this.status();
  }

  status(): ScraperLoggingStatus {
    const logFile = getLogFilePath();
    let sizeBytes = 0;
    try {
      if (this.enabled && fs.existsSync(logFile)) {
        sizeBytes = fs.statSync(logFile).size;
      }
    } catch {
      sizeBytes = 0;
    }

    return {
      enabled: this.enabled,
      logFile: this.enabled ? logFile : null,
      sizeBytes,
      maxBytes: this.maxBytes,
      maxFiles: this.maxFiles,
    };
  }

  health(): ScraperLogHealth {
    const ordered = this.getOrderedNewestFirst();
    let total = 0;
    let success = 0;
    let failed = 0;
    let durationSum = 0;
    const recentErrors: ScraperLogEvent[] = [];

    const providerStats = new Map<
      ProviderType,
      {
        total: number;
        success: number;
        failed: number;
        durationSum: number;
        lastError?: ScraperProviderHealth['lastError'];
        actions: Map<
          ScraperOperation,
          {
            total: number;
            success: number;
            failed: number;
            durationSum: number;
            lastError?: ScraperActionHealth['lastError'];
          }
        >;
      }
    >();

    for (const event of ordered) {
      total += 1;
      durationSum += event.durationMs;
      if (event.ok) success += 1;
      else {
        failed += 1;
        if (recentErrors.length < 20) recentErrors.push(event);
      }

      let p = providerStats.get(event.provider);
      if (!p) {
        p = { total: 0, success: 0, failed: 0, durationSum: 0, actions: new Map() };
        providerStats.set(event.provider, p);
      }
      p.total += 1;
      p.durationSum += event.durationMs;
      if (event.ok) p.success += 1;
      else {
        p.failed += 1;
        if (!p.lastError) {
          p.lastError = {
            message: event.message,
            code: event.errorCode,
            at: new Date(event.timestamp).toISOString(),
            operation: event.operation,
          };
        }
      }

      let action = p.actions.get(event.operation);
      if (!action) {
        action = { total: 0, success: 0, failed: 0, durationSum: 0 };
        p.actions.set(event.operation, action);
      }
      action.total += 1;
      action.durationSum += event.durationMs;
      if (event.ok) action.success += 1;
      else {
        action.failed += 1;
        if (!action.lastError) {
          action.lastError = {
            message: event.message,
            code: event.errorCode,
            at: new Date(event.timestamp).toISOString(),
          };
        }
      }
    }

    // Build clean response objects with ZERO internal accumulator fields leaked.
    const providers: ScraperProviderHealth[] = [];
    for (const [provider, statEntry] of providerStats.entries()) {
      const actions: ScraperActionHealth[] = [];
      for (const [operation, a] of statEntry.actions.entries()) {
        actions.push({
          operation,
          total: a.total,
          success: a.success,
          failed: a.failed,
          avgDurationMs: a.total > 0 ? Math.round(a.durationSum / a.total) : 0,
          ...(a.lastError ? { lastError: a.lastError } : {}),
        });
      }
      providers.push({
        provider,
        total: statEntry.total,
        success: statEntry.success,
        failed: statEntry.failed,
        avgDurationMs:
          statEntry.total > 0 ? Math.round(statEntry.durationSum / statEntry.total) : 0,
        ...(statEntry.lastError ? { lastError: statEntry.lastError } : {}),
        actions,
      });
    }

    return {
      updatedAt: new Date().toISOString(),
      total,
      success,
      failed,
      avgDurationMs: total > 0 ? Math.round(durationSum / total) : 0,
      providers,
      recentErrors,
    };
  }

  async bundleAsync(tailLines = 200): Promise<ScraperLogBundle> {
    let fileTail: string[] = [];
    const logFile = getLogFilePath();
    if (this.enabled && fs.existsSync(logFile)) {
      try {
        const content = await readFile(logFile, 'utf8');
        const lines = content.split(/\r?\n/).filter(Boolean);
        fileTail = lines.slice(-Math.max(1, tailLines));
      } catch {
        fileTail = [];
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      status: this.status(),
      health: this.health(),
      recentEvents: this.list(MAX_EVENTS),
      fileTail,
    };
  }
}

export const scraperLogger = new ScraperLogger();

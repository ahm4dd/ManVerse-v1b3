import { createHash, randomBytes } from 'node:crypto';

const MAX_PENDING = 20;
const TTL_MS = 2 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const MAX_IP_FAILURES = 5;
const MAX_CONSECUTIVE_SHORT_FAILURES = 5;
const MAX_TRACKED_IPS = 1000;

/** Crockford Base32 unambiguous alphabet (excludes I, L, O, U). */
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SHORT_CODE_LENGTH = 8;

interface PairingEntry {
  codeHash: string;
  shortCodeHash: string | null;
  sourceSessionId: string;
  username?: string;
  expiresAt: number;
}

export interface StartPairingResult {
  code: string;
  shortCode: string;
  expiresAt: number;
  expiresInSeconds: number;
}

export type ConsumePairCodeResult =
  | {
      ok: true;
      sourceSessionId: string;
      username?: string;
    }
  | {
      ok: false;
      reason: 'rate_limited' | 'invalid';
    };

const activeEntries = new Set<PairingEntry>();
const byHash = new Map<string, PairingEntry>();
const ipFailures = new Map<string, number[]>();
let consecutiveShortCodeFailures = 0;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function generateShortCode(): { formatted: string; normalized: string } {
  const bytes = randomBytes(SHORT_CODE_LENGTH);
  let raw = '';
  for (let i = 0; i < SHORT_CODE_LENGTH; i += 1) {
    raw += CROCKFORD_ALPHABET[bytes[i]! & 31];
  }
  return {
    formatted: `${raw.slice(0, 4)}-${raw.slice(4, 8)}`,
    normalized: raw,
  };
}

function normalizeClaimInput(rawCode: string): { normalized: string; isShortCode: boolean } {
  const trimmed = rawCode.trim();
  const stripped = trimmed.replace(/[-\s]/g, '');
  if (stripped.length <= 16) {
    return {
      normalized: stripped.toUpperCase(),
      isShortCode: true,
    };
  }
  return {
    normalized: trimmed,
    isShortCode: false,
  };
}

function deleteEntry(entry: PairingEntry): void {
  activeEntries.delete(entry);
  byHash.delete(entry.codeHash);
  if (entry.shortCodeHash) {
    byHash.delete(entry.shortCodeHash);
  }
}

function pruneExpired(nowMs: number = Date.now()): void {
  for (const entry of Array.from(activeEntries)) {
    if (entry.expiresAt <= nowMs) {
      deleteEntry(entry);
    }
  }
}

function pruneIpFailures(nowMs: number = Date.now()): void {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  for (const [ip, timestamps] of ipFailures.entries()) {
    const active = timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      ipFailures.delete(ip);
    } else if (active.length !== timestamps.length) {
      ipFailures.set(ip, active);
    }
  }
}

function isIpRateLimited(clientIp: string, nowMs: number): boolean {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const timestamps = ipFailures.get(clientIp);
  if (!timestamps) return false;
  const active = timestamps.filter((ts) => ts > cutoff);
  if (active.length === 0) {
    ipFailures.delete(clientIp);
    return false;
  }
  if (active.length !== timestamps.length) {
    ipFailures.set(clientIp, active);
  }
  return active.length >= MAX_IP_FAILURES;
}

function recordIpFailure(clientIp: string, nowMs: number): void {
  pruneIpFailures(nowMs);
  const existing = ipFailures.get(clientIp) ?? [];
  existing.push(nowMs);
  // Refresh insertion order for bounded eviction.
  ipFailures.delete(clientIp);
  if (ipFailures.size >= MAX_TRACKED_IPS) {
    const oldestIp = ipFailures.keys().next().value;
    if (oldestIp !== undefined) {
      ipFailures.delete(oldestIp);
    }
  }
  ipFailures.set(clientIp, existing);
}

function invalidateAllShortCodes(): void {
  for (const entry of activeEntries) {
    if (entry.shortCodeHash) {
      byHash.delete(entry.shortCodeHash);
      entry.shortCodeHash = null;
    }
  }
}

/**
 * Generates an opaque single-use pairing code and a Crockford Base32 short code for the
 * given AniList session. Only SHA-256 hashes of normalized codes are retained in memory.
 */
export function startPairing(
  sourceSessionId: string,
  username?: string,
  nowMs: number = Date.now(),
): StartPairingResult {
  pruneExpired(nowMs);

  while (activeEntries.size >= MAX_PENDING) {
    const oldest = activeEntries.values().next().value;
    if (!oldest) break;
    deleteEntry(oldest);
  }

  const code = randomBytes(32).toString('base64url');
  const codeHash = sha256Hex(code);

  let short = generateShortCode();
  let shortCodeHash = sha256Hex(short.normalized);
  while (byHash.has(shortCodeHash)) {
    short = generateShortCode();
    shortCodeHash = sha256Hex(short.normalized);
  }

  const expiresAt = nowMs + TTL_MS;
  const entry: PairingEntry = {
    codeHash,
    shortCodeHash,
    sourceSessionId,
    username,
    expiresAt,
  };

  activeEntries.add(entry);
  byHash.set(codeHash, entry);
  byHash.set(shortCodeHash, entry);

  return {
    code,
    shortCode: short.formatted,
    expiresAt,
    expiresInSeconds: Math.floor(TTL_MS / 1000),
  };
}

/**
 * Atomically verifies and consumes a pairing code (full or short code).
 * Enforces per-IP failure rate limiting and global short-code guess throttling.
 */
export function consumePairCode(
  rawCode: string,
  clientIp: string,
  nowMs: number = Date.now(),
): ConsumePairCodeResult {
  pruneExpired(nowMs);

  if (isIpRateLimited(clientIp, nowMs)) {
    return { ok: false, reason: 'rate_limited' };
  }

  const { normalized, isShortCode } = normalizeClaimInput(rawCode);
  const hash = sha256Hex(normalized);
  const entry = byHash.get(hash);

  if (!entry || entry.expiresAt <= nowMs) {
    if (entry) {
      deleteEntry(entry);
    }
    recordIpFailure(clientIp, nowMs);
    if (isShortCode) {
      consecutiveShortCodeFailures += 1;
      if (consecutiveShortCodeFailures >= MAX_CONSECUTIVE_SHORT_FAILURES) {
        invalidateAllShortCodes();
        consecutiveShortCodeFailures = 0;
      }
    }
    return { ok: false, reason: 'invalid' };
  }

  deleteEntry(entry);
  if (isShortCode) {
    consecutiveShortCodeFailures = 0;
  }

  return {
    ok: true,
    sourceSessionId: entry.sourceSessionId,
    username: entry.username,
  };
}

/** Revokes all active pairing codes associated with the given host session ID. */
export function cancelPairCodesForSession(sourceSessionId: string): number {
  let removed = 0;
  for (const entry of Array.from(activeEntries)) {
    if (entry.sourceSessionId !== sourceSessionId) continue;
    deleteEntry(entry);
    removed += 1;
  }
  return removed;
}

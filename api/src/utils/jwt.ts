import { randomUUID } from 'node:crypto';
import { sign, verify } from 'hono/jwt';
import type { AuthUser } from '../../../shared/types.ts';

const JWT_ALG = 'HS256';
export const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface JwtSessionPayload {
  sid: string;
  sub: string;
  id: number | null;
  username?: string;
  isGuest: boolean;
  guestId?: string;
  jti: string;
  iat: number;
  exp: number;
  [key: string]: unknown;
}

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  return secret;
}

export function assertJwtSecretConfigured(): string {
  return getJwtSecret();
}

export function getJwtAlgorithm(): 'HS256' {
  return JWT_ALG;
}

export async function signSessionJwt(input: {
  sid: string;
  sub: string;
  id: number | null;
  username?: string;
  isGuest: boolean;
  guestId?: string;
  ttlSeconds?: number;
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.max(60, Math.floor(input.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS));
  const payload: JwtSessionPayload = {
    sid: input.sid,
    sub: input.sub,
    id: input.id,
    ...(input.username ? { username: input.username } : {}),
    isGuest: input.isGuest,
    ...(input.guestId ? { guestId: input.guestId } : {}),
    jti: randomUUID(),
    iat: now,
    exp: now + ttl,
  };

  return sign(payload, getJwtSecret(), JWT_ALG);
}

export async function verifySessionJwt(token: string): Promise<JwtSessionPayload> {
  const payload = (await verify(token, getJwtSecret(), {
    alg: JWT_ALG,
  })) as Partial<JwtSessionPayload>;

  if (!payload || typeof payload.sid !== 'string' || !payload.sid) {
    throw new Error('Token missing session id');
  }
  if (typeof payload.jti !== 'string' || !payload.jti) {
    throw new Error('Token missing jti');
  }
  if (typeof payload.exp !== 'number') {
    throw new Error('Token missing exp');
  }

  return payload as JwtSessionPayload;
}

/**
 * The guest a token was issued to, or null. The signature is always checked, the expiry is
 * not: a guest has no password, so this token is the only way back to their library.
 */
export async function verifyGuestId(token: string): Promise<string | null> {
  try {
    const payload = (await verify(token, getJwtSecret(), {
      alg: JWT_ALG,
      exp: false,
    })) as Partial<JwtSessionPayload>;
    const isGuest = payload.isGuest === true && payload.id === null;
    return isGuest && typeof payload.guestId === 'string' && payload.guestId ? payload.guestId : null;
  } catch {
    // Malformed, tampered with, or signed with another secret.
    return null;
  }
}

/**
 * Legacy helper retained for callers expecting AuthUser shape.
 * Strips anilistToken so raw OAuth tokens are never embedded in JWTs.
 */
export async function signUser(user: AuthUser): Promise<string> {
  const sid = user.sid ?? randomUUID();
  const isGuest = Boolean(user.isGuest);
  const guestId = isGuest ? (user.guestId ?? randomUUID()) : undefined;
  const sub = user.id != null ? `anilist:${user.id}` : `guest:${guestId}`;
  return signSessionJwt({
    sid,
    sub,
    id: user.id ?? null,
    username: user.username,
    isGuest,
    guestId,
  });
}

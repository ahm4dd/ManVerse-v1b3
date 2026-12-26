import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { getDatabase } from './db.ts';

export interface AuthSessionRecord {
  id: string;
  user_id: string;
  anilist_user_id: number | null;
  anilist_token_enc: string | null;
  is_guest: number;
  expires_at: number;
  created_at: number;
}

export interface DecryptedAuthSession {
  id: string;
  userId: string;
  anilistUserId: number | null;
  anilistToken: string | null;
  isGuest: boolean;
  expiresAt: number;
  createdAt: number;
}

export interface CreateAuthSessionInput {
  id?: string;
  userId: string;
  anilistUserId?: number | null;
  anilistToken?: string | null;
  isGuest: boolean;
  ttlSeconds: number;
  encryptionSecret: string;
  nowSec?: number;
}

export interface CloneAuthSessionInput {
  sourceSessionId: string;
  ttlSeconds: number;
  encryptionSecret: string;
  nowSec?: number;
}

const TOKEN_FORMAT_PREFIX = 'v1';

function deriveKey(secret: string): Buffer {
  if (!secret || secret.trim().length === 0) {
    throw new Error('Session encryption secret must not be empty');
  }
  return createHash('sha256').update(secret).digest();
}

export function encryptToken(plaintext: string, secret: string): string {
  const key = deriveKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${TOKEN_FORMAT_PREFIX}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptToken(ciphertext: string, secret: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== TOKEN_FORMAT_PREFIX) {
    throw new Error('Invalid encrypted token format');
  }

  const [, ivHex, tagHex, dataHex] = parts;
  const key = deriveKey(secret);
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const data = Buffer.from(dataHex, 'hex');

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString('utf8');
}

export function createAuthSession(input: CreateAuthSessionInput): AuthSessionRecord {
  const db = getDatabase();
  const id = input.id ?? randomUUID();
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  const expiresAt = now + Math.max(1, Math.floor(input.ttlSeconds));
  const encryptedToken =
    input.anilistToken && input.anilistToken.length > 0
      ? encryptToken(input.anilistToken, input.encryptionSecret)
      : null;

  const row = db
    .query(
      `INSERT INTO auth_sessions (
        id, user_id, anilist_user_id, anilist_token_enc, is_guest, expires_at, created_at
      ) VALUES (
        $id, $user_id, $anilist_user_id, $anilist_token_enc, $is_guest, $expires_at, $created_at
      )
      RETURNING *`,
    )
    .get<AuthSessionRecord>({
      $id: id,
      $user_id: input.userId,
      $anilist_user_id: input.anilistUserId ?? null,
      $anilist_token_enc: encryptedToken,
      $is_guest: input.isGuest ? 1 : 0,
      $expires_at: expiresAt,
      $created_at: now,
    });

  return row as AuthSessionRecord;
}

export function getAuthSession(
  id: string,
  encryptionSecret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): DecryptedAuthSession | null {
  const db = getDatabase();
  const row = db
    .query('SELECT * FROM auth_sessions WHERE id = ?')
    .get<AuthSessionRecord>(id);

  if (!row) return null;

  if (row.expires_at <= nowSec) {
    revokeAuthSession(id);
    return null;
  }

  let anilistToken: string | null = null;
  if (row.anilist_token_enc) {
    anilistToken = decryptToken(row.anilist_token_enc, encryptionSecret);
  }

  return {
    id: row.id,
    userId: row.user_id,
    anilistUserId: row.anilist_user_id ?? null,
    anilistToken,
    isGuest: row.is_guest === 1,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

export function cloneAuthSession(input: CloneAuthSessionInput): AuthSessionRecord | null {
  const now = input.nowSec ?? Math.floor(Date.now() / 1000);
  const source = getAuthSession(input.sourceSessionId, input.encryptionSecret, now);
  if (!source || source.isGuest || !source.anilistToken) {
    return null;
  }

  const remainingTtl = Math.max(1, source.expiresAt - now);
  const cappedTtl = Math.max(1, Math.min(Math.floor(input.ttlSeconds), remainingTtl));

  return createAuthSession({
    userId: source.userId,
    anilistUserId: source.anilistUserId,
    anilistToken: source.anilistToken,
    isGuest: false,
    ttlSeconds: cappedTtl,
    encryptionSecret: input.encryptionSecret,
    nowSec: now,
  });
}

export function revokeAuthSession(id: string): boolean {
  const db = getDatabase();
  return db.query('DELETE FROM auth_sessions WHERE id = ?').run(id).changes > 0;
}

export function revokeUserSessions(userId: string): number {
  const db = getDatabase();
  return db.query('DELETE FROM auth_sessions WHERE user_id = ?').run(userId).changes;
}

export function pruneExpiredAuthSessions(
  nowSec: number = Math.floor(Date.now() / 1000),
): number {
  const db = getDatabase();
  return db.query('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowSec).changes;
}

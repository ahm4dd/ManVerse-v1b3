import { timingSafeEqual } from 'node:crypto';
import { getAuthSession } from '@manverse/database';
import type { MiddlewareHandler } from 'hono';
import type { HonoEnv } from '../types/api.ts';
import { getJwtSecret, verifySessionJwt } from '../utils/jwt.ts';
import { jsonError } from '../utils/response.ts';

function safeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function authenticateToken(token: string) {
  const payload = await verifySessionJwt(token);
  const session = getAuthSession(payload.sid, getJwtSecret());
  if (!session) {
    throw new Error('Session expired or revoked');
  }
  return {
    id: session.anilistUserId,
    username: payload.username,
    isGuest: session.isGuest,
    guestId: payload.guestId,
    sid: session.id,
    anilistToken: session.anilistToken ?? undefined,
  };
}

export const requireAuth: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const header = c.req.header('Authorization');
  if (!header || !header.startsWith('Bearer ')) {
    return jsonError(
      c,
      {
        code: 'AUTH_REQUIRED',
        message: 'Missing Authorization bearer token',
      },
      401,
    );
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    return jsonError(c, { code: 'AUTH_REQUIRED', message: 'Missing bearer token' }, 401);
  }

  try {
    const authUser = await authenticateToken(token);
    c.set('auth', authUser);
    await next();
  } catch {
    return jsonError(
      c,
      {
        code: 'INVALID_TOKEN',
        message: 'Token verification failed',
      },
      401,
    );
  }
};

export const requireAuthOrQuery: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const header = c.req.header('Authorization');
  let token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

  if (!token) {
    const queryToken = c.req.query('token');
    token = queryToken ? queryToken.trim() : '';
  }

  if (!token) {
    return jsonError(
      c,
      {
        code: 'AUTH_REQUIRED',
        message: 'Missing Authorization bearer token',
      },
      401,
    );
  }

  try {
    const authUser = await authenticateToken(token);
    c.set('auth', authUser);
    await next();
  } catch {
    return jsonError(
      c,
      {
        code: 'INVALID_TOKEN',
        message: 'Token verification failed',
      },
      401,
    );
  }
};

export const requireAdminOrInternalToken: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const internalToken = process.env.MANVERSE_INTERNAL_TOKEN?.trim();
  const settingsToken = process.env.MANVERSE_SETTINGS_TOKEN?.trim();

  if (!internalToken && !settingsToken) {
    if (process.env.NODE_ENV !== 'production') {
      await next();
      return;
    }
    return jsonError(
      c,
      { code: 'FORBIDDEN', message: 'Administrative token is required in production' },
      403,
    );
  }

  const providedInternal = c.req.header('x-manverse-token')?.trim() ?? '';
  const providedSettings = c.req.header('x-settings-token')?.trim() ?? '';

  const internalMatch =
    Boolean(internalToken && providedInternal) &&
    safeEquals(providedInternal, internalToken as string);
  const settingsMatch =
    Boolean(settingsToken && providedSettings) &&
    safeEquals(providedSettings, settingsToken as string);

  if (internalMatch || settingsMatch) {
    await next();
    return;
  }

  return jsonError(
    c,
    { code: 'AUTH_REQUIRED', message: 'Missing or invalid internal authorization token' },
    401,
  );
};

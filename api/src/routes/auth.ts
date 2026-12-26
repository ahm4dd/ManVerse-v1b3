import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { AniListUserSchema } from '@manverse/anilist';
import { cloneAuthSession, createAuthSession, revokeAuthSession } from '@manverse/database';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import {
  cancelPairCodesForSession,
  consumePairCode,
  startPairing,
} from '../services/device-pairing.ts';
import { collectHandoff, finishHandoff, startHandoff } from '../services/signin-handoff.ts';
import { requireAdminOrInternalToken, requireAuth } from '../middleware/auth.ts';
import {
  isLocalhostOrigin,
  isPrivateNetworkOrigin,
  isTrustedProxyHostOrigin,
  normalizeHost,
} from '../middleware/cors.ts';
import { openApiHook } from '../openapi/hook.ts';
import {
  ApiErrorSchema,
  AuthUrlSchema,
  AuthUserSchema,
  OkSchema,
  TokenSchema,
  createApiSuccessSchema,
} from '../openapi/schemas.ts';
import { anilistService } from '../services/anilist-service.ts';
import type { HonoEnv } from '../types/api.ts';
import {
  DEFAULT_SESSION_TTL_SECONDS,
  getJwtSecret,
  signSessionJwt,
  verifyGuestId,
  verifySessionJwt,
} from '../utils/jwt.ts';
import { jsonError, jsonSuccess } from '../utils/response.ts';
import {
  getRuntimeConfig,
  getRuntimeConfigValue,
  updateRuntimeConfig,
} from '../utils/runtime-config.ts';

const auth = new OpenAPIHono<HonoEnv>({ defaultHook: openApiHook });
const service = anilistService;

const errorResponse = {
  description: 'Error',
  content: {
    'application/json': {
      schema: ApiErrorSchema,
    },
  },
};

const AUTH_STATE_VERSION = 2;
const AUTH_STATE_TTL_MS = 10 * 60 * 1000;
const EXCHANGE_CODE_TTL_MS = 60 * 1000;
const MAX_EXCHANGE_CODES = 500;

interface AuthStatePayload {
  v: number;
  nonce: string;
  iat: number;
  redirectUri?: string;
  returnTo?: string;
  /** Hash of the desktop app's sign-in ticket, when signing in through the system browser. */
  handoff?: string;
}

interface PendingExchange {
  jwt: string;
  expiresAt: number;
}

const pendingExchanges = new Map<string, PendingExchange>();

function storeExchangeCode(jwt: string): string {
  const now = Date.now();
  for (const [k, v] of pendingExchanges.entries()) {
    if (v.expiresAt <= now) pendingExchanges.delete(k);
  }
  if (pendingExchanges.size >= MAX_EXCHANGE_CODES) {
    const oldest = pendingExchanges.keys().next().value;
    if (oldest) pendingExchanges.delete(oldest);
  }
  const code = randomUUID();
  pendingExchanges.set(code, { jwt, expiresAt: now + EXCHANGE_CODE_TTL_MS });
  return code;
}

function consumeExchangeCode(code: string): string | null {
  const entry = pendingExchanges.get(code);
  if (!entry) return null;
  pendingExchanges.delete(code); // single-use
  if (entry.expiresAt <= Date.now()) return null;
  return entry.jwt;
}

function signStatePayload(payload: AuthStatePayload): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getJwtSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyStatePayload(raw?: string): AuthStatePayload | null {
  if (!raw) return null;
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const data = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!data || !sig) return null;

  const expected = createHmac('sha256', getJwtSecret()).update(data).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as AuthStatePayload;
    if (!parsed || parsed.v !== AUTH_STATE_VERSION) return null;
    if (typeof parsed.iat !== 'number' || Date.now() - parsed.iat > AUTH_STATE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function normalizeUrlValue(value: string): string {
  return value.replace(/\/$/, '');
}

function getAllowedHosts(): string[] {
  return (process.env.ALLOWED_HOSTS ?? '')
    .split(',')
    .map(normalizeHost)
    .filter(Boolean);
}

function getRequestOrigin(c: {
  req: { url: string; header: (name: string) => string | undefined };
}): string {
  const url = new URL(c.req.url);
  const trustProxy = process.env.TRUST_PROXY === 'true';

  if (trustProxy) {
    const forwardedHost = c.req.header('x-forwarded-host')?.split(',')[0]?.trim();
    const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
    const allowedHosts = getAllowedHosts();
    if (forwardedHost && allowedHosts.length > 0) {
      try {
        const parsed = new URL(`http://${forwardedHost}`);
        const parsedHost = normalizeHost(parsed.hostname);
        if (allowedHosts.includes(parsedHost)) {
          const proto =
            forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : 'https';
          return `${proto}://${parsed.host}`;
        }
      } catch {
        // Ignore malformed X-Forwarded-Host header.
      }
    }
  }

  return url.origin;
}

function getAllowedOrigins(): string[] {
  const raw = [process.env.CORS_ORIGIN, process.env.FRONTEND_URL]
    .filter(Boolean)
    .join(',');
  const origins = raw
    .split(',')
    .map((origin) => normalizeUrlValue(origin.trim()))
    .filter((origin) => origin.length > 0 && origin !== '*');

  origins.push('tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost');
  return Array.from(new Set(origins));
}

function parseOriginList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((origin) => normalizeUrlValue(origin.trim()))
    .filter((origin) => origin.length > 0 && origin !== '*');
}

function isHttpOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isTauriLocalhostOrigin(origin: string): boolean {
  try {
    return new URL(origin).hostname === 'tauri.localhost';
  } catch {
    return false;
  }
}

function isTauriOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'tauri:' || parsed.hostname === 'tauri.localhost';
  } catch {
    return origin.startsWith('tauri://');
  }
}

function getFrontendBaseUrl(c?: {
  req: { url: string; header: (name: string) => string | undefined };
}): string {
  const requestOrigin = c
    ? (() => {
        try {
          return normalizeUrlValue(getRequestOrigin(c));
        } catch {
          return null;
        }
      })()
    : null;
  const isHttpWebRequest = Boolean(
    requestOrigin && isHttpOrigin(requestOrigin) && !isTauriOrigin(requestOrigin),
  );

  if (process.env.MANVERSE_SERVE_UI === 'true' && isHttpWebRequest && requestOrigin) {
    return requestOrigin;
  }

  const configuredOrigins = [
    ...parseOriginList(process.env.FRONTEND_URL),
    ...parseOriginList(process.env.CORS_ORIGIN),
  ];

  // For HTTP(S) web requests, prefer configured non-tauri origins first so desktop origins
  // like tauri://localhost or https://tauri.localhost in CORS_ORIGIN don't hijack web OAuth callbacks.
  const firstNonTauri = configuredOrigins.find((origin) => !isTauriOrigin(origin));
  if (firstNonTauri) {
    return firstNonTauri;
  }

  if (process.env.MANVERSE_SERVE_UI !== 'true') {
    const firstNonTauriLocalhost = configuredOrigins.find(
      (origin) => !isTauriLocalhostOrigin(origin),
    );
    if (firstNonTauriLocalhost) return firstNonTauriLocalhost;
  }

  if (!c) return 'http://localhost:3000';
  try {
    const url = new URL(requestOrigin ?? getRequestOrigin(c));
    if (url.protocol === 'tauri:' || url.hostname === 'tauri.localhost') {
      return 'http://localhost:3000';
    }
    const apiPort = String(process.env.PORT || 3001);
    if (url.port === apiPort) {
      url.port = '3000';
    }
    return normalizeUrlValue(url.origin);
  } catch {
    return 'http://localhost:3000';
  }
}

function getFrontendAuthPath(): string {
  const p = process.env.FRONTEND_AUTH_PATH;
  if (!p) return '/';
  return p.startsWith('/') ? p : `/${p}`;
}

function resolveReturnTo(
  c: { req: { url: string; header: (name: string) => string | undefined } },
  candidate?: string,
): string {
  if (candidate) {
    try {
      const candidateUrl = new URL(candidate);
      const candidateOrigin = normalizeUrlValue(candidateUrl.origin);
      const allowedOrigins = getAllowedOrigins();
      if (allowedOrigins.includes(candidateOrigin) || isTrustedProxyHostOrigin(candidateOrigin)) {
        return candidateOrigin;
      }
      if (candidateUrl.protocol === 'http:' || candidateUrl.protocol === 'https:') {
        const requestOrigin = normalizeUrlValue(getRequestOrigin(c));
        if (candidateOrigin === requestOrigin) {
          return candidateOrigin;
        }
        if (process.env.NODE_ENV !== 'production' && isLocalhostOrigin(candidateOrigin)) {
          return candidateOrigin;
        }
        if (
          process.env.MANVERSE_LAN_ENABLED === 'true' &&
          (isLocalhostOrigin(candidateOrigin) || isPrivateNetworkOrigin(candidateOrigin))
        ) {
          return candidateOrigin;
        }
      }
    } catch {
      // Fall back to configured frontend base URL.
    }
  }
  return getFrontendBaseUrl(c);
}

function getConfiguredRedirectUri(): string | undefined {
  const configured = process.env.ANILIST_REDIRECT_URI || getRuntimeConfigValue('ANILIST_REDIRECT_URI');
  return configured?.trim() || undefined;
}

function getAuthRedirectUri(c: {
  req: { url: string; header: (name: string) => string | undefined };
}): string {
  return getConfiguredRedirectUri() || `${getRequestOrigin(c)}/api/auth/anilist/callback`;
}

function resolveRedirectUri(
  c: { req: { url: string; header: (name: string) => string | undefined } },
  candidate?: string,
): string {
  const configured = getConfiguredRedirectUri();
  if (configured) {
    return normalizeUrlValue(configured);
  }
  if (candidate) {
    try {
      const candidateUrl = new URL(candidate);
      const requestUrl = new URL(getRequestOrigin(c));
      if (candidateUrl.origin === requestUrl.origin) {
        return normalizeUrlValue(candidateUrl.toString());
      }
    } catch {
      // Ignore malformed candidate redirect URI.
    }
  }
  return getAuthRedirectUri(c);
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function getClientIp(c: Context<HonoEnv>): string {
  if (process.env.TRUST_PROXY === 'true') {
    const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (forwarded) return forwarded;
    const realIp = c.req.header('x-real-ip')?.trim();
    if (realIp) return realIp;
  }
  const env = c.env as
    | { remoteAddress?: string; incoming?: { socket?: { remoteAddress?: string } } }
    | undefined;
  const directAddr = env?.remoteAddress?.trim();
  if (directAddr) return directAddr;
  const socketAddr = env?.incoming?.socket?.remoteAddress?.trim();
  if (socketAddr) return socketAddr;
  return 'direct';
}

const loginRoute = createRoute({
  method: 'post',
  path: '/anilist/login',
  tags: ['auth'],
  request: {
    query: z.object({
      redirectUri: z.string().url().optional(),
      returnTo: z.string().url().optional(),
      // Set by the desktop app, which signs in through the system browser.
      handoff: z.enum(['1']).optional(),
    }),
  },
  responses: {
    200: {
      description: 'Authorization URL',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(AuthUrlSchema),
        },
      },
    },
    default: errorResponse,
  },
});

auth.openapi(loginRoute, (c) => {
  const { redirectUri, returnTo, handoff } = c.req.valid('query');
  const pendingSignIn = handoff ? startHandoff() : null;
  const resolvedRedirectUri = resolveRedirectUri(c, redirectUri);
  const resolvedReturnTo = resolveReturnTo(c, returnTo);
  const authUrl = new URL(service.getAuthorizationUrl(resolvedRedirectUri));
  authUrl.searchParams.set(
    'state',
    signStatePayload({
      v: AUTH_STATE_VERSION,
      nonce: randomUUID(),
      iat: Date.now(),
      redirectUri: resolvedRedirectUri,
      returnTo: resolvedReturnTo,
      ...(pendingSignIn ? { handoff: pendingSignIn.key } : {}),
    }),
  );
  return jsonSuccess(c, { authUrl: authUrl.toString(), ticket: pendingSignIn?.ticket });
});

const credentialsRoute = createRoute({
  method: 'post',
  path: '/anilist/credentials',
  tags: ['auth'],
  middleware: [requireAdminOrInternalToken],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            clientId: z.string().min(1).max(200),
            clientSecret: z.string().min(1).max(500),
            redirectUri: z.string().url().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Credentials saved',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(OkSchema),
        },
      },
    },
    401: errorResponse,
    403: errorResponse,
    default: errorResponse,
  },
});

auth.openapi(credentialsRoute, (c) => {
  const body = c.req.valid('json');
  try {
    updateRuntimeConfig({
      anilistClientId: body.clientId.trim(),
      anilistClientSecret: body.clientSecret.trim(),
      anilistRedirectUri: body.redirectUri?.trim() || '',
    });
    process.env.ANILIST_CLIENT_ID = body.clientId.trim();
    process.env.ANILIST_CLIENT_SECRET = body.clientSecret.trim();
    process.env.ANILIST_REDIRECT_URI = body.redirectUri?.trim() || '';
    return jsonSuccess(c, { ok: true });
  } catch {
    return jsonError(
      c,
      { code: 'CONFIG_WRITE_FAILED', message: 'Failed to save credentials' },
      500,
    );
  }
});

const statusRoute = createRoute({
  method: 'get',
  path: '/anilist/status',
  tags: ['auth'],
  responses: {
    200: {
      description: 'Credential status',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(
            z.object({
              configured: z.boolean(),
              source: z.enum(['env', 'runtime', 'none']),
              redirectUri: z.string().optional(),
            }),
          ),
        },
      },
    },
    default: errorResponse,
  },
});

auth.openapi(statusRoute, (c) => {
  const envId = process.env.ANILIST_CLIENT_ID;
  const envSecret = process.env.ANILIST_CLIENT_SECRET;
  const runtime = getRuntimeConfig();
  let source: 'env' | 'runtime' | 'none' = 'none';
  if (envId && envSecret) source = 'env';
  else if (runtime.anilistClientId && runtime.anilistClientSecret) source = 'runtime';

  return jsonSuccess(c, {
    configured: source !== 'none',
    source,
    redirectUri: getConfiguredRedirectUri(),
  });
});

/**
 * Sends the sign-in window back to the app. WebKit refuses an HTTP redirect to the desktop
 * app's own `tauri://` scheme ("Redirection to URL with a scheme that is not HTTP(S)"), so
 * those addresses get a small page that navigates there instead.
 */
function returnToFrontend(c: Context<HonoEnv>, target: URL) {
  if (target.protocol === 'http:' || target.protocol === 'https:') {
    return c.redirect(target.toString());
  }
  const href = target.toString().replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${href}"><title>ManVerse</title><p>Returning to ManVerse…</p>`,
  );
}

const MESSAGES: Record<string, string> = {
  INVALID_CLIENT: 'AniList did not accept your Client ID and Secret. Check them in ManVerse.',
  REDIRECT_MISMATCH: 'The redirect URL on AniList does not match the one ManVerse sent.',
};

/** The last page of a browser sign-in: the app collects the result, so this only says so. */
function signInPage(c: Context<HonoEnv>, errorCode?: string) {
  const title = errorCode ? 'Sign-in did not finish' : 'You are signed in';
  const body = errorCode
    ? MESSAGES[errorCode] || 'AniList could not sign you in. Return to ManVerse and try again.'
    : 'You can close this tab and go back to ManVerse.';
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ManVerse</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0c11;color:#f2efe9;font:16px/1.6 system-ui,sans-serif}main{max-width:26rem;margin:1.5rem;padding:2rem;border-radius:24px;background:#ffffff0f;border:1px solid #ffffff1a;text-align:center}h1{font-size:1.35rem;margin:0 0 .5rem}p{margin:0;color:#b9b4ac}</style><main><h1>${title}</h1><p>${body}</p></main>`,
  );
}

const pollRoute = createRoute({
  method: 'post',
  path: '/anilist/poll',
  tags: ['auth'],
  request: {
    body: {
      content: {
        'application/json': { schema: z.object({ ticket: z.string().length(64) }) },
      },
    },
  },
  responses: {
    200: {
      description: 'State of a browser sign-in',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(
            z.object({
              status: z.enum(['pending', 'expired', 'done']),
              code: z.string().optional(),
              error: z.string().optional(),
            }),
          ),
        },
      },
    },
    default: errorResponse,
  },
});

auth.openapi(pollRoute, (c) => jsonSuccess(c, collectHandoff(c.req.valid('json').ticket)));

/** Trades AniList's code for a session and returns a single-use code the app can redeem. */
async function completeSignIn(code: string, redirectUri: string): Promise<string> {
  const token = await service.exchangeCodeForToken(code, redirectUri);
  const user = await service.getCurrentUser(token);

  const session = createAuthSession({
    userId: `anilist:${user.id}`,
    anilistUserId: user.id,
    anilistToken: token.accessToken,
    isGuest: false,
    ttlSeconds: DEFAULT_SESSION_TTL_SECONDS,
    encryptionSecret: getJwtSecret(),
  });

  const jwt = await signSessionJwt({
    sid: session.id,
    sub: session.user_id,
    id: user.id,
    username: user.name,
    isGuest: false,
  });
  return storeExchangeCode(jwt);
}

function classifySignInError(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (message.includes('invalid_client') || message.includes('client authentication failed')) {
    return 'INVALID_CLIENT';
  }
  return message.includes('redirect') ? 'REDIRECT_MISMATCH' : 'AUTH_ERROR';
}

const callbackRoute = createRoute({
  method: 'get',
  path: '/anilist/callback',
  tags: ['auth'],
  request: {
    query: z.object({
      code: z.string().optional(),
      state: z.string().optional(),
    }),
  },
  responses: {
    200: { description: 'Page that returns the desktop app to its frontend' },
    302: { description: 'Redirect to frontend with single-use exchange code' },
    default: errorResponse,
  },
});

auth.openapi(callbackRoute, async (c) => {
  const { code, state } = c.req.valid('query');
  const parsedState = verifyStatePayload(state);
  if (parsedState?.handoff) {
    if (!code) {
      finishHandoff(parsedState.handoff, { error: 'MISSING_CODE' });
      return signInPage(c, 'MISSING_CODE');
    }
    try {
      const redirectUri = resolveRedirectUri(c, parsedState.redirectUri);
      finishHandoff(parsedState.handoff, { code: await completeSignIn(code, redirectUri) });
      return signInPage(c);
    } catch (error) {
      const errorCode = classifySignInError(error);
      finishHandoff(parsedState.handoff, { error: errorCode });
      return signInPage(c, errorCode);
    }
  }

  if (!code) {
    const redirectUrl = new URL(getFrontendBaseUrl(c));
    redirectUrl.pathname = getFrontendAuthPath();
    redirectUrl.searchParams.set('error', 'MISSING_CODE');
    return returnToFrontend(c, redirectUrl);
  }

  if (!parsedState) {
    const redirectUrl = new URL(getFrontendBaseUrl(c));
    redirectUrl.pathname = getFrontendAuthPath();
    redirectUrl.searchParams.set('error', 'INVALID_STATE');
    return returnToFrontend(c, redirectUrl);
  }

  try {
    const redirectUri = resolveRedirectUri(c, parsedState.redirectUri);
    const returnTo = resolveReturnTo(c, parsedState.returnTo);
    const exchangeCode = await completeSignIn(code, redirectUri);
    const redirectUrl = new URL(returnTo);
    redirectUrl.pathname = getFrontendAuthPath();
    redirectUrl.searchParams.set('code', exchangeCode);
    return returnToFrontend(c, redirectUrl);
  } catch (error) {
    const errorCode = classifySignInError(error);
    const redirectUrl = new URL(resolveReturnTo(c, parsedState.returnTo));
    redirectUrl.pathname = getFrontendAuthPath();
    redirectUrl.searchParams.set('error', errorCode);
    return returnToFrontend(c, redirectUrl);
  }
});

const exchangeRoute = createRoute({
  method: 'post',
  path: '/exchange',
  tags: ['auth'],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            code: z.string().min(10).max(128),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Session JWT',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(TokenSchema),
        },
      },
    },
    401: errorResponse,
    default: errorResponse,
  },
});

auth.openapi(exchangeRoute, (c) => {
  const { code } = c.req.valid('json');
  const jwt = consumeExchangeCode(code);
  if (!jwt) {
    return jsonError(
      c,
      { code: 'INVALID_CODE', message: 'Authorization code expired or already used' },
      401,
    );
  }
  return jsonSuccess(c, { token: jwt });
});

const guestRoute = createRoute({
  method: 'post',
  path: '/guest',
  tags: ['auth'],
  request: {
    body: {
      required: false,
      content: {
        'application/json': {
          // An earlier guest token, to go on as the same guest once its session has ended.
          schema: z.object({ token: z.string().min(10).max(4096).optional() }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Guest session token: a new guest, or the one the given token belongs to',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(TokenSchema),
        },
      },
    },
    401: errorResponse,
    default: errorResponse,
  },
});

auth.openapi(guestRoute, async (c) => {
  const previous = c.req.valid('json')?.token;
  const guestId = previous ? await verifyGuestId(previous) : randomUUID();
  if (!guestId) {
    return jsonError(c, { code: 'INVALID_TOKEN', message: 'Token verification failed' }, 401);
  }
  const session = createAuthSession({
    userId: `guest:${guestId}`,
    anilistUserId: null,
    anilistToken: null,
    isGuest: true,
    ttlSeconds: DEFAULT_SESSION_TTL_SECONDS,
    encryptionSecret: getJwtSecret(),
  });

  const jwt = await signSessionJwt({
    sid: session.id,
    sub: session.user_id,
    id: null,
    isGuest: true,
    guestId,
  });

  return jsonSuccess(c, { token: jwt });
});

const meRoute = createRoute({
  method: 'get',
  path: '/me',
  tags: ['auth'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  responses: {
    200: {
      description: 'Current user (never includes raw OAuth token)',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(AuthUserSchema),
        },
      },
    },
    401: errorResponse,
    default: errorResponse,
  },
});

auth.openapi(meRoute, (c) => {
  const user = c.get('auth');
  if (!user) {
    return jsonError(c, { code: 'AUTH_REQUIRED', message: 'Authentication required' }, 401);
  }
  // Never return anilistToken in /api/auth/me responses!
  return jsonSuccess(c, {
    id: user.id,
    ...(user.username !== undefined ? { username: user.username } : {}),
    isGuest: Boolean(user.isGuest),
    ...(user.guestId ? { guestId: user.guestId } : {}),
  });
});

const logoutRoute = createRoute({
  method: 'post',
  path: '/logout',
  tags: ['auth'],
  responses: {
    200: {
      description: 'Session revoked',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(OkSchema),
        },
      },
    },
    default: errorResponse,
  },
});

auth.openapi(logoutRoute, async (c) => {
  const header = c.req.header('Authorization');
  if (header?.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim();
    if (token) {
      try {
        const payload = await verifySessionJwt(token);
        cancelPairCodesForSession(payload.sid);
        revokeAuthSession(payload.sid);
      } catch {
        // Invalid/expired token is already unusable; logout succeeds idempotently.
      }
    }
  }
  return jsonSuccess(c, { ok: true });
});

const pairStartRoute = createRoute({
  method: 'post',
  path: '/pair/start',
  tags: ['auth'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  responses: {
    200: {
      description: 'Single-use pairing codes for linking another device',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(
            z.object({
              code: z.string(),
              shortCode: z.string(),
              expiresAt: z.number(),
              expiresInSeconds: z.number(),
            }),
          ),
        },
      },
    },
    401: errorResponse,
    403: errorResponse,
    default: errorResponse,
  },
});

auth.openapi(pairStartRoute, (c) => {
  const internalToken = process.env.MANVERSE_INTERNAL_TOKEN?.trim();
  if (internalToken) {
    const providedInternal = c.req.header('x-manverse-token')?.trim() ?? '';
    if (!providedInternal || !safeTokenEquals(providedInternal, internalToken)) {
      return jsonError(
        c,
        { code: 'AUTH_REQUIRED', message: 'Missing or invalid internal authorization token' },
        401,
      );
    }
  }

  const user = c.get('auth');
  if (!user || user.isGuest || user.id == null || !user.anilistToken || !user.sid) {
    return jsonError(
      c,
      {
        code: 'ANILIST_AUTH_REQUIRED',
        message: 'AniList sign-in is required to pair another device',
      },
      403,
    );
  }

  const pairing = startPairing(user.sid, user.username);
  c.header('Cache-Control', 'no-store');
  return jsonSuccess(c, pairing);
});

const pairClaimRoute = createRoute({
  method: 'post',
  path: '/pair/claim',
  tags: ['auth'],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            code: z.string().trim().min(6).max(128),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Cloned session JWT for the paired device',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(TokenSchema),
        },
      },
    },
    401: errorResponse,
    429: errorResponse,
    default: errorResponse,
  },
});

auth.openapi(pairClaimRoute, async (c) => {
  const { code } = c.req.valid('json');
  const claimed = consumePairCode(code, getClientIp(c));
  if (!claimed.ok) {
    if (claimed.reason === 'rate_limited') {
      return jsonError(
        c,
        {
          code: 'RATE_LIMITED',
          message: 'Too many invalid pairing attempts. Please wait a few minutes.',
        },
        429,
      );
    }
    return jsonError(
      c,
      { code: 'INVALID_PAIR_CODE', message: 'Pairing code expired or invalid' },
      401,
    );
  }

  const cloned = cloneAuthSession({
    sourceSessionId: claimed.sourceSessionId,
    ttlSeconds: DEFAULT_SESSION_TTL_SECONDS,
    encryptionSecret: getJwtSecret(),
  });
  if (!cloned) {
    return jsonError(
      c,
      { code: 'SESSION_UNAVAILABLE', message: 'Host session is no longer active' },
      401,
    );
  }

  const remainingTtl = Math.max(60, cloned.expires_at - Math.floor(Date.now() / 1000));
  const token = await signSessionJwt({
    sid: cloned.id,
    sub: cloned.user_id,
    id: cloned.anilist_user_id,
    username: claimed.username,
    isGuest: false,
    ttlSeconds: remainingTtl,
  });

  c.header('Cache-Control', 'no-store');
  return jsonSuccess(c, { token });
});

const pairCancelRoute = createRoute({
  method: 'post',
  path: '/pair/cancel',
  tags: ['auth'],
  middleware: [requireAuth],
  security: [{ BearerAuth: [] }],
  responses: {
    200: {
      description: 'Active pairing codes cancelled',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(
            z.object({
              cancelled: z.boolean(),
            }),
          ),
        },
      },
    },
    401: errorResponse,
    default: errorResponse,
  },
});

auth.openapi(pairCancelRoute, (c) => {
  const user = c.get('auth');
  if (user?.sid) {
    cancelPairCodesForSession(user.sid);
  }
  return jsonSuccess(c, { cancelled: true });
});

const recoverRoute = createRoute({
  method: 'post',
  path: '/recover',
  tags: ['auth'],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            token: z.string().min(10),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Recovered session',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(
            z.object({
              token: z.string(),
              user: AniListUserSchema,
            }),
          ),
        },
      },
    },
    401: errorResponse,
    default: errorResponse,
  },
});

auth.openapi(recoverRoute, async (c) => {
  const { token } = c.req.valid('json');
  try {
    // Strictly verify JWT signature and active DB session — NEVER decode unsigned payloads!
    const payload = await verifySessionJwt(token);
    const { getAuthSession } = await import('@manverse/database');
    const session = getAuthSession(payload.sid, getJwtSecret());
    if (!session || !session.anilistToken) {
      return jsonError(
        c,
        { code: 'ANILIST_TOKEN_MISSING', message: 'Active AniList session not found' },
        401,
      );
    }

    const user = await service.getCurrentUser({
      accessToken: session.anilistToken,
      tokenType: 'Bearer',
      expiresIn: 0,
      expiresAt: Date.now(),
    });

    const refreshed = await signSessionJwt({
      sid: session.id,
      sub: session.userId,
      id: user.id,
      username: user.name,
      isGuest: false,
    });
    return jsonSuccess(c, { token: refreshed, user });
  } catch {
    return jsonError(
      c,
      { code: 'INVALID_TOKEN', message: 'Token verification failed' },
      401,
    );
  }
});

export default auth;

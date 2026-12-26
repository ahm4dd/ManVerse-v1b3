import { desktopApi } from './desktop';

const DEFAULT_API_URL = 'http://127.0.0.1:3001';
const DEFAULT_TIMEOUT_MS = 30_000;
const TOKEN_KEY = 'manverse_token';
const RUNTIME_TOKEN_KEY = '__manverse_token';
const DEVICE_TOKEN_KEY = 'manverse_device_token';
export const CUSTOM_API_URL_KEY = 'manverse_custom_api_url';
const VITE_DEV_PORTS = new Set(['3000', '5173']);
let runtimeApiUrl: string | null = null;
let runtimeInternalToken: string | null = null;

type RuntimeBridge = {
  apiUrl?: string;
  internalToken?: string;
  log?: (payload: { message: string; data: Record<string, unknown> | null }) => void;
};

type WindowWithManverse = Window & {
  manverse?: RuntimeBridge;
  __manverse_token?: string | null;
  __TAURI_INTERNALS__?: unknown;
};

const isLocalHost = (host: string) =>
  host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';

const isTauriOrigin = (origin: string, hostname: string) =>
  origin.startsWith('tauri://') || hostname === 'tauri.localhost';

function normalizeHttpUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

export function getCustomApiUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return normalizeHttpUrl(localStorage.getItem(CUSTOM_API_URL_KEY));
  } catch {
    return null;
  }
}

export function setCustomApiUrl(url: string | null): string | null {
  if (typeof window === 'undefined') return null;
  const trimmed = url?.trim() ?? '';
  if (!trimmed) {
    try {
      localStorage.removeItem(CUSTOM_API_URL_KEY);
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
    runtimeApiUrl = null;
    return null;
  }
  const normalized = normalizeHttpUrl(trimmed);
  if (!normalized) {
    throw new Error('Enter a valid http:// or https:// URL.');
  }
  try {
    localStorage.setItem(CUSTOM_API_URL_KEY, normalized);
  } catch {
    // Keep runtime override active even if storage is blocked.
  }
  runtimeApiUrl = normalized;
  return normalized;
}

/** Keeps the desktop Tauri WebView on loopback so strict CSP never blocks local requests. */
export function resolveDesktopApiUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (!isLocalHost(parsed.hostname)) {
      const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      return `http://127.0.0.1:${port}`;
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return rawUrl;
  }
}

const resolveApiUrl = () => {
  const envUrl = import.meta.env.VITE_API_URL?.trim() || '';
  if (typeof window === 'undefined') return envUrl || DEFAULT_API_URL;
  const runtimeWindow = window as WindowWithManverse;
  try {
    if (runtimeApiUrl) {
      return normalizeHttpUrl(runtimeApiUrl) ?? runtimeApiUrl.replace(/\/$/, '');
    }
    const runtimeOverride = runtimeWindow.manverse?.apiUrl;
    if (typeof runtimeOverride === 'string' && runtimeOverride.trim()) {
      return normalizeHttpUrl(runtimeOverride) ?? runtimeOverride.trim().replace(/\/$/, '');
    }
    const runtimeHost = window.location.hostname;
    const runtimeOrigin = window.location.origin || '';
    const isDesktopWebview =
      isTauriOrigin(runtimeOrigin, runtimeHost) || '__TAURI_INTERNALS__' in runtimeWindow;

    if (!isDesktopWebview) {
      const customUrl = getCustomApiUrl();
      if (customUrl) return customUrl;
    }

    if (envUrl) {
      const parsed = new URL(envUrl);
      const isEnvLocal = isLocalHost(parsed.hostname);
      const isRuntimeLocal = isLocalHost(runtimeHost);

      if (isDesktopWebview) {
        return resolveDesktopApiUrl(parsed.toString());
      }
      if (isEnvLocal && runtimeHost && !isRuntimeLocal) {
        return runtimeOrigin && runtimeOrigin !== 'null'
          ? runtimeOrigin.replace(/\/$/, '')
          : `${window.location.protocol}//${runtimeHost}${parsed.port ? `:${parsed.port}` : ''}`;
      }
      if (!isEnvLocal && isRuntimeLocal) {
        parsed.hostname = runtimeHost;
        return parsed.toString().replace(/\/$/, '');
      }
      return parsed.toString().replace(/\/$/, '');
    }

    if (isDesktopWebview) {
      return DEFAULT_API_URL;
    }

    // In Vite dev mode the UI runs on 3000/5173 while the API listens on 3001.
    if (VITE_DEV_PORTS.has(window.location.port) && runtimeHost) {
      return `http://${runtimeHost}:3001`;
    }

    // Single-port LAN / Docker / HTTPS reverse-proxy mode: always use same origin.
    if (runtimeOrigin && runtimeOrigin !== 'null' && /^https?:\/\//.test(runtimeOrigin)) {
      return runtimeOrigin.replace(/\/$/, '');
    }
  } catch {
    // Ignore invalid URLs and fall back cleanly.
  }
  return envUrl || DEFAULT_API_URL;
};

export const API_URL = resolveApiUrl();
export const getApiUrl = () => resolveApiUrl();

export function setRuntimeApiUrl(url: string | null): void {
  runtimeApiUrl = url ? url.trim() : null;
}

export function setRuntimeInternalToken(token: string | null): void {
  runtimeInternalToken = token ? token.trim() : null;
}

export function getRuntimeInternalToken(): string | null {
  if (runtimeInternalToken) return runtimeInternalToken;
  if (typeof window !== 'undefined') {
    const legacy = (window as WindowWithManverse).manverse?.internalToken;
    if (typeof legacy === 'string' && legacy.trim()) return legacy.trim();
  }
  return null;
}

function logDesktop(message: string, data?: Record<string, unknown>) {
  if (typeof window === 'undefined') return;
  const bridge = (window as WindowWithManverse).manverse;
  if (bridge?.log) {
    bridge.log({ message, data: data ?? null });
  }
}

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  const runtimeToken = (window as WindowWithManverse)[RUNTIME_TOKEN_KEY];
  if (typeof runtimeToken === 'string' && runtimeToken) return runtimeToken;
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch (error) {
    logDesktop('auth.storage.read_failed', {
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  const runtimeWindow = window as WindowWithManverse;
  if (!token) {
    runtimeWindow[RUNTIME_TOKEN_KEY] = null;
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch (error) {
      logDesktop('auth.storage.clear_failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }
  runtimeWindow[RUNTIME_TOKEN_KEY] = token;
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch (error) {
    logDesktop('auth.storage.write_failed', {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/*
 * Without an AniList account, the library, downloads and series links still belong to
 * someone: this device. Its token is kept apart from the account's, so connecting an
 * account and signing out again leads back to the same library.
 */
let deviceTokenInMemory: string | null = null;

const readDeviceToken = (): string | null => {
  try {
    return localStorage.getItem(DEVICE_TOKEN_KEY);
  } catch {
    // Storage is blocked: this device gets a new identity on every visit.
    return deviceTokenInMemory;
  }
};

let renewing: Promise<string> | null = null;

async function requestDeviceToken(): Promise<string> {
  const guest = (body: { token?: string }) =>
    sendRequest<{ token: string }>('/api/auth/guest', { method: 'POST', body: JSON.stringify(body) }, null);
  const previous = readDeviceToken();
  let token: string;
  try {
    token = (await guest(previous ? { token: previous } : {})).token;
  } catch (error) {
    // Only a refusal means the old identity is gone. Anything else may pass, so keep it.
    if (!previous || (error as { status?: number }).status !== 401) throw error;
    token = (await guest({})).token;
  }
  deviceTokenInMemory = token;
  try {
    localStorage.setItem(DEVICE_TOKEN_KEY, token);
  } catch {
    // Storage is blocked; the copy in memory lasts until the app closes.
  }
  return token;
}

const renewDeviceToken = (): Promise<string> =>
  (renewing ??= requestDeviceToken().finally(() => {
    renewing = null;
  }));

/** The token requests are sent with: the AniList account's, or else this device's own. */
export const getRequestToken = (): string | null => getStoredToken() ?? readDeviceToken();

export const hasDeviceSession = (): boolean => readDeviceToken() !== null;

type ApiRequestOptions = RequestInit & {
  skipAuth?: boolean;
  timeoutMs?: number;
  /** Act for this device even while an AniList account is connected. */
  asDevice?: boolean;
};

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { skipAuth, asDevice, ...init } = options;
  if (skipAuth) return sendRequest<T>(path, init, null);

  const account = asDevice ? null : getStoredToken();
  if (account) return sendRequest<T>(path, init, account);

  const device = readDeviceToken();
  try {
    return await sendRequest<T>(path, init, device);
  } catch (error) {
    const { status, code } = error as { status?: number; code?: string };
    const needsSession = status === 401 && code === (device ? 'INVALID_TOKEN' : 'AUTH_REQUIRED');
    if (!needsSession) throw error;
    return sendRequest<T>(path, init, await renewDeviceToken());
  }
}

async function sendRequest<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number },
  token: string | null,
): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: callerSignal, ...fetchInit } = options;
  const headers = new Headers(fetchInit.headers || {});

  if (!headers.has('Content-Type') && fetchInit.body) {
    headers.set('Content-Type', 'application/json');
  }

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  if (callerSignal?.aborted) {
    throw callerSignal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
  }

  let internalToken = getRuntimeInternalToken();
  if (!internalToken && desktopApi.isAvailable) {
    try {
      const fetchedToken = await desktopApi.getInternalToken();
      if (fetchedToken) {
        setRuntimeInternalToken(fetchedToken);
        internalToken = getRuntimeInternalToken();
      }
    } catch {
      // Ignore lazy internal token lookup errors; request proceeds without the header.
    }
  }
  if (internalToken && !headers.has('X-ManVerse-Token')) {
    headers.set('X-ManVerse-Token', internalToken);
  }

  if (callerSignal?.aborted) {
    throw callerSignal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId =
    timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, 'TimeoutError'));
        }, timeoutMs)
      : null;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
  };

  if (callerSignal) {
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  try {
    const response = await fetch(`${getApiUrl()}${path}`, {
      ...fetchInit,
      headers,
      signal: controller.signal,
    });

    const payload = await response.json().catch(() => null);

    if (!response.ok || !payload?.success) {
      const message = payload?.error?.message || response.statusText || 'Request failed';
      const error = new Error(message) as Error & {
        status?: number;
        code?: string;
        details?: unknown;
      };
      error.status = response.status;
      error.code = payload?.error?.code;
      error.details = payload?.error?.details;
      throw error;
    }

    return payload.data as T;
  } catch (error) {
    if (timedOut && error instanceof Error) {
      error.name = 'TimeoutError';
    }
    throw error;
  } finally {
    if (timeoutId !== null) {
      globalThis.clearTimeout(timeoutId);
    }
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
}

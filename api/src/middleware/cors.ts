import { cors } from 'hono/cors';

const TAURI_ORIGINS = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

function getAllowedOrigins(): string[] {
  const raw = [process.env.CORS_ORIGIN, process.env.FRONTEND_URL]
    .filter(Boolean)
    .join(',');
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((origin) => origin.trim().replace(/\/$/, ''))
        .filter((origin) => origin.length > 0 && origin !== '*'),
    ),
  );
}

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '');
}

function getAllowedHosts(): Set<string> {
  return new Set(
    (process.env.ALLOWED_HOSTS ?? '')
      .split(',')
      .map(normalizeHost)
      .filter(Boolean),
  );
}

export function isTrustedProxyHostOrigin(origin: string): boolean {
  if (process.env.TRUST_PROXY !== 'true') return false;
  const allowedHosts = getAllowedHosts();
  if (allowedHosts.size === 0) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return allowedHosts.has(normalizeHost(parsed.hostname));
  } catch {
    return false;
  }
}

export function isLocalhostOrigin(origin: string): boolean {
  try {
    const { protocol, hostname } = new URL(origin);
    if (protocol !== 'http:' && protocol !== 'https:') return false;
    const h = hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

export function isPrivateNetworkOrigin(origin: string): boolean {
  try {
    const { protocol, hostname } = new URL(origin);
    if (protocol !== 'http:' && protocol !== 'https:') return false;
    const h = hostname.toLowerCase();
    if (h.endsWith('.local')) return true;
    if (h.startsWith('10.')) return true;
    if (h.startsWith('192.168.')) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
    // Tailscale / CGNAT 100.64.0.0/10
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
    // IPv6 ULA fc00::/7
    if (/^\[?f[cd][0-9a-f]{2}:/i.test(h)) return true;
    return false;
  } catch {
    return false;
  }
}

export const corsMiddleware = cors({
  origin: (origin) => {
    // Never return '*' alongside credentials: true.
    if (!origin) {
      return '';
    }

    const normalized = origin.trim().replace(/\/$/, '');
    if (TAURI_ORIGINS.has(normalized)) {
      return origin;
    }

    const allowed = getAllowedOrigins();
    if (allowed.includes(normalized)) {
      return origin;
    }

    const isDev = process.env.NODE_ENV !== 'production';
    const lanEnabled = process.env.MANVERSE_LAN_ENABLED === 'true';

    if (
      (isDev || lanEnabled) &&
      (isLocalhostOrigin(normalized) || isPrivateNetworkOrigin(normalized))
    ) {
      return origin;
    }

    if (isTrustedProxyHostOrigin(normalized)) {
      return origin;
    }

    return '';
  },
  credentials: true,
});

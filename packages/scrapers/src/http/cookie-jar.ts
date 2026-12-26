export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expiresAt?: number;
  secure?: boolean;
}

function normalizeDomain(domain: string): string {
  return domain.toLowerCase().trim().replace(/^\.+/, '').replace(/\.$/, '');
}

function domainMatches(hostname: string, cookieDomain: string): boolean {
  const host = normalizeDomain(hostname);
  const target = normalizeDomain(cookieDomain);
  if (!host || !target) return false;
  return host === target || host.endsWith(`.${target}`);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (!cookiePath || cookiePath === '/') return true;
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}

function splitSetCookieHeader(header: string): string[] {
  // Split comma-separated Set-Cookie headers without splitting Expires dates like "Wed, 21 Oct 2015".
  const parts: string[] = [];
  let start = 0;
  let inExpires = false;

  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i];
    if (ch === ',') {
      if (inExpires) {
        inExpires = false;
        continue;
      }
      const next = header.slice(i + 1).trimStart();
      if (/^[A-Za-z0-9!#$%&'*+\-.^_`|~]+=.*/.test(next)) {
        parts.push(header.slice(start, i).trim());
        start = i + 1;
      }
    } else if (ch === ';' && header.slice(i + 1).trimStart().toLowerCase().startsWith('expires=')) {
      inExpires = true;
    }
  }
  const tail = header.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseSetCookie(raw: string, fallbackUrl: URL): StoredCookie | null {
  const segments = raw
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  if (segments.length === 0) return null;

  const first = segments[0];
  const eqIndex = first.indexOf('=');
  if (eqIndex <= 0) return null;

  const name = first.slice(0, eqIndex).trim();
  const value = first.slice(eqIndex + 1).trim();
  if (!name) return null;

  let domain = normalizeDomain(fallbackUrl.hostname);
  let cookiePath = '/';
  let expiresAt: number | undefined;
  let secure = false;

  for (let i = 1; i < segments.length; i += 1) {
    const attr = segments[i];
    const attrEq = attr.indexOf('=');
    const key = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
    const val = attrEq === -1 ? '' : attr.slice(attrEq + 1).trim();

    if (key === 'domain' && val) {
      const candidate = normalizeDomain(val);
      // Reject cookies targeting unrelated domains per RFC 6265 §5.3.6.
      if (!domainMatches(fallbackUrl.hostname, candidate)) {
        return null;
      }
      domain = candidate;
    } else if (key === 'path' && val.startsWith('/')) {
      cookiePath = val;
    } else if (key === 'max-age') {
      const seconds = Number.parseInt(val, 10);
      if (Number.isFinite(seconds)) {
        expiresAt = Date.now() + seconds * 1000;
      }
    } else if (key === 'expires' && val && expiresAt === undefined) {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed)) {
        expiresAt = parsed;
      }
    } else if (key === 'secure') {
      secure = true;
    }
  }

  return { name, value, domain, path: cookiePath, expiresAt, secure };
}

function cookieKey(cookie: Pick<StoredCookie, 'domain' | 'path' | 'name'>): string {
  return `${normalizeDomain(cookie.domain)}\t${cookie.path || '/'}\t${cookie.name}`;
}

export class CookieJar {
  private cookies = new Map<string, StoredCookie>();

  setFromHeaders(url: string, headers: Headers): void {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      // Ignore malformed URLs when storing response cookies.
      return;
    }

    const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
    let lines: string[] = [];
    if (typeof withGetSetCookie.getSetCookie === 'function') {
      lines = withGetSetCookie.getSetCookie();
    } else {
      const combined = headers.get('set-cookie');
      if (combined) {
        lines = splitSetCookieHeader(combined);
      }
    }

    const now = Date.now();
    for (const line of lines) {
      const parsed = parseSetCookie(line, parsedUrl);
      if (!parsed) continue;
      const key = cookieKey(parsed);
      if (parsed.expiresAt !== undefined && parsed.expiresAt <= now) {
        this.cookies.delete(key);
      } else {
        this.cookies.set(key, parsed);
      }
    }
  }

  setCookies(list: StoredCookie[]): void {
    const now = Date.now();
    for (const cookie of list) {
      const normalized: StoredCookie = {
        ...cookie,
        domain: normalizeDomain(cookie.domain),
        path: cookie.path || '/',
      };
      const key = cookieKey(normalized);
      if (normalized.expiresAt !== undefined && normalized.expiresAt <= now) {
        this.cookies.delete(key);
      } else {
        this.cookies.set(key, normalized);
      }
    }
  }

  getCookieHeader(url: string): string {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      // Malformed URL receives no cookies.
      return '';
    }

    const now = Date.now();
    const isHttps = parsedUrl.protocol === 'https:';
    const matched: StoredCookie[] = [];

    for (const [key, cookie] of this.cookies.entries()) {
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
        this.cookies.delete(key);
        continue;
      }
      if (cookie.secure && !isHttps) continue;
      if (!domainMatches(parsedUrl.hostname, cookie.domain)) continue;
      if (!pathMatches(parsedUrl.pathname || '/', cookie.path)) continue;
      matched.push(cookie);
    }

    // More specific paths first per RFC 6265.
    matched.sort((a, b) => b.path.length - a.path.length);
    return matched.map((c) => `${c.name}=${c.value}`).join('; ');
  }

  clear(domain?: string): void {
    if (!domain) {
      this.cookies.clear();
      return;
    }
    for (const [key, cookie] of this.cookies.entries()) {
      if (domainMatches(cookie.domain, domain)) {
        this.cookies.delete(key);
      }
    }
  }

  size(): number {
    return this.cookies.size;
  }
}

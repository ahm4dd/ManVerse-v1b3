/**
 * Browser-safe provider registry & URL allowlist helpers.
 *
 * INVARIANT: This module MUST remain 100% browser-safe (zero Node builtins,
 * zero Zod schemas, zero server/scraper imports).
 */

export const Providers = {
  AsuraScans: 'AsuraScans',
  Toonily: 'Toonily',
  MangaGG: 'MangaGG',
  MangaFire: 'MangaFire',
} as const;

export type ProviderType = (typeof Providers)[keyof typeof Providers];

export type ProviderInfo = {
  id: ProviderType;
  label: string;
  shortLabel: string;
  apiSource: string;
  baseUrl: string;
  referer: string;
  allowedHosts: readonly string[];
  allowedImageHosts: readonly string[];
  allowedImageHostPatterns?: readonly RegExp[];
  seriesPathHints: readonly string[];
  experimental?: boolean;
};

export const ProviderMetadata: Record<ProviderType, ProviderInfo> = {
  [Providers.AsuraScans]: {
    id: Providers.AsuraScans,
    label: 'Asura Scans',
    shortLabel: 'Asura',
    apiSource: 'asura',
    baseUrl: 'https://asurascans.com/',
    referer: 'https://asurascans.com/',
    allowedHosts: ['asurascans.com', 'asuracomic.net'],
    allowedImageHosts: [
      'asurascans.com',
      'cdn.asurascans.com',
      'asuracomic.net',
      'gg.asuracomic.net',
      'storage.asuracomic.net',
    ],
    seriesPathHints: ['/comics/', '/series/'],
  },
  [Providers.Toonily]: {
    id: Providers.Toonily,
    label: 'Toonily',
    shortLabel: 'Toonily',
    apiSource: 'toonily',
    baseUrl: 'https://toonily.com/',
    referer: 'https://toonily.com/',
    allowedHosts: ['toonily.com'],
    allowedImageHosts: ['toonily.com', 'tnlycdn.com'],
    seriesPathHints: ['/serie/', '/webtoon/'],
  },
  [Providers.MangaGG]: {
    id: Providers.MangaGG,
    label: 'MangaGG',
    shortLabel: 'MangaGG',
    apiSource: 'mangagg',
    baseUrl: 'https://mangagg.com/',
    referer: 'https://mangagg.com/',
    allowedHosts: ['mangagg.com', 'mangagg.me'],
    allowedImageHosts: ['mangagg.com', 'mangagg.me'],
    seriesPathHints: ['/comic/'],
  },
  [Providers.MangaFire]: {
    id: Providers.MangaFire,
    label: 'MangaFire',
    shortLabel: 'MangaFire',
    apiSource: 'mangafire',
    baseUrl: 'https://mangafire.to/',
    referer: 'https://mangafire.to/',
    allowedHosts: ['mangafire.to'],
    allowedImageHosts: [
      'mangafire.to',
      'mfcdn.nl',
      'mfcdn.cc',
      'mfcdn1.xyz',
      'mfcdn2.xyz',
      'mfcdn3.xyz',
      'mfcdn4.xyz',
      'mfcdn5.xyz',
    ],
    allowedImageHostPatterns: [/(^|\.)mfcdn\d+\.xyz$/i],
    seriesPathHints: ['/title/', '/manga/'],
  },
};

export const ProviderList: ProviderInfo[] = Object.values(ProviderMetadata);
export const StableProviderList: ProviderInfo[] = ProviderList.filter(
  (provider) => !provider.experimental,
);
export const ExperimentalProviderList: ProviderInfo[] = ProviderList.filter(
  (provider) => provider.experimental,
);

export function getProviderMetadata(provider: ProviderType): ProviderInfo {
  return ProviderMetadata[provider];
}

export function isHostAllowed(
  hostname: string,
  allowlist: readonly string[],
  patterns?: readonly RegExp[],
): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, '');
  if (!normalized) return false;

  const exactOrSubdomain = allowlist.some((allowed) => {
    const target = allowed.toLowerCase().replace(/\.$/, '');
    return normalized === target || normalized.endsWith(`.${target}`);
  });
  if (exactOrSubdomain) return true;

  if (patterns && patterns.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  return false;
}

function isPrivateIpv4(host: string): boolean {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;

  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((octet) => octet < 0 || octet > 255)) return false;

  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const raw = hostname.toLowerCase().trim().replace(/\.$/, '');
  if (!raw) return true;

  // Strip IPv6 brackets if present (e.g. "[::1]").
  const host = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;

  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::' || host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '0:0:0:0:0:0:0:0') {
    return true;
  }
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (isPrivateIpv4(mapped)) return true;
    // Also catch hex form of mapped IPv4 (e.g. ::ffff:7f00:1) conservatively as internal.
    return /^[0-9a-f]+:[0-9a-f]+$/i.test(mapped);
  }
  // IPv6 link-local (fe80::/10) and ULA (fc00::/7)
  if (/^fe[89ab][0-9a-f]*:/i.test(host) || /^f[cd][0-9a-f]{2}:/i.test(host)) {
    return true;
  }

  return isPrivateIpv4(host);
}

function parseHttpsUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    if (isPrivateOrLoopbackHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    // Malformed URL strings are rejected as disallowed.
    return null;
  }
}

export function isAllowedProviderUrl(rawUrl: string, provider?: ProviderType): boolean {
  const parsed = parseHttpsUrl(rawUrl);
  if (!parsed) return false;

  const targets = provider ? [ProviderMetadata[provider]] : ProviderList;
  return targets.some((info) => isHostAllowed(parsed.hostname, info.allowedHosts));
}

export function isAllowedImageUrl(rawUrl: string, provider?: ProviderType): boolean {
  const parsed = parseHttpsUrl(rawUrl);
  if (!parsed) return false;

  const targets = provider ? [ProviderMetadata[provider]] : ProviderList;
  return targets.some((info) =>
    isHostAllowed(parsed.hostname, info.allowedImageHosts, info.allowedImageHostPatterns),
  );
}

export function detectProviderFromUrl(rawUrl: string): ProviderType | null {
  let hostname: string;
  try {
    const parsed = new URL(rawUrl);
    hostname = parsed.hostname;
  } catch {
    // Non-URL input cannot match a provider host.
    return null;
  }

  for (const info of ProviderList) {
    if (
      isHostAllowed(hostname, info.allowedHosts) ||
      isHostAllowed(hostname, info.allowedImageHosts, info.allowedImageHostPatterns)
    ) {
      return info.id;
    }
  }

  return null;
}

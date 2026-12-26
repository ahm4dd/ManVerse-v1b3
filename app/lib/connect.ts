import { anilistApi } from './anilist';
import { desktopApi } from './desktop';

const OPEN_EVENT = 'manverse:connect-anilist';
const LOGIN_PAIRING_EVENT = 'manverse:open-login-pairing';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

export function isNonLoopbackWebHost(): boolean {
  if (typeof window === 'undefined' || desktopApi.isAvailable) return false;
  const host = window.location.hostname;
  return Boolean(host) && !isLoopbackHost(host);
}

export function isOAuthLoopbackBlockedOnRemoteWeb(
  status: { configured?: boolean; redirectUri?: string | null } | null | undefined,
): boolean {
  if (!status?.configured) return false;
  if (!isNonLoopbackWebHost()) return false;
  const redirectUri = status.redirectUri?.trim();
  if (!redirectUri) return false;
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    return isLoopbackHost(parsed.hostname);
  } catch {
    return true;
  }
}

export function openConnectSheet(): void {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

export function onConnectSheetRequested(listener: () => void): () => void {
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
}

export function openLoginPairing(): void {
  window.dispatchEvent(new CustomEvent(LOGIN_PAIRING_EVENT));
}

export function onLoginPairingRequested(listener: () => void): () => void {
  window.addEventListener(LOGIN_PAIRING_EVENT, listener);
  return () => window.removeEventListener(LOGIN_PAIRING_EVENT, listener);
}

/**
 * The one way to start signing in. The desktop app must never send its own window to AniList:
 * an AniList error page there has no way back.
 */
export async function startAniListSignIn(): Promise<void> {
  if (desktopApi.isAvailable) {
    openConnectSheet();
    return;
  }
  try {
    const status = await anilistApi.getCredentialStatus();
    if (!status?.configured) {
      openConnectSheet();
      return;
    }
    if (isOAuthLoopbackBlockedOnRemoteWeb(status)) {
      openLoginPairing();
      return;
    }
    window.location.href = await anilistApi.getLoginUrl();
  } catch {
    // Not configured, or the API is unreachable: the sheet explains and fixes both.
    openConnectSheet();
  }
}

import { useEffect } from 'react';
import { anilistApi } from '../lib/anilist';
import {
  getApiUrl,
  getStoredToken,
  resolveDesktopApiUrl,
  setRuntimeApiUrl,
  setRuntimeInternalToken,
} from '../lib/api-client';
import { desktopApi, type LanAccessInfo } from '../lib/desktop';
import type { RefreshRedirectGuardOptions } from './useRedirectGuard';

export type DesktopBootstrapState = {
  apiUrl?: string | null;
  internalToken?: string | null;
  lanEnabled?: boolean;
  lanInfo?: LanAccessInfo | null;
};

type DesktopApiWithBootstrap = typeof desktopApi & {
  getBootstrapState?: () => Promise<DesktopBootstrapState | null>;
};

let inFlightBootstrap: Promise<DesktopBootstrapState | null> | null = null;
const inFlightAuthClaims = new Map<string, Promise<boolean>>();
const inFlightClaimErrors = new Map<string, string>();

function extractPairFromHash(hash: string): { pairCode: string | null; cleanedHash: string } {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return { pairCode: null, cleanedHash: hash };
  const hashParams = new URLSearchParams(raw);
  const pairCode = hashParams.get('pair')?.trim() || null;
  if (!pairCode) return { pairCode: null, cleanedHash: hash };
  hashParams.delete('pair');
  const nextRaw = hashParams.toString();
  return { pairCode, cleanedHash: nextRaw ? `#${nextRaw}` : '' };
}

/**
 * Fetches bundled desktop boot state once across simultaneous callers on mount,
 * returning null when `getBootstrapState` is unavailable (e.g. legacy bridge or tests).
 */
export async function readDesktopBootstrapState(): Promise<DesktopBootstrapState | null> {
  const getBootstrapState = (desktopApi as DesktopApiWithBootstrap).getBootstrapState;
  if (typeof getBootstrapState !== 'function') return null;
  if (!inFlightBootstrap) {
    inFlightBootstrap = getBootstrapState().finally(() => {
      inFlightBootstrap = null;
    });
  }
  return inFlightBootstrap;
}

type NotificationType = 'success' | 'error' | 'info' | 'warning';

type UseAuthBootstrapOptions = {
  setIsVerifying: (value: boolean) => void;
  initializeFromParams: (
    params: URLSearchParams,
    options?: { ignoreStored?: boolean },
  ) => void;
  logDesktop: (message: string, data?: Record<string, unknown>) => void;
  loadUser: () => void | Promise<void>;
  canManageRedirect: boolean;
  refreshRedirectGuard: (options?: RefreshRedirectGuardOptions) => Promise<unknown>;
  notify: (message: string, type?: NotificationType, duration?: number) => void;
};

export const useAuthBootstrap = ({
  setIsVerifying,
  initializeFromParams,
  logDesktop,
  loadUser,
  canManageRedirect,
  refreshRedirectGuard,
  notify,
}: UseAuthBootstrapOptions) => {
  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      if (desktopApi.isAvailable) {
        try {
          const boot = await readDesktopBootstrapState();
          if (cancelled) return;
          if (boot) {
            if (boot.apiUrl) setRuntimeApiUrl(resolveDesktopApiUrl(boot.apiUrl));
            if (boot.internalToken) setRuntimeInternalToken(boot.internalToken);
          } else {
            const [apiUrl, internalToken] = await Promise.all([
              desktopApi.getApiUrl(),
              desktopApi.getInternalToken(),
            ]);
            if (cancelled) return;
            if (apiUrl) setRuntimeApiUrl(resolveDesktopApiUrl(apiUrl));
            if (internalToken) setRuntimeInternalToken(internalToken);
          }
        } catch {
          // Ignore desktop bootstrap failures and fall back to defaults.
        }
      }

      const params = new URLSearchParams(window.location.search);
      const { pairCode: hashPair, cleanedHash } = extractPairFromHash(window.location.hash || '');
      const queryPair = params.get('pair')?.trim() || null;
      const pairCode = hashPair || queryPair;
      const code = params.get('code');
      const token = params.get('token');
      const authError = params.get('error');
      const forceRedirect = params.get('redirect');
      const storedToken = getStoredToken();
      const ignoreStoredNav =
        Boolean(pairCode || code || token || authError) || window.location.pathname !== '/';

      logDesktop('auth.init', {
        origin: window.location.origin,
        apiUrl: getApiUrl(),
        codeInUrl: Boolean(code),
        pairInUrl: Boolean(pairCode),
        tokenInUrl: Boolean(token),
        authError,
      });

      if (pairCode) {
        const claimKey = `pair:${pairCode}`;
        setIsVerifying(true);
        let claimPromise = inFlightAuthClaims.get(claimKey);
        if (!claimPromise) {
          claimPromise = (async () => {
            try {
              await anilistApi.claimDevicePairing(pairCode);
              return true;
            } catch (error) {
              inFlightClaimErrors.set(
                claimKey,
                error instanceof Error
                  ? error.message
                  : 'Pairing link expired or already used. Generate a new one on your host PC.',
              );
              return false;
            }
          })();
          inFlightAuthClaims.set(claimKey, claimPromise);
          void claimPromise.finally(() => {
            queueMicrotask(() => {
              if (inFlightAuthClaims.get(claimKey) === claimPromise) {
                inFlightAuthClaims.delete(claimKey);
              }
              inFlightClaimErrors.delete(claimKey);
            });
          });
        }

        const ok = await claimPromise;
        if (cancelled) return;

        params.delete('pair');
        initializeFromParams(params, { ignoreStored: true });
        if (hashPair) {
          window.history.replaceState(
            window.history.state,
            '',
            `${window.location.pathname}${window.location.search}${cleanedHash}`,
          );
        }

        if (ok) {
          await loadUser();
          setIsVerifying(false);
          notify('Connected to your AniList account.', 'success');
        } else {
          notify(
            inFlightClaimErrors.get(claimKey) ||
              'Pairing link expired or already used. Generate a new one on your host PC.',
            'error',
          );
          setIsVerifying(false);
        }
        void refreshRedirectGuard({ autoConfirm: true, suppressModal: !canManageRedirect });
        return;
      }

      if (code) {
        const claimKey = `code:${code}`;
        setIsVerifying(true);
        let claimPromise = inFlightAuthClaims.get(claimKey);
        if (!claimPromise) {
          claimPromise = (async () => {
            try {
              await anilistApi.exchangeAuthCode(code);
              return true;
            } catch (error) {
              inFlightClaimErrors.set(
                claimKey,
                error instanceof Error ? error.message : String(error),
              );
              return false;
            }
          })();
          inFlightAuthClaims.set(claimKey, claimPromise);
          void claimPromise.finally(() => {
            queueMicrotask(() => {
              if (inFlightAuthClaims.get(claimKey) === claimPromise) {
                inFlightAuthClaims.delete(claimKey);
              }
              inFlightClaimErrors.delete(claimKey);
            });
          });
        }

        const ok = await claimPromise;
        if (cancelled) return;

        params.delete('code');
        if (token) params.delete('token');
        if (authError) params.delete('error');
        if (forceRedirect) params.delete('redirect');
        initializeFromParams(params, { ignoreStored: ignoreStoredNav });

        if (ok) {
          logDesktop('auth.code.exchanged', { ok: true });
          await loadUser();
          setIsVerifying(false);
        } else {
          logDesktop('auth.code.failed', {
            message: inFlightClaimErrors.get(claimKey) || 'Exchange failed',
          });
          notify('AniList sign-in code expired or was invalid. Please try again.', 'error');
          setIsVerifying(false);
        }

        void refreshRedirectGuard(
          forceRedirect === 'confirm'
            ? { forceModal: true, reason: 'confirm', suppressModal: !canManageRedirect }
            : { autoConfirm: true, suppressModal: !canManageRedirect },
        );
        return;
      }

      if (!token && storedToken && storedToken !== anilistApi.token) {
        anilistApi.setToken(storedToken);
      }

      if (token) {
        setIsVerifying(true);
        anilistApi.setToken(token);
        logDesktop('auth.token.set', { source: 'url', tokenLength: token.length });
      }

      if (!token && !authError && desktopApi.isAvailable) {
        desktopApi
          .consumeAuthToken()
          .then((pendingToken) => {
            if (!pendingToken || cancelled) return;
            setIsVerifying(true);
            anilistApi.setToken(pendingToken);
            logDesktop('auth.token.set', { source: 'ipc', tokenLength: pendingToken.length });
            void loadUser();
          })
          .catch(() => {
            // Ignore missing pending IPC token.
          });
      }

      if (authError) {
        anilistApi.logout();
        const upper = authError.toUpperCase();
        const authMessage =
          upper === 'INVALID_CLIENT'
            ? 'AniList rejected this redirect URL. Update it to the LAN redirect URL in Settings → Self-hosting, then try again.'
            : upper === 'REDIRECT_MISMATCH'
              ? 'AniList redirect URL mismatch. Double-check the redirect URL in Settings and on the AniList app.'
              : 'AniList login failed. Check your redirect URL and try again.';
        notify(authMessage, 'error');
        logDesktop('auth.error', { error: authError });
        if (upper === 'INVALID_CLIENT' || upper === 'REDIRECT_MISMATCH') {
          void refreshRedirectGuard({ forceModal: true, reason: 'error' });
        }
      }

      if (token || authError) {
        params.delete('token');
        params.delete('error');
      }
      if (forceRedirect) {
        params.delete('redirect');
      }

      initializeFromParams(params, { ignoreStored: ignoreStoredNav });

      await loadUser();
      void refreshRedirectGuard(
        forceRedirect === 'confirm'
          ? { forceModal: true, reason: 'confirm', suppressModal: !canManageRedirect }
          : { autoConfirm: true, suppressModal: !canManageRedirect },
      );
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);
};

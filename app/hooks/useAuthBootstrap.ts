import { useEffect } from 'react';
import { anilistApi } from '../lib/anilist';
import { getApiUrl, getStoredToken } from '../lib/api-client';
import { initDesktopApiBridge, waitForApiReady } from '../lib/api-ready';
import { desktopApi, type BootstrapState, type LanAccessInfo } from '../lib/desktop';
import type { RefreshRedirectGuardOptions } from './useRedirectGuard';

export type DesktopBootstrapState = BootstrapState & {
  lanInfo?: LanAccessInfo | null;
};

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

function isThreeSegmentJwt(value: string): boolean {
  const parts = value.trim().split('.');
  return parts.length === 3 && parts.every((part) => part.length > 0);
}

function runSingleFlightClaim(
  claimKey: string,
  action: () => Promise<void>,
  fallbackError: string,
): Promise<{ ok: boolean; error?: string }> {
  let claimPromise = inFlightAuthClaims.get(claimKey);
  if (!claimPromise) {
    claimPromise = (async () => {
      try {
        await action();
        return true;
      } catch (error) {
        inFlightClaimErrors.set(
          claimKey,
          error instanceof Error ? error.message : fallbackError,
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
  return claimPromise.then((ok) => ({
    ok,
    error: ok ? undefined : inFlightClaimErrors.get(claimKey) ?? fallbackError,
  }));
}

/** Reads the desktop bootstrap state through the readiness bridge. */
export async function readDesktopBootstrapState(): Promise<DesktopBootstrapState | null> {
  return initDesktopApiBridge();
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

    const applyIncomingDesktopAuth = async (
      rawValue: string,
      source: 'boot' | 'ipc' | 'callback',
    ): Promise<boolean> => {
      const normalized = rawValue.trim();
      if (!normalized || cancelled) return false;
      setIsVerifying(true);
      if (isThreeSegmentJwt(normalized)) {
        anilistApi.setToken(normalized);
        logDesktop('auth.token.set', { source, tokenLength: normalized.length });
        return true;
      }
      const { ok, error } = await runSingleFlightClaim(
        `code:${normalized}`,
        () => anilistApi.exchangeAuthCode(normalized).then(() => undefined),
        'Exchange failed',
      );
      if (cancelled) return false;
      if (ok) {
        logDesktop('auth.code.exchanged', { source, ok: true });
        return true;
      }
      logDesktop('auth.code.failed', { source, message: error || 'Exchange failed' });
      notify('AniList sign-in code expired or was invalid. Please try again.', 'error');
      setIsVerifying(false);
      return false;
    };

    const unsubAuthCallback = desktopApi.isAvailable
      ? desktopApi.onAuthCallback?.((tokenOrCode) => {
          if (!tokenOrCode || cancelled) return;
          void (async () => {
            await initDesktopApiBridge();
            if (cancelled) return;
            await waitForApiReady();
            if (cancelled) return;
            const ok = await applyIncomingDesktopAuth(tokenOrCode, 'callback');
            if (cancelled) return;
            if (ok) {
              await loadUser();
              if (cancelled) return;
              setIsVerifying(false);
            }
            void refreshRedirectGuard({ autoConfirm: true, suppressModal: !canManageRedirect });
          })();
        })
      : undefined;

    const bootstrap = async () => {
      const boot = await initDesktopApiBridge();
      if (cancelled) return;
      await waitForApiReady();
      if (cancelled) return;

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
        setIsVerifying(true);
        const { ok, error } = await runSingleFlightClaim(
          `pair:${pairCode}`,
          () => anilistApi.claimDevicePairing(pairCode).then(() => undefined),
          'Pairing link expired or already used. Generate a new one on your host PC.',
        );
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
            error || 'Pairing link expired or already used. Generate a new one on your host PC.',
            'error',
          );
          setIsVerifying(false);
        }
        void refreshRedirectGuard({ autoConfirm: true, suppressModal: !canManageRedirect });
        return;
      }

      if (code) {
        setIsVerifying(true);
        const { ok, error } = await runSingleFlightClaim(
          `code:${code}`,
          () => anilistApi.exchangeAuthCode(code).then(() => undefined),
          'Exchange failed',
        );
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
          logDesktop('auth.code.failed', { message: error || 'Exchange failed' });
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
        if (boot) {
          const pendingAuth = boot.authToken?.trim() || null;
          if (pendingAuth) {
            boot.authToken = null;
            await applyIncomingDesktopAuth(pendingAuth, 'boot');
            if (cancelled) return;
          }
        } else {
          const pendingToken = await desktopApi.consumeAuthToken().catch(() => null);
          if (cancelled) return;
          if (pendingToken) {
            await applyIncomingDesktopAuth(pendingToken, 'ipc');
            if (cancelled) return;
          }
        }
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
      if (cancelled) return;
      void refreshRedirectGuard(
        forceRedirect === 'confirm'
          ? { forceModal: true, reason: 'confirm', suppressModal: !canManageRedirect }
          : { autoConfirm: true, suppressModal: !canManageRedirect },
      );
    };

    void bootstrap();
    return () => {
      cancelled = true;
      unsubAuthCallback?.();
    };
  }, []);
};

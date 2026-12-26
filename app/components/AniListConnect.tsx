import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, m, useReducedMotion } from 'framer-motion';
import { anilistApi } from '../lib/anilist';
import { apiRequest, getApiUrl, resolveDesktopApiUrl, setRuntimeApiUrl, setRuntimeInternalToken } from '../lib/api-client';
import { buildRedirectUri, confirmRedirectUri, getExpectedAniListRedirectUrl } from '../lib/anilist-redirect';
import {
  isLoopbackHost,
  isOAuthLoopbackBlockedOnRemoteWeb,
  openLoginPairing,
} from '../lib/connect';
import { desktopApi } from '../lib/desktop';
import { openExternal } from '../lib/external';
import { SPRING, getSheetMotion } from '../lib/motion';
import { CheckCircleIcon, XIcon } from './Icons';

const DEVELOPER_PAGE = 'https://anilist.co/settings/developer';
const POLL_MS = 1500;
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;

type Step = 'loading' | 'keys' | 'host-setup' | 'remote-pair' | 'ready' | 'waiting' | 'done';

const ERRORS: Record<string, string> = {
  INVALID_CLIENT: 'AniList did not accept your Client ID and Secret.',
  REDIRECT_MISMATCH: 'The redirect URL on AniList does not match the one below.',
  MISSING_CODE: 'The sign-in was not approved.',
};

interface AniListConnectProps {
  open: boolean;
  onClose: () => void;
  onSignedIn: () => void | Promise<void>;
  canManageCredentials?: boolean;
  onOpenPairing?: () => void;
  onCredentialsSaved?: () => void | Promise<void>;
}

const RedirectUrl: React.FC<{ value: string }> = ({ value }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      try {
        const el = document.createElement('textarea');
        el.value = value;
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      } catch {
        // Clipboard can be refused; the address stays selectable.
      }
    }
  };
  return (
    <div className="field flex items-center gap-2 pr-1.5">
      <code className="flex-1 min-w-0 select-all break-all text-[13px] text-gray-300">{value}</code>
      <button type="button" onClick={copy} className="btn btn-quiet h-8 px-3 text-xs shrink-0">
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
};

const AniListConnect: React.FC<AniListConnectProps> = ({
  open,
  onClose,
  onSignedIn,
  canManageCredentials,
  onOpenPairing,
  onCredentialsSaved,
}) => {
  const reducedMotion = useReducedMotion();
  const sheetMotion = getSheetMotion(Boolean(reducedMotion));
  const [step, setStep] = useState<Step>('loading');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [redirectUri, setRedirectUri] = useState(() => buildRedirectUri(getApiUrl()));
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const attempt = useRef<AbortController | null>(null);
  const authUrl = useRef<string | null>(null);
  const canManageHost =
    canManageCredentials ??
    (desktopApi.isAvailable ||
      (typeof window !== 'undefined' && isLoopbackHost(window.location.hostname)));

  const cancelAttempt = () => {
    attempt.current?.abort();
    attempt.current = null;
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStep('loading');
    setError(null);
    (async () => {
      const [status, settings, lanInfo] = await Promise.all([
        anilistApi.getCredentialStatus(),
        desktopApi.isAvailable ? desktopApi.getSettings().catch(() => null) : null,
        desktopApi.isAvailable ? desktopApi.getLanInfo().catch(() => null) : null,
      ]);
      if (cancelled) return;
      const expectedRedirectUri = getExpectedAniListRedirectUrl(lanInfo);
      setRedirectUri(
        lanInfo?.enabled ? expectedRedirectUri : (status?.redirectUri || expectedRedirectUri),
      );
      setClientId(settings?.anilistClientId ?? '');
      setClientSecret(settings?.anilistClientSecret ?? '');
      if (!status?.configured) {
        setStep(canManageHost ? 'keys' : 'host-setup');
        return;
      }
      if (isOAuthLoopbackBlockedOnRemoteWeb(status)) {
        setStep('remote-pair');
        return;
      }
      confirmRedirectUri(redirectUri);
      try {
        await onCredentialsSaved?.();
      } catch {
        // Ignore downstream refresh errors after credentials are persisted.
      }
      setStep('ready');
    })();
    return () => {
      cancelled = true;
      cancelAttempt();
    };
  }, [open, canManageHost]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const saveKeys = async (event: React.FormEvent) => {
    event.preventDefault();
    const id = clientId.trim();
    const secret = clientSecret.trim();
    if (!/^\d+$/.test(id)) {
      setError('The Client ID is the short number AniList shows, not the secret.');
      return;
    }
    if (!secret) {
      setError('Paste the Client Secret too.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (desktopApi.isAvailable) {
        // Restarts the local API with the new keys, so its address has to be read again.
        await desktopApi.updateSettings({
          anilistClientId: id,
          anilistClientSecret: secret,
          anilistRedirectUri: redirectUri,
        });
        const [apiUrl, token] = await Promise.all([
          desktopApi.getApiUrl(),
          desktopApi.getInternalToken(),
        ]);
        if (apiUrl) setRuntimeApiUrl(resolveDesktopApiUrl(apiUrl));
        if (token) setRuntimeInternalToken(token);
      } else {
        await apiRequest('/api/auth/anilist/credentials', {
          method: 'POST',
          skipAuth: true,
          body: JSON.stringify({ clientId: id, clientSecret: secret, redirectUri }),
        });
      }
      confirmRedirectUri(redirectUri);
      try {
        await onCredentialsSaved?.();
      } catch {
        // Ignore downstream refresh errors after credentials are persisted.
      }
      setStep('ready');
    } catch (saveError) {
      const status = (saveError as { status?: number } | null)?.status;
      if (status === 401 || status === 403) {
        setError(
          'Only the host PC can save AniList credentials. Configure them in the ManVerse desktop app or host environment.',
        );
      } else {
        setError('The keys could not be saved. Check that ManVerse is still running and try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const waitForBrowser = useCallback(
    async (ticket: string, signal: AbortSignal) => {
      const deadline = Date.now() + SIGN_IN_TIMEOUT_MS;
      while (!signal.aborted && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
        if (signal.aborted) return;
        const result = await anilistApi.pollSignIn(ticket, signal).catch(() => null);
        if (signal.aborted) return;
        if (!result || result.status === 'pending') continue;
        if (result.status === 'expired') break;
        if (!result.code) {
          setError(ERRORS[result.error ?? ''] ?? 'AniList could not sign you in.');
          confirmRedirectUri(redirectUri);
      try {
        await onCredentialsSaved?.();
      } catch {
        // Ignore downstream refresh errors after credentials are persisted.
      }
      setStep('ready');
          return;
        }
        await anilistApi.exchangeAuthCode(result.code);
        setStep('done');
        if (desktopApi.isAvailable) {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          await getCurrentWindow()
            .setFocus()
            .catch(() => {});
        }
        await onSignedIn();
        return;
      }
      if (!signal.aborted) {
        setError('The sign-in took too long. Start it again.');
        confirmRedirectUri(redirectUri);
      try {
        await onCredentialsSaved?.();
      } catch {
        // Ignore downstream refresh errors after credentials are persisted.
      }
      setStep('ready');
      }
    },
    [onSignedIn],
  );

  const signIn = async () => {
    cancelAttempt();
    setError(null);
    try {
      if (!desktopApi.isAvailable) {
        window.location.href = await anilistApi.getLoginUrl();
        return;
      }
      const controller = new AbortController();
      attempt.current = controller;
      const started = await anilistApi.startBrowserSignIn();
      if (controller.signal.aborted) return;
      authUrl.current = started.authUrl;
      setStep('waiting');
      await openExternal(started.authUrl);
      await waitForBrowser(started.ticket, controller.signal);
    } catch {
      setError('Sign-in could not start. Check that ManVerse is still running and try again.');
      confirmRedirectUri(redirectUri);
      try {
        await onCredentialsSaved?.();
      } catch {
        // Ignore downstream refresh errors after credentials are persisted.
      }
      setStep('ready');
    }
  };

  const editKeys = () => {
    cancelAttempt();
    setError(null);
    setStep(canManageHost ? 'keys' : 'host-setup');
  };

  const openPairingFlow = () => {
    onClose();
    if (onOpenPairing) {
      onOpenPairing();
    } else {
      openLoginPairing();
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
          <m.div
            className="absolute inset-0 scrim"
            onClick={onClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          />
          <m.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="connect-title"
            className="sheet relative w-full max-w-md max-h-[92dvh] overflow-y-auto p-7"
            {...sheetMotion}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="btn btn-quiet absolute right-4 top-4 h-9 w-9 p-0"
            >
              <XIcon className="w-4 h-4" />
            </button>

            <h2 id="connect-title" className="pr-10 text-2xl font-semibold tracking-tight text-white">
              {step === 'done' ? 'Connected' : 'Connect AniList'}
            </h2>

            <m.div
              key={step}
              initial={reducedMotion ? { opacity: 0 } : { opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              transition={SPRING.gentle}
              className="mt-4 space-y-4"
            >
              {step === 'loading' && <div className="h-40 skeleton" />}

              {step === 'keys' && (
                <form onSubmit={saveKeys} className="space-y-4">
                  <p className="text-sm leading-6 text-gray-400">
                    AniList asks each app for its own keys. This takes about a minute, once.
                  </p>
                  <ol className="space-y-3 text-sm text-gray-300">
                    <li className="space-y-2">
                      <p>1. Create a client on AniList, with any name.</p>
                      <button
                        type="button"
                        onClick={() => void openExternal(DEVELOPER_PAGE)}
                        className="btn btn-quiet w-full"
                      >
                        Open AniList developer page ↗
                      </button>
                    </li>
                    <li className="space-y-2">
                      <p>2. Set its Redirect URL to exactly this:</p>
                      <RedirectUrl value={redirectUri} />
                    </li>
                    <li className="space-y-2">
                      <p>3. Paste the two keys AniList shows you.</p>
                      <input
                        className="field w-full"
                        inputMode="numeric"
                        placeholder="Client ID"
                        aria-label="Client ID"
                        autoComplete="off"
                        value={clientId}
                        onChange={(event) => setClientId(event.target.value)}
                      />
                      <input
                        className="field w-full"
                        type="password"
                        placeholder="Client Secret"
                        aria-label="Client Secret"
                        autoComplete="off"
                        value={clientSecret}
                        onChange={(event) => setClientSecret(event.target.value)}
                      />
                    </li>
                  </ol>
                  {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
                  <button type="submit" disabled={saving} className="btn btn-primary w-full">
                    {saving ? 'Saving…' : 'Save and continue'}
                  </button>
                </form>
              )}

              {step === 'host-setup' && (
                <div className="space-y-4">
                  <p className="text-sm leading-6 text-gray-300">
                    AniList client credentials must be configured on the host PC before remote
                    devices can sign in.
                  </p>
                  <p className="text-sm leading-6 text-gray-400">
                    Open ManVerse on the host PC to add your AniList Client ID and Secret in
                    Settings, or set <code className="text-gray-200">ANILIST_CLIENT_ID</code> and{' '}
                    <code className="text-gray-200">ANILIST_CLIENT_SECRET</code> on the server.
                  </p>
                  <div className="space-y-2 pt-1">
                    <button type="button" onClick={openPairingFlow} className="btn btn-primary w-full">
                      Connect with pairing code
                    </button>
                    <button type="button" onClick={onClose} className="btn btn-quiet w-full">
                      Close
                    </button>
                  </div>
                </div>
              )}

              {step === 'remote-pair' && (
                <div className="space-y-4">
                  <p className="text-sm leading-6 text-gray-300">
                    Direct AniList sign-in from this browser would redirect back to the host PC’s
                    localhost address.
                  </p>
                  <p className="text-sm leading-6 text-gray-400">
                    Sign in on your host PC, generate a pairing code in Settings → Self-hosting →
                    LAN Access, and enter it here.
                  </p>
                  <div className="space-y-2 pt-1">
                    <button type="button" onClick={openPairingFlow} className="btn btn-primary w-full">
                      Connect with pairing code
                    </button>
                    <button type="button" onClick={onClose} className="btn btn-quiet w-full">
                      Close
                    </button>
                  </div>
                </div>
              )}

              {step === 'ready' && (
                <>
                  <p className="text-sm leading-6 text-gray-400">
                    Your browser opens AniList. Approve ManVerse there and you come straight back.
                  </p>
                  {error && (
                    <div className="space-y-2">
                      <p role="alert" className="text-sm text-red-300">{error}</p>
                      <p className="text-sm text-gray-400">The Redirect URL on AniList must be exactly:</p>
                      <RedirectUrl value={redirectUri} />
                    </div>
                  )}
                  <button type="button" onClick={signIn} className="btn btn-primary w-full">
                    Sign in with AniList ↗
                  </button>
                  {canManageHost && (
                    <button type="button" onClick={editKeys} className="btn btn-quiet w-full">
                      Change keys
                    </button>
                  )}
                </>
              )}

              {step === 'waiting' && (
                <>
                  <div className="flex items-center gap-3" role="status">
                    <span className="spinner" aria-hidden />
                    <p className="text-sm text-gray-300">Waiting for you to finish in the browser…</p>
                  </div>
                  <div className="card space-y-2 p-4">
                    <p className="text-sm font-medium text-white">
                      AniList shows “invalid_client”?
                    </p>
                    <p className="text-sm leading-6 text-gray-400">
                      The Client ID is wrong, or the Redirect URL on AniList is not exactly this one.
                    </p>
                    <RedirectUrl value={redirectUri} />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={editKeys} className="btn btn-quiet">
                      Change keys
                    </button>
                    <button
                      type="button"
                      onClick={() => authUrl.current && void openExternal(authUrl.current)}
                      className="btn btn-quiet"
                    >
                      Open page again
                    </button>
                  </div>
                </>
              )}

              {step === 'done' && (
                <>
                  <div className="flex items-center gap-3 text-gray-300">
                    <CheckCircleIcon className="w-6 h-6 text-primary" />
                    <p className="text-sm">Your library now stays in step with AniList.</p>
                  </div>
                  <button type="button" onClick={onClose} className="btn btn-primary w-full">
                    Done
                  </button>
                </>
              )}
            </m.div>
          </m.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default AniListConnect;

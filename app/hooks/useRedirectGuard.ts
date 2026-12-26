import { useEffect, useRef, useState } from 'react';
import { anilistApi } from '../lib/anilist';
import { resolveDesktopApiUrl, setRuntimeApiUrl, setRuntimeInternalToken } from '../lib/api-client';
import { useApiReady } from '../lib/api-ready';
import {
  confirmRedirectUri,
  getExpectedAniListRedirectUrl,
  getRedirectConfirmationState,
  normalizeRedirectUri,
  normalizeRedirectUriForCompare,
} from '../lib/anilist-redirect';
import { isNonLoopbackWebHost, isOAuthLoopbackBlockedOnRemoteWeb } from '../lib/connect';
import { desktopApi, type LanAccessInfo } from '../lib/desktop';

export type RedirectGuardState = {
  expectedRedirectUri: string;
  configuredRedirectUri: string | null;
  mismatch: boolean;
  reason: 'missing' | 'mismatch' | null;
  requiresConfirmation: boolean;
  blocked: boolean;
  source: 'env' | 'runtime' | 'none' | null;
};

export type RedirectModalReason = 'missing' | 'mismatch' | 'confirm' | 'error' | null;

export type RefreshRedirectGuardOptions = {
  lanInfo?: LanAccessInfo | null;
  forceModal?: boolean;
  reason?: RedirectModalReason;
  suppressModal?: boolean;
  autoConfirm?: boolean;
};

type NotificationType = 'success' | 'error' | 'info' | 'warning';

type UseRedirectGuardOptions = {
  canManageRedirect: boolean;
  notify: (message: string, type?: NotificationType, duration?: number) => void;
  onRestartRequired: (prompt: { title: string; description: string }) => void;
};

type SaveRedirectResult = {
  ok: boolean;
  message?: string;
};

type UseRedirectGuardResult = {
  redirectGuard: RedirectGuardState | null;
  showRedirectModal: boolean;
  redirectModalReason: RedirectModalReason;
  setShowRedirectModal: (open: boolean) => void;
  closeRedirectModal: () => void;
  refreshRedirectGuard: (options?: RefreshRedirectGuardOptions) => Promise<RedirectGuardState>;
  ensureRedirectReady: () => Promise<boolean>;
  handleConfirmRedirect: () => Promise<void>;
  handleSaveRedirectUri: (value: string) => Promise<SaveRedirectResult>;
  handleCredentialsSaved: () => Promise<void>;
  openRedirectFix: () => void;
};

export const useRedirectGuard = ({
  canManageRedirect,
  notify,
  onRestartRequired,
}: UseRedirectGuardOptions): UseRedirectGuardResult => {
  const apiReady = useApiReady();
  const [redirectGuard, setRedirectGuard] = useState<RedirectGuardState | null>(null);
  const [showRedirectModal, setShowRedirectModalState] = useState(false);
  const [redirectModalReason, setRedirectModalReason] = useState<RedirectModalReason>(null);
  const pendingRecheckRef = useRef(false);

  const setShowRedirectModal = (open: boolean) => {
    setShowRedirectModalState(open);
  };

  const closeRedirectModal = () => {
    setShowRedirectModalState(false);
    setRedirectModalReason(null);
  };

  const delay = (ms: number) =>
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, ms);
    });

  const waitForCredentialStatus = async (timeoutMs = 12000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const status = await anilistApi.getCredentialStatus();
      if (status) return status;
      await delay(400);
    }
    return null;
  };

  const refreshRedirectGuard = async (
    options?: RefreshRedirectGuardOptions,
  ): Promise<RedirectGuardState> => {
    let lanInfo = options?.lanInfo ?? null;
    if (!lanInfo && desktopApi.isAvailable) {
      try {
        lanInfo = await desktopApi.getLanInfo();
      } catch {
        lanInfo = null;
      }
    }
    const expectedRedirectUri = getExpectedAniListRedirectUrl(lanInfo);
    const status = await anilistApi.getCredentialStatus();
    if (!status) {
      const guard: RedirectGuardState = {
        expectedRedirectUri,
        configuredRedirectUri: null,
        mismatch: false,
        reason: null,
        requiresConfirmation: false,
        blocked: false,
        source: null,
      };
      setRedirectGuard(guard);
      pendingRecheckRef.current = true;
      if (options?.forceModal && options?.reason && canManageRedirect && !options?.suppressModal) {
        setRedirectModalReason(options.reason);
        setShowRedirectModalState(true);
      }
      return guard;
    }
    pendingRecheckRef.current = false;

    // Without keys there is no redirect to get wrong yet; the connect sheet sets both up.
    if (!status.configured) {
      const guard: RedirectGuardState = {
        expectedRedirectUri,
        configuredRedirectUri: null,
        mismatch: false,
        reason: null,
        requiresConfirmation: false,
        blocked: false,
        source: status.source ?? null,
      };
      setRedirectGuard(guard);
      return guard;
    }

    const configuredRedirectUri = normalizeRedirectUri(status.redirectUri);

    // Dynamic self-host callback works automatically on the backend when redirectUri is unset.
    if (!configuredRedirectUri) {
      const guard: RedirectGuardState = {
        expectedRedirectUri,
        configuredRedirectUri: null,
        mismatch: false,
        reason: null,
        requiresConfirmation: false,
        blocked: false,
        source: status.source ?? null,
      };
      setRedirectGuard(guard);
      return guard;
    }

    if (isNonLoopbackWebHost()) {
      const loopbackBlocked = isOAuthLoopbackBlockedOnRemoteWeb(status);
      const guard: RedirectGuardState = {
        expectedRedirectUri,
        configuredRedirectUri,
        mismatch: loopbackBlocked,
        reason: loopbackBlocked ? 'mismatch' : null,
        requiresConfirmation: false,
        blocked: loopbackBlocked,
        source: status.source ?? null,
      };
      setRedirectGuard(guard);
      return guard;
    }

    const configuredCompare = normalizeRedirectUriForCompare(configuredRedirectUri);
    const expectedNormalized = normalizeRedirectUriForCompare(expectedRedirectUri);
    // Allow an explicitly configured custom HTTPS/LAN redirect URL that matches the saved/confirmed override.
    const confirmation = getRedirectConfirmationState(expectedRedirectUri);
    const matchesConfirmedCustom = Boolean(
      configuredCompare &&
        confirmation.confirmedRedirectUri &&
        configuredCompare === confirmation.confirmedRedirectUri,
    );
    const mismatch =
      !configuredCompare || (configuredCompare !== expectedNormalized && !matchesConfirmedCustom);
    const reason: RedirectGuardState['reason'] = mismatch ? 'mismatch' : null;
    let requiresConfirmation = confirmation.requiresConfirmation && !matchesConfirmedCustom;
    let blocked = mismatch || requiresConfirmation;
    let guard: RedirectGuardState = {
      expectedRedirectUri,
      configuredRedirectUri,
      mismatch,
      reason,
      requiresConfirmation,
      blocked,
      source: status.source ?? null,
    };
    if (options?.autoConfirm && !mismatch) {
      confirmRedirectUri(configuredRedirectUri || expectedRedirectUri);
      const updatedConfirm = getRedirectConfirmationState(expectedRedirectUri);
      requiresConfirmation = updatedConfirm.requiresConfirmation && !matchesConfirmedCustom;
      blocked = mismatch || requiresConfirmation;
      guard = { ...guard, requiresConfirmation, blocked };
    }
    setRedirectGuard(guard);
    const forcedReason = options?.forceModal && options?.reason ? options.reason : null;
    const allowModal = canManageRedirect && !options?.suppressModal;
    if (allowModal && forcedReason) {
      setRedirectModalReason(forcedReason);
      setShowRedirectModalState(true);
    } else if (allowModal && blocked && (options?.forceModal || reason || requiresConfirmation)) {
      setRedirectModalReason(options?.reason ?? reason ?? (requiresConfirmation ? 'confirm' : null));
      setShowRedirectModalState(true);
    }
    return guard;
  };

  const ensureRedirectReady = async () => {
    const guard = await refreshRedirectGuard({ forceModal: true });
    return !guard.blocked;
  };

  const handleConfirmRedirect = async () => {
    if (!redirectGuard?.expectedRedirectUri) {
      closeRedirectModal();
      return;
    }

    confirmRedirectUri(redirectGuard.expectedRedirectUri);
    const expectedNormalized = normalizeRedirectUriForCompare(redirectGuard.expectedRedirectUri);
    const expectedForSave = normalizeRedirectUri(redirectGuard.expectedRedirectUri);
    const configuredNormalized = normalizeRedirectUriForCompare(redirectGuard.configuredRedirectUri || '');
    const didUpdate = desktopApi.isAvailable && expectedNormalized !== configuredNormalized;
    if (didUpdate) {
      try {
        await desktopApi.updateSetting('anilistRedirectUri', expectedForSave);
      } catch {
        // Ignore persistence errors.
      }
    }

    const status = await waitForCredentialStatus();
    const guard = await refreshRedirectGuard({ forceModal: false, autoConfirm: true });
    if (didUpdate) {
      onRestartRequired({
        title: 'Restart to apply AniList changes',
        description: status
          ? 'Redirect URL saved. Restart the app if login stays locked.'
          : 'ManVerse is restarting the local API to apply the new redirect URL. Restart the app if login stays locked.',
      });
    }
    if (guard.blocked) {
      setRedirectModalReason(guard.reason ?? 'confirm');
      setShowRedirectModalState(true);
      return;
    }
    closeRedirectModal();
  };

  const handleSaveRedirectUri = async (value: string): Promise<SaveRedirectResult> => {
    const normalized = normalizeRedirectUri(value);
    if (!normalized) {
      return { ok: false, message: 'Enter a redirect URL before saving.' };
    }
    if (!desktopApi.isAvailable) {
      return { ok: false, message: 'Open Settings to update the redirect URL.' };
    }
    try {
      await desktopApi.updateSetting('anilistRedirectUri', normalized);
      // Confirm the user's explicit custom redirect URI so login isn't locked back to 127.0.0.1.
      confirmRedirectUri(normalized);
    } catch {
      return { ok: false, message: 'Unable to save the redirect URL.' };
    }
    const status = await waitForCredentialStatus();
    const guard = await refreshRedirectGuard({ forceModal: false, autoConfirm: true });
    if (desktopApi.isAvailable) {
      onRestartRequired({
        title: 'Restart to apply AniList changes',
        description: status
          ? 'Redirect URL saved. Restart the app if login stays locked.'
          : 'ManVerse is restarting the local API to apply the new redirect URL. Restart the app if login stays locked.',
      });
    }
    if (guard.blocked) {
      return { ok: false, message: 'Redirect URL still mismatched. Update AniList and try again.' };
    }
    return { ok: true, message: 'Saved. Update AniList, then confirm below.' };
  };

  const handleCredentialsSaved = async () => {
    if (desktopApi.isAvailable) {
      try {
        const [apiUrl, internalToken] = await Promise.all([
          desktopApi.getApiUrl(),
          desktopApi.getInternalToken(),
        ]);
        if (apiUrl) setRuntimeApiUrl(resolveDesktopApiUrl(apiUrl));
        if (internalToken) setRuntimeInternalToken(internalToken);
      } catch {
        // Ignore IPC errors while refreshing runtime API URL.
      }
    }
    const status = await waitForCredentialStatus();
    const guard = await refreshRedirectGuard({
      forceModal: false,
      autoConfirm: true,
      suppressModal: true,
    });
    if (desktopApi.isAvailable && (!status || !status.configured || guard.blocked)) {
      onRestartRequired({
        title: 'Restart to apply AniList credentials',
        description: status
          ? 'AniList credentials were saved. Restart the app if login stays locked.'
          : 'ManVerse is restarting the local API to apply your AniList credentials. Restart the app if login stays locked.',
      });
    }
  };

  useEffect(() => {
    if (!apiReady || !pendingRecheckRef.current) return;
    pendingRecheckRef.current = false;
    void refreshRedirectGuard({ suppressModal: true });
  }, [apiReady]);

  const openRedirectFix = () => {
    if (!canManageRedirect) {
      notify('Only the host can update the AniList redirect URL.', 'warning');
      return;
    }
    const reason = redirectGuard?.requiresConfirmation
      ? 'confirm'
      : redirectGuard?.reason ?? 'error';
    setRedirectModalReason(reason);
    setShowRedirectModalState(true);
  };

  return {
    redirectGuard,
    showRedirectModal,
    redirectModalReason,
    setShowRedirectModal,
    closeRedirectModal,
    refreshRedirectGuard,
    ensureRedirectReady,
    handleConfirmRedirect,
    handleSaveRedirectUri,
    handleCredentialsSaved,
    openRedirectFix,
  };
};

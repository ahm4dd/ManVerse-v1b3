import { useCallback, useEffect, useRef, useState } from 'react';
import { anilistApi } from '../lib/anilist';

export interface AniListSessionUser {
  id?: number;
  name?: string;
  about?: string | null;
  bannerImage?: string | null;
  avatar?: {
    large?: string;
  };
}

type UseAniListSessionOptions = {
  syncIntervalMs?: number;
  paused?: boolean;
};

type UseAniListSessionResult = {
  user: AniListSessionUser | null;
  isVerifying: boolean;
  setIsVerifying: (value: boolean) => void;
  syncPending: number;
  syncLoading: boolean;
  loadUser: () => Promise<void>;
  refreshSyncStatus: () => Promise<void>;
  handleSyncNow: () => Promise<void>;
  clearSession: () => void;
};

export const useAniListSession = (
  options: UseAniListSessionOptions = {},
): UseAniListSessionResult => {
  const { syncIntervalMs = 60000, paused = false } = options;
  const [user, setUser] = useState<AniListSessionUser | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [syncPending, setSyncPending] = useState(0);
  const [syncLoading, setSyncLoading] = useState(false);
  const skipNextImmediatePollRef = useRef(false);

  const refreshSyncStatus = useCallback(async () => {
    if (!user) {
      setSyncPending(0);
      return;
    }

    let status = await anilistApi.getSyncStatus();
    // Retry changes that could not reach AniList earlier.
    if ((status.pending ?? 0) > 0) {
      await anilistApi.syncPending();
      status = await anilistApi.getSyncStatus();
    }
    setSyncPending(status.pending ?? 0);
  }, [user]);

  const loadUser = useCallback(async () => {
    try {
      const nextUser = await anilistApi.getCurrentUser();
      setUser(nextUser as AniListSessionUser | null);
      setIsVerifying(false);

      if (!nextUser) {
        setSyncPending(0);
        return;
      }

      try {
        skipNextImmediatePollRef.current = true;
        // Both ways: send what is waiting and bring in edits made on AniList.
        await anilistApi.syncPending();
        const status = await anilistApi.getSyncStatus();
        setSyncPending(status.pending ?? 0);
      } catch {
        // Ignore sync status fetch failures.
      }
    } catch {
      setUser(null);
      setSyncPending(0);
      setIsVerifying(false);
    }
  }, []);

  const handleSyncNow = useCallback(async () => {
    if (!user || syncLoading) return;

    setSyncLoading(true);
    try {
      await anilistApi.syncPending();
      await refreshSyncStatus();
    } finally {
      setSyncLoading(false);
    }
  }, [refreshSyncStatus, syncLoading, user]);

  const clearSession = useCallback(() => {
    setUser(null);
    setSyncPending(0);
    setSyncLoading(false);
    setIsVerifying(false);
  }, []);

  useEffect(() => {
    if (!user || paused) return;

    let timer: number | null = null;

    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshSyncStatus();
    };

    const startTimer = () => {
      if (timer !== null) return;
      timer = window.setInterval(tick, syncIntervalMs);
    };

    const stopTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopTimer();
      } else {
        tick();
        startTimer();
      }
    };

    if (skipNextImmediatePollRef.current) {
      skipNextImmediatePollRef.current = false;
    } else if (typeof document === 'undefined' || !document.hidden) {
      void refreshSyncStatus();
    }

    if (typeof document === 'undefined' || !document.hidden) {
      startTimer();
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      stopTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [paused, refreshSyncStatus, syncIntervalMs, user]);

  return {
    user,
    isVerifying,
    setIsVerifying,
    syncPending,
    syncLoading,
    loadUser,
    refreshSyncStatus,
    handleSyncNow,
    clearSession,
  };
};

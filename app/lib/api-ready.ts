import { useEffect, useSyncExternalStore } from 'react';
import { resolveDesktopApiUrl, setRuntimeApiUrl, setRuntimeInternalToken } from './api-client';
import { desktopApi, type ApiStatusPayload, type BootstrapState } from './desktop';
import { queryClient } from './query-client';

let readyState: boolean | null = null;
let initPromise: Promise<BootstrapState | null> | null = null;
let unsubApiStatus: (() => void) | null = null;
let bridgeGeneration = 0;
const listeners = new Set<() => void>();
const waiters = new Set<() => void>();

function isReady(): boolean {
  if (readyState !== null) return readyState;
  return !desktopApi.isAvailable;
}

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function resolveWaiters(): void {
  for (const resolve of waiters) {
    resolve();
  }
  waiters.clear();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Transitions desktop readiness to true and invalidates cached queries on false -> true. */
export function markApiReady(): void {
  const wasReady = isReady();
  readyState = true;
  resolveWaiters();
  if (!wasReady) {
    emitChange();
    void queryClient.invalidateQueries();
  }
}

/** Synchronously reflects whether the API is ready (always true immediately in web/jsdom). */
export function useApiReady(): boolean {
  const ready = useSyncExternalStore(subscribe, isReady, () => true);

  useEffect(() => {
    if (desktopApi.isAvailable) {
      void initDesktopApiBridge();
    }
  }, []);

  return ready;
}

/** Resolves once the API is ready to accept requests. */
export function waitForApiReady(): Promise<void> {
  if (isReady()) {
    return Promise.resolve();
  }
  void initDesktopApiBridge();
  if (isReady()) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    waiters.add(resolve);
  });
}

/** Subscribes to sidecar status events before reading desktop bootstrap state. */
export function initDesktopApiBridge(): Promise<BootstrapState | null> {
  if (!desktopApi.isAvailable) {
    readyState = true;
    resolveWaiters();
    return Promise.resolve(null);
  }
  if (initPromise) {
    return initPromise;
  }

  const gen = bridgeGeneration;
  const handleStatus = (payload: ApiStatusPayload) => {
    if (gen !== bridgeGeneration) return;
    if (payload?.state === 'ready') {
      if (typeof payload.port === 'number' && payload.port > 0) {
        setRuntimeApiUrl(`http://127.0.0.1:${payload.port}`);
      }
      markApiReady();
      return;
    }
    if (payload?.state === 'crashed' && isReady()) {
      readyState = false;
      emitChange();
    }
  };

  unsubApiStatus = desktopApi.onApiStatus(handleStatus);

  initPromise = (async () => {
    const boot =
      typeof desktopApi.getBootstrapState === 'function'
        ? await desktopApi.getBootstrapState().catch(() => null)
        : null;
    if (gen !== bridgeGeneration) return null;

    if (boot) {
      if (boot.apiUrl) setRuntimeApiUrl(resolveDesktopApiUrl(boot.apiUrl));
      if (boot.internalToken) setRuntimeInternalToken(boot.internalToken);
      if (boot.apiReady) {
        markApiReady();
      }
      return boot;
    }

    const [apiUrl, internalToken] = await Promise.all([
      desktopApi.getApiUrl().catch(() => null),
      desktopApi.getInternalToken().catch(() => null),
    ]);
    if (gen !== bridgeGeneration) return null;

    if (apiUrl) setRuntimeApiUrl(resolveDesktopApiUrl(apiUrl));
    if (internalToken) setRuntimeInternalToken(internalToken);

    if (
      typeof window !== 'undefined' &&
      'manverse' in window &&
      !('__TAURI_INTERNALS__' in window) &&
      apiUrl
    ) {
      markApiReady();
    }
    return null;
  })();

  return initPromise;
}

/** Resets readiness and desktop bridge subscriptions between unit tests. */
export function resetApiReadyForTests(options?: { ready?: boolean }): void {
  bridgeGeneration += 1;
  unsubApiStatus?.();
  unsubApiStatus = null;
  initPromise = null;
  readyState = options?.ready ?? null;
  waiters.clear();
  emitChange();
}

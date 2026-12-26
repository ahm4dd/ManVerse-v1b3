import { useSyncExternalStore } from 'react';

export type OpticsTier = 'full' | 'specular' | 'minimal';

const STORAGE_KEY = 'manverse_optics_tier';
const SLOW_FRAME_MS = 22;
const WINDOW_SAMPLES = 24;
const CONSECUTIVE_SLOW_WINDOWS = 2;

let currentTier: OpticsTier = 'specular';
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setTier(next: OpticsTier): void {
  if (currentTier === next) return;
  currentTier = next;
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.optics = next;
  }
  notify();
}

function readNavigatorConnection(): { saveData?: boolean } | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
}

function isChromiumEngine(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  // SVG backdrop-filter url(#...) refraction works reliably in Chromium/Edge/WebView2.
  // Exclude WebKitGTK, Safari, and Firefox where url() backdrop filters break blur or clip.
  const hasChromiumToken = /Chrome\/|Chromium\/|Edg\//.test(ua);
  const isExcluded = /Firefox\/|FxiOS\/|Version\/.*Safari\//.test(ua) && !hasChromiumToken;
  return hasChromiumToken && !isExcluded;
}

function isWebKitLinux(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isLinux = /Linux/i.test(ua) && !/Android/i.test(ua);
  return isLinux && /AppleWebKit\//.test(ua) && !isChromiumEngine();
}

function readOverride(): OpticsTier | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === 'full' || value === 'specular' || value === 'minimal') return value;
  } catch {
    // Ignore storage access errors in restricted webviews.
  }
  return null;
}

export function detectInitialOpticsTier(): OpticsTier {
  if (typeof window === 'undefined' || typeof CSS === 'undefined') return 'specular';

  const override = readOverride();
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const saveData = Boolean(readNavigatorConnection()?.saveData);

  if (reducedMotion || saveData) return 'minimal';
  if (override) return override;

  const supportsBackdrop =
    CSS.supports('backdrop-filter', 'blur(1px)') ||
    CSS.supports('-webkit-backdrop-filter', 'blur(1px)');
  if (!supportsBackdrop) return 'minimal';

  const finePointer = window.matchMedia?.('(pointer: fine)').matches ?? false;
  const supportsSvgBackdrop = CSS.supports('backdrop-filter', 'url(#liquid-refract)');

  if (finePointer && isChromiumEngine() && supportsSvgBackdrop) {
    return 'full';
  }

  return 'specular';
}

export function getOpticsTier(): OpticsTier {
  return currentTier;
}

export function subscribeOpticsTier(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOpticsTier(): OpticsTier {
  return useSyncExternalStore(subscribeOpticsTier, getOpticsTier, () => 'specular');
}

function stepDownTier(): void {
  if (currentTier === 'full') setTier('specular');
  else if (currentTier === 'specular') setTier('minimal');
}

/**
 * Initializes `data-optics` on `<html>`, listens for reduced-motion changes, and runs
 * an idle-aware frame-time governor that only samples during active user interaction.
 * Two consecutive slow windows (>22ms avg) automatically step down one tier.
 */
export function initOpticsGovernor(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  currentTier = detectInitialOpticsTier();
  document.documentElement.dataset.optics = currentTier;
  if (isWebKitLinux()) {
    document.documentElement.dataset.webkitLinux = 'true';
  } else {
    delete document.documentElement.dataset.webkitLinux;
  }
  notify();

  const reducedQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const onReducedChange = () => {
    if (reducedQuery?.matches) {
      setTier('minimal');
    } else {
      setTier(detectInitialOpticsTier());
    }
  };
  reducedQuery?.addEventListener?.('change', onReducedChange);

  const isCoarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  if (isCoarsePointer) {
    return () => {
      reducedQuery?.removeEventListener?.('change', onReducedChange);
    };
  }

  let rafId = 0;
  let idleTimer = 0;
  let lastTimestamp = 0;
  let active = false;
  let samples: number[] = [];
  let slowWindows = 0;
  let disposed = false;

  const stopSampling = () => {
    active = false;
    lastTimestamp = 0;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (idleTimer) {
      window.clearTimeout(idleTimer);
      idleTimer = 0;
    }
  };

  const tick = (now: number) => {
    if (disposed || !active || document.hidden || currentTier === 'minimal') {
      stopSampling();
      return;
    }

    if (lastTimestamp > 0) {
      const dt = now - lastTimestamp;
      // Ignore tab switches / OS pauses (>120ms single gap).
      if (dt > 2 && dt < 120) {
        samples.push(dt);
        if (samples.length >= WINDOW_SAMPLES) {
          const avg = samples.reduce((sum, val) => sum + val, 0) / samples.length;
          samples = [];
          if (avg > SLOW_FRAME_MS) {
            slowWindows += 1;
            if (slowWindows >= CONSECUTIVE_SLOW_WINDOWS) {
              slowWindows = 0;
              stepDownTier();
            }
          } else {
            slowWindows = 0;
          }
        }
      }
    }
    lastTimestamp = now;
    rafId = requestAnimationFrame(tick);
  };

  const bumpActivity = () => {
    if (disposed || document.hidden || currentTier === 'minimal') return;
    if (!active) {
      active = true;
      lastTimestamp = 0;
      samples = [];
      rafId = requestAnimationFrame(tick);
    }
    if (idleTimer) window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(stopSampling, 1200);
  };

  const onVisibilityChange = () => {
    if (document.hidden) stopSampling();
  };

  window.addEventListener('scroll', bumpActivity, { passive: true, capture: true });
  window.addEventListener('wheel', bumpActivity, { passive: true });
  window.addEventListener('pointermove', bumpActivity, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    disposed = true;
    stopSampling();
    reducedQuery?.removeEventListener?.('change', onReducedChange);
    window.removeEventListener('scroll', bumpActivity, { capture: true });
    window.removeEventListener('wheel', bumpActivity);
    window.removeEventListener('pointermove', bumpActivity);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

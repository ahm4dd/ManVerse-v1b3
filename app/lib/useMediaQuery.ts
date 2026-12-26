import { useCallback, useSyncExternalStore } from 'react';

type MediaEntry = {
  media: MediaQueryList;
  listeners: Set<() => void>;
  handler: () => void;
};

const mediaRegistry = new Map<string, MediaEntry>();

function getMediaEntry(query: string): MediaEntry | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  const existing = mediaRegistry.get(query);
  if (existing) return existing;

  const media = window.matchMedia(query);
  const listeners = new Set<() => void>();
  const handler = () => {
    listeners.forEach((listener) => listener());
  };

  if (media.addEventListener) {
    media.addEventListener('change', handler);
  } else {
    media.addListener(handler);
  }

  const entry: MediaEntry = { media, listeners, handler };
  mediaRegistry.set(query, entry);
  return entry;
}

export const useMediaQuery = (query: string, fallback = false) => {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const entry = getMediaEntry(query);
      if (!entry) return () => {};
      entry.listeners.add(onStoreChange);
      return () => {
        entry.listeners.delete(onStoreChange);
        if (entry.listeners.size === 0) {
          if (entry.media.removeEventListener) {
            entry.media.removeEventListener('change', entry.handler);
          } else {
            entry.media.removeListener(entry.handler);
          }
          mediaRegistry.delete(query);
        }
      };
    },
    [query],
  );

  const getSnapshot = useCallback(() => {
    const entry = getMediaEntry(query);
    return entry ? entry.media.matches : fallback;
  }, [query, fallback]);

  const getServerSnapshot = useCallback(() => fallback, [fallback]);

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
};

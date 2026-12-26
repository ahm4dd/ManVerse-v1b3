import { useSyncExternalStore } from 'react';
import { desktopApi, type NotifierEvent } from '../lib/desktop';

let unreadState = false;
let initialized = false;
let unlistenEvents: (() => void) | null = null;
const subscribers = new Set<() => void>();

function setUnread(next: boolean): void {
  if (unreadState === next) return;
  unreadState = next;
  for (const listener of subscribers) {
    listener();
  }
}

function applyEvents(events: NotifierEvent[]): void {
  setUnread(events.some((event) => !event.read));
}

function ensureSubscribed(): void {
  if (initialized || !desktopApi.isAvailable) return;
  initialized = true;
  desktopApi
    .getNotifierEvents()
    .then(applyEvents)
    .catch(() => setUnread(false));
  unlistenEvents = desktopApi.onNotifierEvents(applyEvents);
}

function subscribe(listener: () => void): () => void {
  subscribers.add(listener);
  ensureSubscribed();
  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0) {
      unlistenEvents?.();
      unlistenEvents = null;
      initialized = false;
    }
  };
}

function getSnapshot(): boolean {
  return unreadState;
}

/** Whether the desktop notifier has found chapters the user has not seen yet. */
export function useUnreadChapters(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

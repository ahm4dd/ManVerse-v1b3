import { useEffect, useState } from 'react';
import { api } from './api';
import type { ScraperLogHealth, ScraperQueueSnapshot } from '../types';

type ScraperStatusState = {
  health: ScraperLogHealth | null;
  queue: ScraperQueueSnapshot | null;
};

export const useScraperStatus = (enabled: boolean, intervalMs = 15000): ScraperStatusState => {
  const [health, setHealth] = useState<ScraperLogHealth | null>(null);
  const [queue, setQueue] = useState<ScraperQueueSnapshot | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let activeController: AbortController | null = null;
    let timer: number | null = null;

    const abortActive = () => {
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
    };

    const load = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      abortActive();
      const controller = new AbortController();
      activeController = controller;
      try {
        const [healthData, queueData] = await Promise.all([
          api.getScraperHealth({ signal: controller.signal }),
          api.getScraperQueueSnapshot({ signal: controller.signal }),
        ]);
        if (cancelled || controller.signal.aborted) return;
        setHealth(healthData);
        setQueue(queueData);
      } catch {
        // Ignore polling errors / aborts; next visible tick retries.
      } finally {
        if (activeController === controller) {
          activeController = null;
        }
      }
    };

    const startTimer = () => {
      if (timer !== null) return;
      timer = window.setInterval(() => {
        void load();
      }, intervalMs);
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
        abortActive();
      } else {
        void load();
        startTimer();
      }
    };

    if (typeof document === 'undefined' || !document.hidden) {
      void load();
      startTimer();
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      cancelled = true;
      stopTimer();
      abortActive();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [enabled, intervalMs]);

  return { health, queue };
};

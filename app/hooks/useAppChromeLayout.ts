import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { desktopApi } from '../lib/desktop';
import type { View } from '../lib/navigation';

type UseAppChromeLayoutOptions = {
  currentView: View;
  isPhoneLayout?: boolean;
};

type UseAppChromeLayoutResult = {
  isDesktop: boolean;
  navRef: RefObject<HTMLElement | null>;
};

export const useAppChromeLayout = ({
  currentView,
}: UseAppChromeLayoutOptions): UseAppChromeLayoutResult => {
  const isDesktop = useMemo(
    () =>
      desktopApi.isAvailable &&
      !(typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac')),
    [],
  );

  const navRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.desktop = isDesktop ? 'true' : 'false';
  }, [isDesktop]);

  // Write --nav-height directly to the root element so header resizes never re-render AppContent.
  const hasNav = currentView !== 'reader';
  useLayoutEffect(() => {
    const node = navRef.current;
    if (!node) return;
    let frame = 0;
    let lastHeight = -1;
    const measure = () => {
      const next = node.getBoundingClientRect().height || 0;
      if (Math.abs(lastHeight - next) < 1) return;
      lastHeight = next;
      document.documentElement.style.setProperty('--nav-height', `${next}px`);
    };
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => {
        cancelAnimationFrame(frame);
        window.removeEventListener('resize', update);
      };
    }
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [hasNav]);

  useEffect(() => {
    if (isDesktop) return;
    if (typeof window === 'undefined') return;
    if (typeof CSS !== 'undefined' && CSS.supports('height: 100dvh')) return;
    const setAppHeight = () => {
      const viewport = window.visualViewport;
      const height = viewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty('--app-height', `${height}px`);
    };
    setAppHeight();
    window.addEventListener('resize', setAppHeight);
    window.visualViewport?.addEventListener('resize', setAppHeight);
    return () => {
      window.removeEventListener('resize', setAppHeight);
      window.visualViewport?.removeEventListener('resize', setAppHeight);
    };
  }, [isDesktop]);

  return {
    isDesktop,
    navRef,
  };
};

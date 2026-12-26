import React, { useCallback, useEffect, useRef } from 'react';
import { getOpticsTier } from '../lib/optics';
import { onPageScroll, pageScroll } from '../lib/scroller';

interface TopNavProps {
  navRef: React.RefObject<HTMLElement | null>;
  isDesktop: boolean;
  isPhoneLayout?: boolean;
  /** Let the bar slide away while reading down a phone page. Off while something in it is open. */
  tuckAway?: boolean;
  /** Changes with the page, which always starts with the bar in view. */
  pageKey?: string;
  children: React.ReactNode;
}

const TopNav: React.FC<TopNavProps> = ({ navRef, isDesktop, tuckAway = false, pageKey, children }) => {
  const barRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef(0);
  const pendingRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  useEffect(() => {
    const header = navRef.current;
    if (!header) return;
    const show = (visible: boolean) => {
      header.dataset.tucked = String(!visible);
    };
    show(true);
    if (!tuckAway) return;
    let last = pageScroll();
    let travelled = 0;
    return onPageScroll(() => {
      const top = pageScroll();
      const moved = top - last;
      last = top;
      if (top < 72) {
        travelled = 0;
        show(true);
        return;
      }
      // A jump is the page being put back where it was, not someone scrolling.
      if (Math.abs(moved) > 600) return;
      travelled = Math.sign(moved) === Math.sign(travelled) ? travelled + moved : moved;
      if (travelled > 16) show(false);
      else if (travelled < -20) show(true);
    });
  }, [navRef, tuckAway, pageKey]);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || getOpticsTier() === 'minimal') return;
    if (rafRef.current) return;
    const node = barRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    pendingRef.current = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const point = pendingRef.current;
      const target = barRef.current;
      if (!point || !target) return;
      target.style.setProperty('--glass-px', `${point.x.toFixed(1)}px`);
      target.style.setProperty('--glass-py', `${point.y.toFixed(1)}px`);
    });
  }, []);

  const handlePointerLeave = useCallback(() => {
    const target = barRef.current;
    if (!target) return;
    target.style.setProperty('--glass-px', '50%');
    target.style.setProperty('--glass-py', '0%');
  }, []);

  return (
    <header
      ref={navRef as React.RefObject<HTMLElement>}
      className={`top-nav-shell z-[60] px-2 pt-2 sm:px-4 sm:pt-3 ${
        isDesktop ? 'absolute inset-x-0 top-0' : 'fixed top-0 left-0 right-0'
      }`}
      style={
        isDesktop
          ? undefined
          : {
              paddingTop: 'max(var(--safe-top), 0.5rem)',
              paddingLeft: 'max(var(--safe-left), 0.5rem)',
              paddingRight: 'max(var(--safe-right), 0.5rem)',
            }
      }
    >
      <div
        ref={barRef}
        className="bar relative mx-auto max-w-[1600px]"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        {/* The glass sits beside the content, so menus inside can still blur the page. */}
        <div
          aria-hidden
          className="glass-surface glass-refract glass-rim absolute inset-0 rounded-[20px]"
        />
        <div className="relative px-3 sm:px-4">{children}</div>
      </div>
    </header>
  );
};

export default TopNav;

import React, { useEffect, useState } from 'react';
import { AnimatePresence, m, useReducedMotion } from 'framer-motion';
import { ChevronUp } from './Icons';
import { onPageScroll, pageScroll, scrollPageTo } from '../lib/scroller';
import { getFloatingButtonMotion } from '../lib/motion';
import type { View } from '../lib/navigation';

interface ScrollToTopButtonProps {
  isPhoneLayout: boolean;
  currentView: View;
}

/** Phone-only scroll-to-top button that updates local state only on threshold crossings. */
const ScrollToTopButton: React.FC<ScrollToTopButtonProps> = React.memo(
  ({ isPhoneLayout, currentView }) => {
    const [visible, setVisible] = useState(false);
    const prefersReducedMotion = useReducedMotion();
    const scrollTopMotion = getFloatingButtonMotion(Boolean(prefersReducedMotion));

    useEffect(() => {
      if (!isPhoneLayout) {
        setVisible(false);
        return;
      }

      let rafId = 0;
      const check = () => {
        const navHeight =
          Number.parseFloat(document.documentElement.style.getPropertyValue('--nav-height')) || 0;
        const threshold = currentView === 'reader' ? 200 : Math.max(navHeight - 24, 120);
        const next = pageScroll() > threshold;
        setVisible((prev) => (prev === next ? prev : next));
      };

      const handleScroll = () => {
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          check();
        });
      };

      check();
      const unsubscribe = onPageScroll(handleScroll);
      return () => {
        if (rafId) cancelAnimationFrame(rafId);
        unsubscribe();
      };
    }, [isPhoneLayout, currentView]);

    return (
      <AnimatePresence>
        {visible && (
          <m.button
            type="button"
            onClick={() => scrollPageTo(0, 'smooth')}
            className={`dock-glass to-top fixed text-white ${currentView === 'reader' ? 'z-[45]' : 'z-[57]'}`}
            style={{
              bottom: `calc(var(--safe-bottom) + var(--dock-space) + 1rem)`,
              right: 'calc(var(--safe-right) + 1rem)',
            }}
            aria-label="Scroll to top"
            title="Scroll to top"
            initial={scrollTopMotion.initial}
            animate={scrollTopMotion.animate}
            exit={scrollTopMotion.exit}
            transition={scrollTopMotion.transition}
            whileHover={scrollTopMotion.whileHover}
            whileTap={scrollTopMotion.whileTap}
          >
            <ChevronUp className="mx-auto h-5 w-5" />
          </m.button>
        )}
      </AnimatePresence>
    );
  },
);

ScrollToTopButton.displayName = 'ScrollToTopButton';

export default ScrollToTopButton;

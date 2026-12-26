import React, { useEffect, useRef, useState } from 'react';
import {
  AnimatePresence,
  animate,
  m,
  useMotionValue,
  useReducedMotion,
  useTransform,
  useVelocity,
} from 'framer-motion';
import { ChevronLeft, ClockIcon, CompassIcon, HomeIcon, LibraryIcon } from './Icons';
import { backLabel } from './NavBack';
import type { View } from '../lib/navigation';

const TABS = [
  { view: 'home', label: 'Home', icon: HomeIcon },
  { view: 'recommendations', label: 'For you', icon: CompassIcon },
  { view: 'recent-reads', label: 'History', icon: ClockIcon },
  { view: 'library', label: 'Library', icon: LibraryIcon },
] as const;

export type DockView = (typeof TABS)[number]['view'];

const SPRING = { type: 'spring', stiffness: 480, damping: 34, mass: 0.78 } as const;

/** How far a finger moves before it is sliding along the dock rather than tapping. */
const SLIDE = 8;

interface PhoneDockProps {
  currentView: View;
  previousView: View | null;
  isDesktop: boolean;
  onSelect: (view: DockView) => void;
  /** Null when there is nowhere to go back to. */
  onBack: (() => void) | null;
}

/**
 * The phone's navigation, where a thumb already is. Tap a page, or press and slide: the
 * lens stays under the finger and letting go opens the page it is on. Back grows out of
 * the dock whenever there is a page to return to.
 */
const PhoneDock: React.FC<PhoneDockProps> = ({ currentView, previousView, isDesktop, onSelect, onBack }) => {
  const reducedMotion = useReducedMotion();
  const active = TABS.findIndex((tab) => tab.view === currentView);
  const track = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; sliding: boolean } | null>(null);
  const justSlid = useRef(false);
  const [under, setUnder] = useState<number | null>(null);

  // Position in tabs, so the lens is right at any width. Speed stretches it like a drop.
  const position = useMotionValue(Math.max(active, 0));
  const speed = useVelocity(position);
  const x = useTransform(position, (value) => `${value * 100}%`);
  const scaleX = useTransform(speed, (value) => (reducedMotion ? 1 : 1 + Math.min(Math.abs(value) * 0.022, 0.32)));
  const scaleY = useTransform(speed, (value) => (reducedMotion ? 1 : 1 - Math.min(Math.abs(value) * 0.011, 0.16)));

  const settle = (index: number) => {
    if (index < 0) return;
    if (reducedMotion) position.set(index);
    else animate(position, index, SPRING);
  };

  useEffect(() => settle(active), [active]);

  const placeAt = (clientX: number) => {
    const box = track.current!.getBoundingClientRect();
    const place = ((clientX - box.left) / box.width) * TABS.length - 0.5;
    return Math.min(TABS.length - 1, Math.max(0, place));
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const state = press.current;
    if (!state) return;
    if (!state.sliding) {
      if (Math.abs(event.clientX - state.x) < SLIDE) return;
      state.sliding = true;
      track.current?.setPointerCapture?.(event.pointerId);
    }
    const place = placeAt(event.clientX);
    position.stop();
    position.set(place);
    setUnder(Math.round(place));
  };

  const onPointerEnd = (event: React.PointerEvent) => {
    const slid = press.current?.sliding;
    press.current = null;
    if (!slid) return;
    setUnder(null);
    justSlid.current = true;
    window.setTimeout(() => {
      justSlid.current = false;
    }, 0);
    const index = event.type === 'pointerup' ? Math.round(placeAt(event.clientX)) : active;
    settle(index);
    if (index >= 0 && index !== active) onSelect(TABS[index].view);
  };

  const lit = under ?? active;
  return (
    <m.div
      className={`phone-dock z-[58] md:hidden ${isDesktop ? 'absolute' : 'fixed'}`}
      initial={reducedMotion ? { opacity: 0 } : { y: 96 }}
      animate={reducedMotion ? { opacity: 1 } : { y: 0 }}
      exit={reducedMotion ? { opacity: 0 } : { y: 140 }}
      transition={SPRING}
    >
      <AnimatePresence initial={false}>
        {onBack && (
          <m.div
            key="back"
            className="flex-none origin-right"
            initial={{ width: 0, marginRight: 0, scale: 0.5, opacity: 0 }}
            animate={{ width: 92, marginRight: 8, scale: 1, opacity: 1 }}
            exit={{ width: 0, marginRight: 0, scale: 0.5, opacity: 0 }}
            transition={reducedMotion ? { duration: 0 } : SPRING}
          >
            <button type="button" onClick={onBack} aria-label={backLabel(previousView)} className="dock-glass dock-back">
              <ChevronLeft className="-ml-1 h-6 w-6" />
              Back
            </button>
          </m.div>
        )}
      </AnimatePresence>

      <nav aria-label="Pages" className="dock-glass min-w-0 flex-1 p-1">
        <div
          ref={track}
          className="relative grid h-full touch-none select-none grid-cols-4"
          onPointerDown={(event) => {
            if (event.button === 0) press.current = { x: event.clientX, sliding: false };
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onClickCapture={(event) => {
            if (justSlid.current) event.stopPropagation();
          }}
        >
          <m.span
            aria-hidden
            className="dock-lens"
            style={{ x, scaleX, scaleY }}
            initial={false}
            animate={{ opacity: lit < 0 ? 0 : 1 }}
            transition={{ duration: 0.16 }}
          />
          {TABS.map(({ view, label, icon: Icon }, index) => (
            <button
              key={view}
              type="button"
              aria-current={index === active ? 'page' : undefined}
              data-lit={index === lit}
              onClick={() => onSelect(view)}
              className="dock-tab"
            >
              <Icon className="h-[22px] w-[22px]" />
              {label}
            </button>
          ))}
        </div>
      </nav>
    </m.div>
  );
};

export default PhoneDock;

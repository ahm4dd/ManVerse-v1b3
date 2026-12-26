import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from './Icons';
import { dragScroll, glideTo } from '../lib/glide';

interface ShelfProps {
  title: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  /** Called when the reader scrolls close to the end, to load more. */
  onNearEnd?: () => void;
  className?: string;
}

/** The scroll position that puts the closest card against the left edge. */
const nearestStart = (left: number, node: HTMLElement) =>
  [...node.children].reduce((best, child) => {
    const at = (child as HTMLElement).offsetLeft - (node.firstElementChild as HTMLElement).offsetLeft;
    return Math.abs(at - left) < Math.abs(best - left) ? at : best;
  }, 0);

/**
 * A horizontal row that scrolls like any native scroller: trackpad, horizontal wheel,
 * Shift + wheel, touch and keyboard all work. Dragging with a mouse and the arrow
 * buttons are extras on top, never the only way through.
 */
const Shelf: React.FC<ShelfProps> = ({ title, action, children, onNearEnd, className = '' }) => {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const nearEnd = useRef(onNearEnd);
  nearEnd.current = onNearEnd;
  const drag = useMemo(() => dragScroll(nearestStart), []);

  const measureFrame = useRef(0);

  const measure = useCallback(() => {
    const node = scroller.current;
    if (!node) return;
    const start = node.scrollLeft <= 2;
    const end = node.scrollLeft + node.clientWidth >= node.scrollWidth - 2;
    setEdges((previous) => (previous.start === start && previous.end === end ? previous : { start, end }));
    if (node.scrollWidth - node.scrollLeft - node.clientWidth < node.clientWidth) nearEnd.current?.();
  }, []);

  const scheduleMeasure = useCallback(() => {
    if (measureFrame.current) return;
    measureFrame.current = requestAnimationFrame(() => {
      measureFrame.current = 0;
      measure();
    });
  }, [measure]);

  useEffect(() => {
    measure();
    const node = scroller.current;
    if (!node || typeof ResizeObserver === 'undefined') {
      return () => {
        cancelAnimationFrame(measureFrame.current);
        measureFrame.current = 0;
      };
    }
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(measureFrame.current);
      measureFrame.current = 0;
    };
  }, [measure, scheduleMeasure]);

  const page = (direction: 1 | -1) => {
    const node = scroller.current;
    if (node) glideTo(node, nearestStart(node.scrollLeft + direction * node.clientWidth * 0.85, node));
  };

  const arrow = 'btn h-8 min-h-0 w-8 p-0 text-gray-400 hover:bg-white/10 hover:text-white disabled:opacity-25';
  const scrollable = !(edges.start && edges.end);

  return (
    <section className={className}>
      <div className="mb-4 flex items-end justify-between gap-3">
        <h2 className="title min-w-0 text-[1.7rem]">{title}</h2>
        <div className="flex flex-none items-center gap-1">
          {action}
          {scrollable && (
            <>
              <button type="button" aria-label="Scroll back" disabled={edges.start} onClick={() => page(-1)} className={arrow}>
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button type="button" aria-label="Scroll forward" disabled={edges.end} onClick={() => page(1)} className={arrow}>
                <ChevronRight className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>

      <div ref={scroller} className="shelf" onScroll={scheduleMeasure} {...drag}>
        {children}
      </div>
    </section>
  );
};

export default Shelf;

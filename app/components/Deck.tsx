import React, { useEffect, useMemo, useRef, useState } from 'react';
import { applyCoverAtmosphere, clearCoverAtmosphere } from '../lib/cover-atmosphere';
import { rememberCover } from '../lib/cover-travel';
import { dragScroll, glideTo } from '../lib/glide';

export interface DeckItem {
  id: string;
  title: string;
  cover: string;
  detail: string;
  action: string;
  onAct: () => void;
  onOpen: () => void;
}

export interface DeckPile {
  name: string;
  items: DeckItem[];
}

const slotOf = (node: HTMLElement) => (node.firstElementChild as HTMLElement | null)?.offsetWidth || 1;
const nearestSlot = (left: number, node: HTMLElement) => Math.round(left / slotOf(node)) * slotOf(node);

/**
 * A pile of covers you push through. The one in front stands at full size with its name
 * beside it; the scroll position alone decides where every cover is.
 */
const Deck: React.FC<{ piles: DeckPile[]; aside?: React.ReactNode }> = ({ piles, aside }) => {
  const track = useRef<HTMLUListElement>(null);
  const slotWidthRef = useRef<number>(1);
  const [chosen, setChosen] = useState(0);
  const [front, setFront] = useState(0);
  const drag = useMemo(() => dragScroll(nearestSlot), []);

  const pile = piles[Math.min(chosen, piles.length - 1)];
  const itemCount = pile?.items.length ?? 0;
  const at = itemCount > 0 ? Math.min(front, itemCount - 1) : 0;
  const current = itemCount > 0 ? pile.items[at] : null;

  // Cache slot width via ResizeObserver so scroll events never force synchronous layout.
  useEffect(() => {
    const node = track.current;
    if (!node) return;
    const measure = () => {
      slotWidthRef.current = slotOf(node);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure, { passive: true });
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [pile?.name, itemCount]);

  // Gently bleed the front cover's muted tint into the top-edge atmosphere wash.
  const activeCover = current?.cover ?? null;
  useEffect(() => {
    if (activeCover) applyCoverAtmosphere(activeCover);
    else clearCoverAtmosphere();
  }, [activeCover]);

  useEffect(() => () => clearCoverAtmosphere(), []);

  if (!pile?.items.length || !current) return null;

  const show = (index: number) => {
    const node = track.current;
    if (node) glideTo(node, index * slotWidthRef.current);
  };

  return (
    <section aria-label={pile.name}>
      <div className="mb-5 flex items-end justify-between gap-4">
        <div className="flex min-w-0 gap-6">
          {piles.map((option, index) => (
            <button
              key={option.name}
              type="button"
              aria-pressed={option === pile}
              onClick={() => {
                setChosen(index);
                setFront(0);
                if (track.current) track.current.scrollLeft = 0;
              }}
              className={`title text-[1.7rem] transition-colors ${option === pile ? '' : '!text-gray-500 hover:!text-gray-300'}`}
            >
              {option.name}
            </button>
          ))}
        </div>
        {aside}
      </div>

      <div className="relative">
        <ul
          key={pile.name}
          ref={track}
          className="deck"
          onScroll={(event) => {
            const next = Math.round(event.currentTarget.scrollLeft / (slotWidthRef.current || 1));
            setFront((prev) => (prev === next ? prev : next));
          }}
          onKeyDown={(event) => {
            const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
            if (!step) return;
            event.preventDefault();
            show(Math.max(0, Math.min(at + step, pile.items.length - 1)));
          }}
          {...drag}
        >
          {pile.items.map((item, index) => (
            <li key={item.id}>
              <button
                type="button"
                className="deck-cover book overflow-hidden"
                aria-label={index === at ? `${item.action}: ${item.title}` : `Show ${item.title}`}
                aria-current={index === at}
                onClick={() => {
                  if (index !== at) return show(index);
                  rememberCover(item.id, { title: item.title, image: item.cover });
                  item.onOpen();
                }}
              >
                <img
                  src={item.cover}
                  alt=""
                  data-cover={item.id}
                  draggable={false}
                  decoding="async"
                  loading={index < 10 ? 'eager' : 'lazy'}
                />
              </button>
            </li>
          ))}
        </ul>

        {/* Stands in the space above the waiting covers. */}
        <div className="pointer-events-none absolute right-0 top-0 flex h-[calc(var(--big)*0.51)] items-start justify-between gap-6 [--big:clamp(168px,20vw,256px)] [left:calc(var(--big)+28px)]">
          <div key={current.id} className="deck-copy min-w-0">
            <h3 className="title line-clamp-2 text-[clamp(1.5rem,3.1vw,2.6rem)]">{current.title}</h3>
            <p className="mt-2 truncate text-[0.9375rem] text-gray-400">{current.detail}</p>
          </div>
          <button type="button" onClick={current.onAct} className="btn btn-primary pointer-events-auto hidden flex-none sm:inline-flex">
            {current.action}
          </button>
        </div>
      </div>
      <button type="button" onClick={current.onAct} className="btn btn-primary mt-4 w-full sm:hidden">
        {current.action}
      </button>
    </section>
  );
};

export default Deck;

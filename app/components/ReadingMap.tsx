import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dayKey } from '../lib/dates';
import type { DayActivity } from '../lib/library-analytics';
import { useMediaQuery } from '../lib/useMediaQuery';

export interface MapRow {
  key: string;
  image: string;
  title: string;
  detail: string;
  seriesId?: string;
}

interface ReadingMapProps {
  days: Map<string, DayActivity>;
  /** The day shown until the pointer picks another. */
  latest: string;
  activeDays: number;
  readOn: (day: string) => MapRow[];
  onOpen: (seriesId: string) => void;
}

const WEEKS = 53;
const GAP = 3;
const LABELS = 22;
const LEVELS = [0, 0.3, 0.52, 0.76, 1];
/** Weeks a phone shows at once, so that each day is wide enough to touch. */
const PHONE_WEEKS = 12;
/** How long a day takes to sink back once the pointer has moved on, in ms. */
const SINK = 110;

/**
 * A year of reading, drawn on one canvas and played like keys: the day under the pointer
 * rises at once, the ones it has crossed sink back behind it, and nothing else moves. The
 * line above always names the raised day. Phones show some weeks at a touchable size, over
 * a strip of the whole year that moves them.
 */
const ReadingMap: React.FC<ReadingMapProps> = ({ days, latest, activeDays, readOn, onOpen }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const motion = useRef({
    raised: new Float32Array(WEEKS * 7),
    under: -1,
    /** The first week drawn, on its way to the one asked for. */
    first: 0,
    at: null as { x: number; y: number } | null,
    frame: 0,
    last: 0,
  });
  const strip = useRef<HTMLDivElement>(null);
  const pointer = useRef('mouse');
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const onPhone = useMediaQuery('(max-width: 767px)');
  const shownWeeks = onPhone ? PHONE_WEEKS : WEEKS;
  const [chosenWeek, setChosenWeek] = useState(WEEKS - PHONE_WEEKS);
  const firstWeek = onPhone ? chosenWeek : 0;
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);

  const calendar = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today);
    start.setDate(start.getDate() - ((today.getDay() + 6) % 7) - (WEEKS - 1) * 7);
    return Array.from({ length: WEEKS * 7 }, (_, index) => {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
      return { date, key: dayKey(date), future: date > today };
    });
  }, []);

  const monthLabels = useMemo(() => {
    const labels: Array<{ week: number; text: string }> = [];
    for (let week = 1; week < WEEKS; week += 1) {
      const month = calendar[week * 7].date.getMonth();
      if (month !== calendar[(week - 1) * 7].date.getMonth() && week < WEEKS - 1) {
        labels.push({
          week,
          text: calendar[week * 7].date.toLocaleDateString(undefined, { month: 'short' }),
        });
      }
    }
    return labels;
  }, [calendar]);

  const themeTokensRef = useRef({
    empty: 'rgb(255 255 255 / 0.075)',
    ground: 'rgb(12 12 16 / 1)',
    full: LEVELS.map((level) => `rgb(242 184 128 / ${level})`),
    textFaint: 'rgb(156 151 145 / 1)',
    textMain: 'rgb(243 240 235 / 1)',
    fontFamily: 'system-ui, sans-serif',
  });

  const refreshThemeTokens = useCallback(() => {
    const node = canvas.current;
    if (!node) return;
    const theme = getComputedStyle(node);
    const colour = (name: string, alpha = 1) => `rgb(${theme.getPropertyValue(name)} / ${alpha})`;
    themeTokensRef.current = {
      empty: colour('--c-text-main', 0.075),
      ground: colour('--c-background'),
      full: LEVELS.map((level) => colour('--c-primary', level)),
      textFaint: colour('--c-text-faint'),
      textMain: colour('--c-text-main'),
      fontFamily: theme.fontFamily,
    };
  }, []);

  const levels = useMemo(() => {
    // Shade against a high day rather than the highest, so one binge does not wash out the rest.
    const counts = [...days.values()].map((day) => day.count).filter(Boolean).sort((a, b) => a - b);
    const peak = counts[Math.floor(counts.length * 0.9)] ?? 1;
    return calendar.map(({ key }) => {
      const count = days.get(key)?.count ?? 0;
      return count ? Math.min(4, Math.max(1, Math.ceil((count / peak) * 4))) : 0;
    });
  }, [calendar, days]);

  const shown = hovered ?? pinned ?? latest;
  const paint = useRef({ levels, pinned, shownWeeks, firstWeek, reducedMotion });
  paint.current = { levels, pinned, shownWeeks, firstWeek, reducedMotion };

  const cellSize = () => {
    const weeks = paint.current.shownWeeks;
    return ((canvas.current?.clientWidth ?? 0) - GAP * (weeks - 1)) / weeks;
  };

  const draw = useCallback(() => {
    const node = canvas.current;
    const ink = node?.getContext('2d');
    if (!node || !ink) return;
    const width = node.clientWidth;
    const height = node.clientHeight;
    // Pages stay mounted while hidden, where the canvas has no size.
    if (!width) return;
    const ratio = window.devicePixelRatio || 1;
    if (node.width !== Math.round(width * ratio) || node.height !== Math.round(height * ratio)) {
      node.width = Math.round(width * ratio);
      node.height = Math.round(height * ratio);
    }
    const { empty, full, ground, textFaint, textMain, fontFamily } = themeTokensRef.current;
    const { levels: shades, pinned: pin, shownWeeks: weeks } = paint.current;
    const { raised, under, first } = motion.current;
    const cell = cellSize();
    const pitch = cell + GAP;

    ink.setTransform(ratio, 0, 0, ratio, 0, 0);
    ink.clearRect(0, 0, width, height);
    ink.fillStyle = textFaint;
    ink.font = `500 12px ${fontFamily}`;
    ink.textBaseline = 'top';
    for (const label of monthLabels) {
      const x = (label.week - first) * pitch;
      if (x > -30 && x < width - 24) ink.fillText(label.text, x, 0);
    }

    const square = (index: number) => {
      const lift = raised[index];
      const size = cell * (1 + 0.42 * lift);
      const cx = (Math.floor(index / 7) - first) * pitch + cell / 2;
      const cy = LABELS + (index % 7) * pitch + cell / 2;
      ink.beginPath();
      ink.roundRect(cx - size / 2, cy - size / 2, size, size, size * 0.2);
      if (lift > 0) {
        // Solid underneath, so a raised day covers its neighbours instead of mixing with them.
        ink.fillStyle = ground;
        ink.fill();
      }
      ink.fillStyle = shades[index] ? full[shades[index]] : empty;
      ink.fill();
      if (index === under || calendar[index].key === pin) {
        ink.lineWidth = 2;
        ink.strokeStyle = textMain;
        ink.stroke();
      }
    };

    const from = Math.max(0, Math.floor(first) * 7);
    const to = Math.min(calendar.length, Math.ceil(first + weeks) * 7);
    const above: number[] = [];
    for (let index = from; index < to; index += 1) {
      if (calendar[index].future) continue;
      if (raised[index] > 0 || calendar[index].key === pin) above.push(index);
      else square(index);
    }
    above.sort((a, b) => raised[a] - raised[b]).forEach(square);
  }, [calendar, monthLabels]);

  const schedule = useCallback(() => {
    const state = motion.current;
    if (state.frame) return;
    state.last = performance.now();
    const step = (now: number) => {
      const elapsed = Math.min(40, Math.max(1, now - state.last));
      state.last = now;
      const { firstWeek: goal, reducedMotion: still } = paint.current;
      let moving = false;
      const sink = still ? 0 : Math.exp(-elapsed / SINK);
      for (let index = 0; index < state.raised.length; index += 1) {
        if (index === state.under || !state.raised[index]) continue;
        const next = state.raised[index] * sink;
        state.raised[index] = next < 0.02 ? 0 : next;
        if (state.raised[index]) moving = true;
      }
      const left = goal - state.first;
      if (still || Math.abs(left) < 0.01) state.first = goal;
      else {
        state.first += left * (1 - Math.exp(-elapsed / 70));
        moving = true;
      }
      draw();
      state.frame = moving ? requestAnimationFrame(step) : 0;
    };
    state.frame = requestAnimationFrame(step);
  }, [draw]);

  useEffect(() => {
    schedule();
  }, [schedule, levels, pinned, firstWeek]);

  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    motion.current.first = paint.current.firstWeek;
    refreshThemeTokens();
    const theme = new MutationObserver(() => {
      refreshThemeTokens();
      schedule();
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    theme.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    const fit = () => {
      if (!node.clientWidth) return;
      node.style.height = `${Math.ceil(LABELS + 7 * (cellSize() + GAP) + 8)}px`;
      schedule();
    };
    const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    fit();
    size?.observe(node);
    const state = motion.current;
    return () => {
      theme.disconnect();
      size?.disconnect();
      cancelAnimationFrame(state.frame);
      state.frame = 0;
    };
  }, [schedule, refreshThemeTokens, onPhone]);

  /** The day at a point of the canvas, or -1. */
  const indexAt = (x: number, y: number) => {
    const pitch = cellSize() + GAP;
    const week = Math.floor((x + GAP / 2) / pitch);
    const row = Math.floor((y - LABELS + GAP / 2) / pitch);
    if (week < 0 || week >= shownWeeks || row < 0 || row > 6) return -1;
    const index = (firstWeek + week) * 7 + row;
    return calendar[index] && !calendar[index].future ? index : -1;
  };

  const raise = (index: number) => {
    const state = motion.current;
    state.under = index;
    if (index >= 0) state.raised[index] = 1;
    setHovered(index >= 0 ? calendar[index].key : null);
    schedule();
  };

  const point = (event: React.PointerEvent) => {
    pointer.current = event.pointerType;
    const box = canvas.current!.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const state = motion.current;
    // A quick finger skips days between two events. They were crossed all the same.
    if (state.at && !reducedMotion) {
      const { x: fromX, y: fromY } = state.at;
      const steps = Math.ceil(Math.hypot(x - fromX, y - fromY) / (cellSize() / 2));
      for (let step = 1; step < steps; step += 1) {
        const crossed = indexAt(fromX + ((x - fromX) * step) / steps, fromY + ((y - fromY) * step) / steps);
        if (crossed >= 0) state.raised[crossed] = Math.max(state.raised[crossed], 0.35 + (0.5 * step) / steps);
      }
    }
    state.at = { x, y };
    const index = indexAt(x, y);
    // Off the edge of the days, a finger still sliding keeps the last one it was on.
    if (index < 0 && event.pointerType !== 'mouse') return;
    if (index !== state.under) raise(index);
  };

  const leave = () => {
    motion.current.at = null;
    raise(-1);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setPinned(shown);
      return;
    }
    if (!step) return;
    event.preventDefault();
    const next = calendar.findIndex((day) => day.key === shown) + step;
    if (next < 0 || next >= calendar.length || calendar[next].future) return;
    const week = Math.floor(next / 7);
    if (week < firstWeek) setChosenWeek(week);
    else if (week >= firstWeek + shownWeeks) setChosenWeek(week - shownWeeks + 1);
    raise(next);
  };

  const showWeeksFrom = (week: number) =>
    setChosenWeek(Math.min(WEEKS - PHONE_WEEKS, Math.max(0, Math.round(week))));

  const dragStrip = (event: React.PointerEvent) => {
    if (!event.buttons) return;
    const box = strip.current!.getBoundingClientRect();
    showWeeksFrom(((event.clientX - box.left) / box.width) * WEEKS - PHONE_WEEKS / 2);
  };

  const weekTotals = useMemo(() => {
    const totals = Array.from({ length: WEEKS }, (_, week) =>
      calendar.slice(week * 7, week * 7 + 7).reduce((sum, { key }) => sum + (days.get(key)?.count ?? 0), 0),
    );
    const peak = Math.max(1, ...totals);
    // The square root keeps quiet weeks visible beside a binge.
    return totals.map((total) => Math.sqrt(total / peak));
  }, [calendar, days]);

  const weekDay = (week: number, day: number) =>
    calendar[week * 7 + day].date.toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

  const rows = useMemo(() => readOn(shown), [readOn, shown]);
  const count = days.get(shown)?.count ?? 0;
  const date = new Date(`${shown}T12:00:00`);
  const said = count ? `${count} ${count === 1 ? 'chapter' : 'chapters'}` : 'Nothing read';

  return (
    <section aria-label="Reading map">
      <div className="flex flex-col gap-4 md:h-[92px] md:flex-row md:items-start md:gap-8 md:overflow-hidden">
        <div className="md:w-[13.5rem] md:flex-none">
          <p className="figure whitespace-nowrap text-[2.75rem]">
            {date.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}
          </p>
          <p className="mt-2 text-sm text-gray-400" aria-live="polite">
            <span className="text-white">{said}</span>, {date.toLocaleDateString(undefined, { weekday: 'long' })}
          </p>
        </div>
        <ul className="-mx-4 flex h-[84px] min-w-0 gap-5 overflow-x-auto overflow-y-hidden px-4 scrollbar-hide md:mx-0 md:h-auto md:flex-1 md:gap-6 md:overflow-visible md:px-0">
          {rows.slice(0, onPhone ? 12 : 4).map((row) => (
            <li key={row.key} className="w-52 min-w-0 flex-none">
              <button
                type="button"
                disabled={!row.seriesId}
                onClick={() => row.seriesId && onOpen(row.seriesId)}
                className="flex w-full items-center gap-3 text-left"
              >
                {row.image ? (
                  <img src={row.image} alt="" className="book h-[84px] w-14 flex-none object-cover" />
                ) : (
                  <span className="book h-[84px] w-14 flex-none" />
                )}
                <span className="min-w-0">
                  <span className="line-clamp-2 text-sm font-semibold leading-snug text-white">{row.title}</span>
                  <span className="mt-0.5 line-clamp-2 text-xs text-gray-400">{row.detail}</span>
                </span>
              </button>
            </li>
          ))}
          {rows.length === 0 && count > 0 && (
            <li className="text-sm text-gray-500">AniList recorded this without saying which series.</li>
          )}
        </ul>
      </div>

      <canvas
        ref={canvas}
        role="application"
        tabIndex={0}
        aria-label="Reading activity over the last year. Arrow keys move between days, Enter keeps one."
        className="mt-5 block w-full cursor-pointer touch-pan-y select-none outline-offset-8"
        onPointerMove={(event) => {
          if (event.pointerType === 'mouse' || event.buttons) point(event);
        }}
        onPointerDown={point}
        onPointerUp={(event) => {
          // Lifting a finger keeps the day, so its series can be read and opened.
          if (event.pointerType !== 'mouse' && hovered) setPinned(hovered);
        }}
        onPointerLeave={leave}
        onPointerCancel={leave}
        onBlur={leave}
        onKeyDown={onKeyDown}
        onClick={() => {
          if (pointer.current !== 'mouse' || !hovered) return;
          setPinned(hovered === pinned ? null : hovered);
        }}
      />

      {onPhone && (
        <div
          ref={strip}
          role="slider"
          tabIndex={0}
          aria-label="Weeks shown"
          aria-valuemin={0}
          aria-valuemax={WEEKS - PHONE_WEEKS}
          aria-valuenow={firstWeek}
          aria-valuetext={`${weekDay(firstWeek, 0)} to ${weekDay(firstWeek + PHONE_WEEKS - 1, 6)}`}
          className="relative mb-4 mt-2 flex h-12 touch-pan-y select-none items-end gap-px py-1.5"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            dragStrip(event);
          }}
          onPointerMove={dragStrip}
          onKeyDown={(event) => {
            const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -PHONE_WEEKS, PageUp: PHONE_WEEKS }[event.key];
            if (!step) return;
            event.preventDefault();
            showWeeksFrom(firstWeek + step);
          }}
        >
          <span
            aria-hidden
            className="absolute inset-y-0 rounded-xl border-2 border-white/70 bg-white/[0.07]"
            style={{ left: `${(firstWeek / WEEKS) * 100}%`, width: `${(PHONE_WEEKS / WEEKS) * 100}%` }}
          />
          {weekTotals.map((height, week) => (
            <span
              key={week}
              aria-hidden
              className={`min-w-0 flex-1 rounded-sm ${height ? 'bg-primary' : 'bg-white/20'}`}
              style={{ height: `${Math.max(6, height * 100)}%` }}
            />
          ))}
        </div>
      )}

      {!onPhone && pinned && readOn(pinned).length > 4 && (
        <ul className="mb-4 grid max-h-72 gap-x-8 gap-y-3 overflow-y-auto sm:grid-cols-2 xl:grid-cols-4">
          {readOn(pinned).map((row) => (
            <li key={row.key} className="min-w-0 text-sm">
              <button type="button" onClick={() => row.seriesId && onOpen(row.seriesId)} className="block w-full truncate text-left text-white hover:text-primary">
                {row.title}
              </button>
              <span className="block truncate text-xs text-gray-500">{row.detail}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm text-gray-500">
        {activeDays} {activeDays === 1 ? 'day' : 'days'} with reading in the last year.{' '}
        {pinned ? (
          <button type="button" onClick={() => setPinned(null)} className="text-gray-300 underline underline-offset-4 hover:text-white">
            Show the latest day
          </button>
        ) : (
          onPhone ? 'Slide across the days to look back.' : 'Press a day to keep it.'
        )}
      </p>
    </section>
  );
};

export default ReadingMap;

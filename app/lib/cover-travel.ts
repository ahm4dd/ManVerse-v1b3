import { flushSync } from 'react-dom';

interface KnownCover {
  title: string;
  image: string;
}

const known = new Map<string, KnownCover>();

/** Notes what a series looks like, so its page can show the cover before its data arrives. */
export function rememberCover(id: string, cover: KnownCover): void {
  known.delete(id);
  known.set(id, cover);
  if (known.size > 200) known.delete(known.keys().next().value!);
}

export const knownCover = (id: string): KnownCover | undefined => known.get(id);

const covers = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-cover="${CSS.escape(id)}"]`)];

const onScreen = (node: HTMLElement | undefined): node is HTMLElement => {
  if (!node) return false;
  const box = node.getBoundingClientRect();
  return box.width > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
};

// A series can be on screen twice, say in a grid and in a list beside it. The cover that
// was pressed is the one that leaves, and the one to come back to.
let pressed: { id: string; index: number } | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener(
    'click',
    (event) => {
      const node = (event.target as Element | null)?.closest?.('button, a, li')?.querySelector<HTMLElement>('[data-cover]');
      const id = node?.dataset.cover;
      if (node && id) pressed = { id, index: covers(id).indexOf(node) };
    },
    true,
  );
}

const coverFor = (id: string): HTMLElement | null => {
  const all = covers(id);
  const own = pressed?.id === id ? all[pressed.index] : undefined;
  return onScreen(own) ? own : (all.find(onScreen) ?? null);
};

// WebKitGTK leaves the place a cover landed in blank until something there is drawn again.
const repaint = (node: HTMLElement) => {
  node.style.opacity = '0.999';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    node.style.opacity = '';
  }));
};

let flight: Promise<unknown> = Promise.resolve();

/** Resolves once a cover in flight has landed: the moment to put heavy content on the page. */
export const landed = (): Promise<unknown> => flight;

export interface TravelOptions {
  direction?: 'forward' | 'back';
}

/**
 * Applies a page change. When the series' cover is on screen it travels to its place on
 * the next page; in every other case the page simply changes, with nothing to wait for.
 */
export function travel(
  seriesId: string | null,
  commit: () => void,
  afterCommit?: () => void,
  options?: TravelOptions,
): void {
  const isCoarsePointer =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const reducedMotion =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  // Keep direction explicit for callers; coarse-pointer devices skip View Transitions in
  // both directions so back is instant and forward uses GPU-only CSS page motion.
  void options?.direction;
  const from =
    !isCoarsePointer && !reducedMotion && seriesId && 'startViewTransition' in document
      ? coverFor(seriesId)
      : null;

  if (!from) {
    commit();
    afterCommit?.();
    return;
  }

  const root = document.documentElement;
  let to: HTMLElement | null = null;
  root.dataset.travelling = '';
  from.style.viewTransitionName = 'cover';
  const transition = document.startViewTransition(() => {
    from.style.viewTransitionName = '';
    flushSync(commit);
    afterCommit?.();
    to = coverFor(seriesId!);
    if (to) to.style.viewTransitionName = 'cover';
  });
  const tidy = () => {
    delete root.dataset.travelling;
    if (to) {
      to.style.viewTransitionName = '';
      repaint(to);
    }
  };
  flight = transition.finished.then(tidy, tidy);
  // A newer navigation skips this one, which rejects `ready`; there is nothing to undo.
  transition.ready.catch(() => {});
}

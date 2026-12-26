/**
 * Mouse dragging with weight: the row follows the pointer exactly, and when released it
 * keeps its speed and slows down onto the nearest stop. Trackpads and wheels already do
 * this natively and are left alone.
 */
const FRICTION = 325;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function glideTo(node: HTMLElement, left: number, duration = 420, speed = 0): void {
  const start = node.scrollLeft;
  const end = Math.max(0, Math.min(left, node.scrollWidth - node.clientWidth));
  if (prefersReducedMotion()) {
    delete node.dataset.glide;
    delete node.dataset.held;
    node.scrollLeft = end;
    return;
  }
  const token = String(performance.now());
  node.dataset.glide = token;
  node.dataset.held = 'true';
  const began = performance.now();
  const step = (now: number) => {
    if (node.dataset.glide !== token) return;
    const t = Math.min(1, Math.max(0, now - began) / duration);
    // Leaves at the speed it was let go with, and arrives at rest.
    const slope = Math.max(0, Math.min(3, end === start ? 0 : (speed * duration) / (end - start)));
    const eased = 1 - (1 - t) ** 3;
    const hermite = slope * t * (1 - t) ** 2 + (3 - 2 * t) * t * t;
    node.scrollLeft = start + (end - start) * (speed ? hermite : eased);
    if (t < 1) requestAnimationFrame(step);
    else {
      delete node.dataset.glide;
      delete node.dataset.held;
    }
  };
  requestAnimationFrame(step);
}

export interface DragHandlers {
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: React.PointerEvent<HTMLElement>) => void;
  onClickCapture: (event: React.MouseEvent<HTMLElement>) => void;
  onDragStart: (event: React.DragEvent<HTMLElement>) => void;
  onWheel: (event: React.WheelEvent<HTMLElement>) => void;
}

/** `stopAt` turns the place a throw would end into the place it should settle. */
export function dragScroll(stopAt: (left: number, node: HTMLElement) => number): DragHandlers {
  let held: { x: number; left: number; moved: boolean; lastX: number; lastAt: number; speed: number } | null = null;
  let threw = false;

  const letGo = (event: React.PointerEvent<HTMLElement>) => {
    const node = event.currentTarget;
    if (held?.moved) {
      threw = true;
      delete node.dataset.dragging;
      const speed = event.timeStamp - held.lastAt > 60 ? 0 : held.speed;
      glideTo(node, stopAt(node.scrollLeft + speed * FRICTION, node), 480, speed);
    }
    held = null;
  };

  return {
    onPointerDown: (event) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      threw = false;
      const node = event.currentTarget;
      delete node.dataset.glide;
      held = { x: event.clientX, left: node.scrollLeft, moved: false, lastX: event.clientX, lastAt: event.timeStamp, speed: 0 };
    },
    onPointerMove: (event) => {
      if (!held) return;
      const node = event.currentTarget;
      const distance = event.clientX - held.x;
      if (!held.moved) {
        if (Math.abs(distance) < 5) return;
        held.moved = true;
        node.dataset.dragging = 'true';
        node.dataset.held = 'true';
        node.setPointerCapture(event.pointerId);
      }
      const elapsed = event.timeStamp - held.lastAt;
      if (elapsed > 0) {
        held.speed = held.speed * 0.4 + ((held.lastX - event.clientX) / elapsed) * 0.6;
        held.lastX = event.clientX;
        held.lastAt = event.timeStamp;
      }
      const raw = held.left - distance;
      const maxScroll = Math.max(0, node.scrollWidth - node.clientWidth);
      // Gentle rubber-band decay past scroll boundaries.
      if (raw < 0) node.scrollLeft = 0;
      else if (raw > maxScroll) node.scrollLeft = maxScroll;
      else node.scrollLeft = raw;
    },
    onPointerUp: letGo,
    onPointerCancel: letGo,
    onClickCapture: (event) => {
      // Letting go of a drag is not a press on whatever is underneath.
      if (!threw) return;
      threw = false;
      event.preventDefault();
      event.stopPropagation();
    },
    onDragStart: (event) => event.preventDefault(),
    onWheel: (event) => {
      const node = event.currentTarget;
      delete node.dataset.glide;
      delete node.dataset.held;
    },
  };
}

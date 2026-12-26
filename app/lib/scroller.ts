/**
 * What scrolls when you scroll the page.
 *
 * In the desktop window only the part under the title bar scrolls. If the whole document
 * did, WebKitGTK would redraw everything pinned over it, title bar included, a fraction of
 * a pixel off on every frame. In a browser it is still the document, so phones keep their
 * collapsing address bar.
 */
export const PAGE_SCROLLER_ID = 'page-scroller';

export const pageScroller = (): HTMLElement | null => document.getElementById(PAGE_SCROLLER_ID);

export const pageScroll = (): number => pageScroller()?.scrollTop ?? window.scrollY;

export function scrollPageTo(top: number, behavior: ScrollBehavior = 'auto'): void {
  (pageScroller() ?? window).scrollTo({ top, behavior });
}

/** Calls back on every page scroll until the returned function is called. */
export function onPageScroll(listener: () => void): () => void {
  const target = pageScroller() ?? window;
  target.addEventListener('scroll', listener, { passive: true });
  return () => target.removeEventListener('scroll', listener);
}

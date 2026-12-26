import { useState } from 'react';
import {
  observeWindowOffset,
  observeWindowRect,
  useVirtualizer,
  useWindowVirtualizer,
  windowScroll,
} from '@tanstack/react-virtual';
import { pageScroller } from '../lib/scroller';

type Options = Parameters<typeof useWindowVirtualizer<HTMLElement>>[0];

/** `useWindowVirtualizer` for whichever element scrolls the page (see lib/scroller.ts). */
export function usePageVirtualizer(options: Options) {
  // Settled when the page mounts: the title bar never comes or goes while the app runs.
  const [inner] = useState(() => pageScroller() !== null);
  const source = inner
    ? { getScrollElement: pageScroller }
    : {
        getScrollElement: () => window,
        observeElementRect: observeWindowRect,
        observeElementOffset: observeWindowOffset,
        scrollToFn: windowScroll,
      };
  return useVirtualizer<HTMLElement, HTMLElement>({
    ...source,
    ...options,
  } as unknown as Parameters<typeof useVirtualizer<HTMLElement, HTMLElement>>[0]);
}

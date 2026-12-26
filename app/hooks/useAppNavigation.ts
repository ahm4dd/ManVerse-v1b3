import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pageScroll, scrollPageTo } from '../lib/scroller';
import { travel } from '../lib/cover-travel';
import {
  buildUrl,
  loadStoredNavState,
  mergeReaderState,
  parseRouteFromParams,
  persistScrollForView,
  resolveInitialState,
  sanitizeNavStateForStorage,
  saveNavState,
  type NavState,
  type NavOptions,
  type View,
} from '../lib/navigation';

type InitializeOptions = {
  ignoreStored?: boolean;
};

/** Which way the last page change went, so the new page can slide in from that side. */
export type PageEntrance = 'fade' | 'forward' | 'back' | 'still';

/** The series a page is about, whose cover links it to the page before. */
const seriesOf = (view: View, data: unknown): string | null => {
  if (view !== 'details' || !data) return null;
  if (typeof data === 'string') return data;
  const id = (data as { id?: unknown }).id;
  return typeof id === 'string' ? id : null;
};

const PRIMARY_VIEWS: ReadonlyArray<View> = ['home', 'recommendations', 'recent-reads', 'library'];

type UseAppNavigationResult = {
  entrance: PageEntrance;
  canGoBack: boolean;
  previousView: View | null;
  currentView: View;
  viewData: unknown;
  navigate: (view: View, data?: unknown, options?: NavOptions) => void;
  handleBack: () => void;
  initializeFromParams: (params: URLSearchParams, options?: InitializeOptions) => void;
};

export const useAppNavigation = (): UseAppNavigationResult => {
  const [currentView, setCurrentView] = useState<View>('home');
  const [viewData, setViewData] = useState<unknown>(null);
  const [entrance, setEntrance] = useState<PageEntrance>('fade');
  const [historyIndex, setHistoryIndex] = useState(0);
  const [navSeq, setNavSeq] = useState(0);
  const historyIndexRef = useRef(0);
  const trailRef = useRef<View[]>([]);
  const scrollRef = useRef<number[]>([]);
  const pendingAfterCommitRef = useRef<(() => void) | null>(null);
  const shownRef = useRef<{ view: View; data: unknown }>({ view: 'home', data: null });
  shownRef.current = { view: currentView, data: viewData };

  useEffect(() => {
    if (typeof window !== 'undefined' && 'scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
  }, []);

  useLayoutEffect(() => {
    const fn = pendingAfterCommitRef.current;
    if (!fn) return;
    pendingAfterCommitRef.current = null;
    fn();
  }, [navSeq]);

  const rememberPosition = useCallback((index: number, view: View) => {
    historyIndexRef.current = index;
    trailRef.current[index] = view;
    setHistoryIndex(index);
  }, []);

  const initializeFromParams = useCallback(
    (params: URLSearchParams, options: InitializeOptions = {}) => {
      const initialState = resolveInitialState(params, options);
      setCurrentView(initialState.view);
      setViewData(initialState.data ?? null);
      rememberPosition(initialState.index ?? 0, initialState.view);
      saveNavState(initialState);
      if (typeof window !== 'undefined') {
        window.history.replaceState(
          sanitizeNavStateForStorage(initialState),
          '',
          buildUrl(initialState.view, initialState.data),
        );
      }
    },
    [rememberPosition],
  );

  const navigate = useCallback(
    (view: View, data?: unknown, options: NavOptions = {}) => {
      // The page already open: go to its top instead of adding a step that Back would undo.
      if (!options.replace && view === currentView && (data ?? null) === viewData) {
        scrollPageTo(0, 'smooth');
        return;
      }

      persistScrollForView(currentView);
      scrollRef.current[historyIndexRef.current] = pageScroll();

      const nextIndex = options.replace ? historyIndexRef.current : historyIndexRef.current + 1;
      const state: NavState = {
        app: true,
        view,
        data,
        index: nextIndex,
      };
      const storageState = sanitizeNavStateForStorage(state);
      const url = buildUrl(view, data);

      if (options.replace) {
        window.history.replaceState(storageState, '', url);
      } else {
        window.history.pushState(storageState, '', url);
      }

      saveNavState(storageState);
      travel(
        seriesOf(view, data),
        () => {
          pendingAfterCommitRef.current = () => {
            scrollPageTo(0);
          };
          rememberPosition(nextIndex, view);
          setEntrance(options.replace || PRIMARY_VIEWS.includes(view) ? 'fade' : 'forward');
          setViewData(data ?? null);
          setCurrentView(view);
          setNavSeq((prev) => prev + 1);
        },
        undefined,
        { direction: 'forward' },
      );
    },
    [currentView, viewData, rememberPosition],
  );

  const handleBack = useCallback(() => {
    if (historyIndexRef.current > 0) {
      window.history.back();
      return;
    }
    navigate('home', undefined, { replace: true });
  }, [navigate]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const state =
        typeof event.state === 'object' &&
        event.state !== null &&
        'app' in event.state &&
        (event.state as { app?: unknown }).app
          ? (event.state as { app: true; view: View; data?: unknown; index?: number })
          : null;

      const storedState = loadStoredNavState();
      const fallback = mergeReaderState(
        parseRouteFromParams(new URLSearchParams(window.location.search)),
        storedState,
      );

      const nextState: NavState =
        state && state.app
          ? {
              app: true,
              view: state.view,
              data: state.data,
              index: state.index ?? 0,
            }
          : {
              app: true,
              view: fallback.view,
              data: fallback.data,
              index: Math.max(0, historyIndexRef.current - 1),
            };

      const goingBack = nextState.index < historyIndexRef.current;
      const shown = shownRef.current;
      saveNavState(nextState);
      travel(
        seriesOf(shown.view, shown.data) ?? seriesOf(nextState.view, nextState.data),
        () => {
          pendingAfterCommitRef.current = () => {
            scrollPageTo(goingBack ? (scrollRef.current[nextState.index] ?? 0) : 0);
          };
          setEntrance(goingBack ? 'back' : 'forward');
          rememberPosition(nextState.index, nextState.view);
          setCurrentView(nextState.view);
          setViewData(nextState.data ?? null);
          setNavSeq((prev) => prev + 1);
        },
        undefined,
        { direction: goingBack ? 'back' : 'forward' },
      );
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [rememberPosition]);

  return {
    currentView,
    viewData,
    navigate,
    handleBack,
    initializeFromParams,
    entrance,
    canGoBack: historyIndex > 0 || currentView !== 'home',
    previousView: historyIndex > 0 ? (trailRef.current[historyIndex - 1] ?? null) : 'home',
  };
};

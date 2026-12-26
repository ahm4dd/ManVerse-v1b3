import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import AppMainContent from '../components/AppMainContent';
import ReaderPageItem from '../components/ReaderPageItem';
import TopNav from '../components/TopNav';
import Reader from '../pages/Reader';
import { useAppNavigation } from '../hooks/useAppNavigation';
import { useAniListSession } from '../hooks/useAniListSession';
import { useUnreadChapters } from '../hooks/useUnreadChapters';
import { travel } from './cover-travel';
import { anilistApi } from './anilist';
import { api } from './api';
import { desktopApi } from './desktop';
import { history } from './history';
import { HOME_SCROLL_KEY, HOME_STATE_KEY, NAV_STATE_KEY, persistScrollForView } from './navigation';
import { queryClient } from './query-client';
import { Providers } from './providers';

vi.mock('../pages/Home', () => ({
  default: ({ active }: { active?: boolean }) => (
    <div data-testid="mock-home" data-active={String(active)}>
      Home View
    </div>
  ),
}));

vi.mock('../pages/Library', () => ({
  default: () => <div data-testid="mock-library">Library View</div>,
}));

vi.mock('../pages/Recommendations', () => ({
  default: () => <div data-testid="mock-recommendations">Recommendations View</div>,
}));

vi.mock('../pages/RecentReads', () => ({
  default: () => <div data-testid="mock-recent-reads">RecentReads View</div>,
}));

vi.mock('../pages/Details', () => ({
  default: ({ seriesId }: { seriesId: string }) => (
    <div data-testid="mock-details">Details {seriesId}</div>
  ),
}));

describe('Group B phone smoothness, keep-alive navigation, and reader sync', () => {
  const originalMatchMedia = window.matchMedia;
  const originalScrollTo = window.scrollTo;
  const originalStartViewTransition = (document as Document & { startViewTransition?: unknown })
    .startViewTransition;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    window.scrollTo = originalScrollTo;
    (document as Document & { startViewTransition?: unknown }).startViewTransition =
      originalStartViewTransition;
    vi.useRealTimers();
  });

  it('AppMainContent keeps visited primary views mounted with hidden while toggling Details', async () => {
    const baseProps = {
      isDesktop: false,
      entrance: 'fade' as const,
      detailsData: null,
      readerData: null,
      user: null,
      searchQuery: '',
      filters: { format: 'All', status: 'All', genre: 'All', country: 'All', sort: 'Popularity' },
      searchSource: 'AniList' as const,
      settingsTargetSection: null,
      settingsTargetNonce: 0,
      loginBlocked: false,
      loginBlockMessage: null,
      canManageRedirect: true,
      navigate: vi.fn(),
      onBack: vi.fn(),
      onToggleFilters: vi.fn(),
      onOpenSetupGuide: vi.fn(),
      onCredentialsSaved: vi.fn(),
      onSettingsLanChange: vi.fn(),
      onOpenRedirectFix: vi.fn(),
      onEnsureRedirectReady: vi.fn().mockResolvedValue(true),
      onSwitchAccount: vi.fn(),
      onLoginSuccess: vi.fn(),
    };

    const { rerender } = render(
      <AppMainContent {...baseProps} currentView="home" />,
    );

    const homeNode = await screen.findByTestId('mock-home');
    expect(homeNode.closest('[hidden]')).toBeNull();

    rerender(
      <AppMainContent
        {...baseProps}
        currentView="details"
        detailsData={{ id: '101' }}
      />,
    );

    const detailsNode = await screen.findByTestId('mock-details');
    expect(detailsNode).toBeInTheDocument();
    // Home stays mounted, hidden and marked aria-hidden.
    const keepHome = screen.getByTestId('mock-home').closest('div[aria-hidden]');
    expect(keepHome).toHaveAttribute('hidden');
    expect(keepHome).toHaveAttribute('aria-hidden', 'true');

    // Return to Home: exact same DOM node is visible again and Details unmounts.
    rerender(<AppMainContent {...baseProps} currentView="home" />);
    expect(screen.getByTestId('mock-home')).toBe(homeNode);
    expect(homeNode.closest('[hidden]')).toBeNull();
    expect(screen.queryByTestId('mock-details')).toBeNull();
  });

  it('useAppNavigation sets scrollRestoration=manual, scrolls to 0 after commit, and restores scroll on popstate', () => {
    const hadScrollRestoration = 'scrollRestoration' in window.history;
    const prevScrollRestoration = window.history.scrollRestoration;
    if (!hadScrollRestoration) {
      Object.defineProperty(window.history, 'scrollRestoration', {
        configurable: true,
        writable: true,
        value: 'auto',
      });
    }

    const order: string[] = [];
    let currentY = 420;
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentY,
    });
    window.scrollTo = vi.fn((arg1?: ScrollToOptions | number) => {
      const top = typeof arg1 === 'object' && arg1 !== null ? (arg1.top ?? 0) : 0;
      order.push(`scroll:${top}`);
      currentY = top;
    }) as unknown as typeof window.scrollTo;

    let latestNav: ReturnType<typeof useAppNavigation> | null = null;
    const CommittedView: React.FC<{ view: string }> = ({ view }) => {
      React.useLayoutEffect(() => {
        order.push(`commit:${view}`);
      }, [view]);
      return <div data-testid="nav-view">{view}</div>;
    };
    const Harness: React.FC = () => {
      const nav = useAppNavigation();
      latestNav = nav;
      return <CommittedView view={nav.currentView} />;
    };

    render(<Harness />);
    expect(window.history.scrollRestoration).toBe('manual');
    order.length = 0;

    act(() => {
      latestNav!.navigate('details', '105398');
    });

    // React commits Details BEFORE scrollPageTo(0) runs.
    expect(order).toEqual(['commit:details', 'scroll:0']);
    expect(screen.getByTestId('nav-view')).toHaveTextContent('details');

    order.length = 0;
    act(() => {
      window.dispatchEvent(
        new PopStateEvent('popstate', {
          state: { app: true, view: 'home', data: null, index: 0 },
        }),
      );
    });

    expect(order).toEqual(['commit:home', 'scroll:420']);
    expect(screen.getByTestId('nav-view')).toHaveTextContent('home');

    if (hadScrollRestoration) {
      window.history.scrollRestoration = prevScrollRestoration;
    } else {
      delete (window.history as History & { scrollRestoration?: ScrollRestoration }).scrollRestoration;
    }
  });

  it('cover-travel skips startViewTransition on coarse-pointer touch devices', () => {
    const cover = document.createElement('div');
    cover.dataset.cover = 'series-1';
    cover.getBoundingClientRect = () =>
      ({ width: 120, height: 180, top: 10, bottom: 190, left: 10, right: 130 }) as DOMRect;
    document.body.appendChild(cover);

    const startViewTransition = vi.fn();
    (document as Document & { startViewTransition?: unknown }).startViewTransition =
      startViewTransition;

    window.matchMedia = vi.fn((query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    const commit = vi.fn();
    const afterCommit = vi.fn();
    travel('series-1', commit, afterCommit);

    expect(startViewTransition).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(afterCommit).toHaveBeenCalledTimes(1);
    cover.remove();
  });

  it('ReaderPageItem skips skeleton flash when remounting a previously loaded page src', () => {
    const src = 'https://example.com/cached-page-1.jpg';
    const { unmount } = render(
      <ReaderPageItem
        page={{ page: 1, src }}
        index={0}
        dataIndex={0}
        measureRef={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Loading page 1')).toBeInTheDocument();
    fireEvent.load(screen.getByAltText('Page 1'));
    expect(screen.queryByLabelText('Loading page 1')).toBeNull();

    unmount();

    // Remounting the virtualized item renders immediately with no skeleton.
    render(
      <ReaderPageItem
        page={{ page: 1, src }}
        index={0}
        dataIndex={0}
        measureRef={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Loading page 1')).toBeNull();
    expect(screen.getByAltText('Page 1')).toHaveClass('opacity-100');
  });

  it('Reader.tsx debounces history.add, syncs on Back at chapter end without currentChapter, and invalidates queries', async () => {
    vi.useFakeTimers();
    vi.spyOn(api, 'getChapterImages').mockResolvedValue([
      { page: 1, src: 'https://example.com/short-p1.jpg' },
    ]);
    const historySpy = vi.spyOn(history, 'add');
    const updateProgressSpy = vi.spyOn(anilistApi, 'updateProgress').mockResolvedValue(true);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const onBack = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <Reader
          data={{
            chapterId: 'ch-7',
            seriesId: '105398',
            anilistId: '105398',
            providerSeriesId: 'https://asurascans.com/comics/x',
            chapterNumber: 7,
            seriesTitle: 'Solo Leveling',
            source: Providers.AsuraScans,
            chapters: [],
          }}
          onBack={onBack}
          onNavigate={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByAltText('Page 1')).toBeInTheDocument();
    // Debounced: not synchronously written immediately on page 1 mount.
    expect(historySpy).not.toHaveBeenCalled();

    const returnBtn = screen.getByRole('button', { name: 'Return to Series' });
    await act(async () => {
      fireEvent.click(returnBtn);
      await Promise.resolve();
    });

    expect(historySpy).toHaveBeenCalledTimes(1);
    expect(updateProgressSpy).toHaveBeenCalledWith(105398, 7, { onlyAdvance: true });
    expect(onBack).toHaveBeenCalledTimes(1);

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['library'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['reading-list'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['user-stats'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['anilist-activity'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['anilist-media', '105398'] });
    // Sync badge is visible without hidden sm:inline.
    const syncedBadge = screen.getByText(/Synced|Saved/i);
    expect(syncedBadge).not.toHaveClass('hidden');
  });

  it('useAniListSession pauses /api/sync/status polling while paused is true', async () => {
    vi.useFakeTimers();
    vi.spyOn(anilistApi, 'getCurrentUser').mockResolvedValue({ id: 1, name: 'Tester' } as never);
    vi.spyOn(anilistApi, 'syncPending').mockResolvedValue(undefined as never);
    const syncStatusSpy = vi
      .spyOn(anilistApi, 'getSyncStatus')
      .mockResolvedValue({ pending: 0, items: [] });

    let loadUserFn: (() => Promise<void>) | null = null;
    const Harness: React.FC<{ paused: boolean }> = ({ paused }) => {
      const session = useAniListSession({ syncIntervalMs: 1000, paused });
      loadUserFn = session.loadUser;
      return <div data-testid="user">{session.user?.name ?? 'none'}</div>;
    };

    const { rerender } = render(<Harness paused={false} />);
    await act(async () => {
      await loadUserFn!();
    });
    expect(screen.getByTestId('user')).toHaveTextContent('Tester');
    expect(syncStatusSpy).toHaveBeenCalledTimes(1);

    // Pause polling (e.g. entering Reader).
    rerender(<Harness paused={true} />);
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(syncStatusSpy).toHaveBeenCalledTimes(1);

    // Resume polling (e.g. leaving Reader).
    rerender(<Harness paused={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(syncStatusSpy).toHaveBeenCalledTimes(2);
  });

  it('strips chapters from history.pushState and NAV_STATE_KEY while Reader hydrates from queryClient cache', async () => {
    let latestNav: ReturnType<typeof useAppNavigation> | null = null;
    const Harness: React.FC = () => {
      latestNav = useAppNavigation();
      return null;
    };
    render(<Harness />);

    const chapters = [
      { id: 'ch-2', number: '2', title: 'Two', date: 'Today', url: 'https://asurascans.com/c2' },
      { id: 'ch-1', number: '1', title: 'One', date: 'Yesterday', url: 'https://asurascans.com/c1' },
    ];

    act(() => {
      latestNav!.navigate('reader', {
        chapterId: 'ch-1',
        seriesId: '105398',
        seriesTitle: 'Solo Leveling',
        source: Providers.AsuraScans,
        chapters,
      });
    });

    // In-memory state keeps chapters, while serialized history/sessionStorage strip it.
    expect((latestNav!.viewData as { chapters?: unknown[] }).chapters).toHaveLength(2);
    expect((window.history.state as { data?: { chapters?: unknown[] } }).data?.chapters).toBeUndefined();
    const stored = JSON.parse(sessionStorage.getItem(NAV_STATE_KEY) ?? '{}') as {
      data?: { chapters?: unknown[] };
    };
    expect(stored.data?.chapters).toBeUndefined();

    // Reader hydrates chapters from queryClient details cache when chapters are absent.
    queryClient.setQueryData(['details-provider-series', '105398'], {
      id: 'https://asurascans.com/comics/solo',
      title: 'Solo Leveling',
      image: 'https://example.com/cover.jpg',
      status: 'Ongoing',
      rating: '8.7',
      chapters,
      source: Providers.AsuraScans,
    });
    vi.spyOn(api, 'getChapterImages').mockResolvedValue([
      { page: 1, src: 'https://example.com/hydrated-p1.jpg' },
    ]);

    render(
      <QueryClientProvider client={queryClient}>
        <Reader
          data={{
            chapterId: 'ch-1',
            seriesId: '105398',
            seriesTitle: 'Solo Leveling',
            source: Providers.AsuraScans,
          }}
          onBack={vi.fn()}
          onNavigate={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByAltText('Page 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next Chapter' })).toBeInTheDocument();
  });

  it('persistScrollForView("home") stores scroll in HOME_SCROLL_KEY without touching HOME_STATE_KEY', () => {
    const bigBlob = JSON.stringify({ trending: [{ id: '1', title: 'Test' }] });
    sessionStorage.setItem(HOME_STATE_KEY, bigBlob);
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => 315,
    });

    persistScrollForView('home');

    expect(sessionStorage.getItem(HOME_SCROLL_KEY)).toBe('315');
    expect(sessionStorage.getItem(HOME_STATE_KEY)).toBe(bigBlob);
  });

  it('useUnreadChapters shares one IPC fetch and listener across multiple consumers', async () => {
    const origAvail = desktopApi.isAvailable;
    (desktopApi as { isAvailable: boolean }).isAvailable = true;
    const getEventsSpy = vi
      .spyOn(desktopApi, 'getNotifierEvents')
      .mockResolvedValue([
        { id: '1', type: 'CHAPTER_RELEASE', title: 'A', message: 'B', time: 'now', read: false },
      ]);
    const unlisten = vi.fn();
    const onEventsSpy = vi.spyOn(desktopApi, 'onNotifierEvents').mockReturnValue(unlisten);

    const Consumer: React.FC<{ id: string }> = ({ id }) => {
      const unread = useUnreadChapters();
      return <span data-testid={id}>{String(unread)}</span>;
    };

    const { unmount } = render(
      <>
        <Consumer id="mobile" />
        <Consumer id="desktop" />
      </>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mobile')).toHaveTextContent('true');
      expect(screen.getByTestId('desktop')).toHaveTextContent('true');
    });
    expect(getEventsSpy).toHaveBeenCalledTimes(1);
    expect(onEventsSpy).toHaveBeenCalledTimes(1);

    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
    (desktopApi as { isAvailable: boolean }).isAvailable = origAvail;
  });

  it('TopNav uses fixed positioning and top-nav-shell on phone layouts', () => {
    const navRef = React.createRef<HTMLElement>();
    const { container } = render(
      <TopNav navRef={navRef} isDesktop={false} isPhoneLayout={true}>
        <div>Nav Content</div>
      </TopNav>,
    );
    const header = container.querySelector('header');
    expect(header).toHaveClass('top-nav-shell', 'fixed', 'top-0', 'left-0', 'right-0');
    expect(header).not.toHaveClass('sticky');
  });
});

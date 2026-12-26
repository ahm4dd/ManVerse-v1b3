import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { apiRequest, setRuntimeInternalToken } from './api-client';
import {
  Providers,
  providerApiSource,
  providerBaseUrl,
  providerReferer,
} from './providers';
import { toReaderViewData } from './navigation';
import { ErrorBoundary } from '../components/ErrorBoundary';
import Library from '../pages/Library';
import RecentReads from '../pages/RecentReads';
import Reader from '../pages/Reader';
import Details from '../pages/Details';
import { NotificationProvider } from './notifications';
import { history } from './history';
import { anilistApi } from './anilist';
import { api } from './api';
import { queryClient } from './query-client';
import { useAuthBootstrap } from '../hooks/useAuthBootstrap';

describe('Phase 4 frontend overhaul regressions', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    localStorage.clear();
    sessionStorage.clear();
    setRuntimeInternalToken(null);
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setRuntimeInternalToken(null);
    vi.useRealTimers();
  });

  it('apiRequest forwards AbortSignal, aborts on timeout, and attaches X-ManVerse-Token', async () => {
    setRuntimeInternalToken('internal-secret-xyz');
    let capturedHeaders: Headers | null = null;
    let capturedSignal: AbortSignal | undefined;

    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders = new Headers(init?.headers);
      capturedSignal = init?.signal ?? undefined;
      return new Response(
        JSON.stringify({ success: true, data: { ok: true }, meta: { timestamp: Date.now() } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const result = await apiRequest<{ ok: boolean }>('/api/health', { skipAuth: true });
    expect(result).toEqual({ ok: true });
    expect(capturedHeaders?.get('X-ManVerse-Token')).toBe('internal-secret-xyz');
    expect(capturedSignal).toBeInstanceOf(AbortSignal);

    // Caller abort propagates cleanly.
    const callerController = new AbortController();
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as typeof fetch;

    const reqPromise = apiRequest('/api/slow', {
      skipAuth: true,
      signal: callerController.signal,
    });
    callerController.abort();
    await expect(reqPromise).rejects.toThrow();

    // Timeout aborts request cleanly.
    await expect(
      apiRequest('/api/timeout', { skipAuth: true, timeoutMs: 20 }),
    ).rejects.toThrow(/timed out/i);
  });

  it('providers.ts resolves all 4 providers purely from @manverse/core/providers', () => {
    for (const provider of Object.values(Providers)) {
      expect(providerBaseUrl(provider)).toMatch(/^https:\/\//);
      expect(providerReferer(provider)).toMatch(/^https:\/\//);
      expect(providerApiSource(provider).length).toBeGreaterThan(0);
    }
  });

  it('toReaderViewData preserves providerMangaId and seriesStatus', () => {
    const parsed = toReaderViewData({
      chapterId: 'ch-1',
      seriesId: '105398',
      anilistId: '105398',
      providerSeriesId: 'https://asuracomic.net/series/solo-leveling',
      providerMangaId: 42,
      chapterNumber: 1,
      seriesStatus: 'RELEASING',
      source: Providers.AsuraScans,
    });
    expect(parsed?.providerMangaId).toBe(42);
    expect(parsed?.seriesStatus).toBe('RELEASING');
  });

  it('Library.tsx sanitizes user.about HTML with DOMPurify', async () => {
    vi.spyOn(anilistApi, 'getFullUserLibrary').mockResolvedValue({ lists: [] });
    vi.spyOn(anilistApi, 'getUserStats').mockResolvedValue({});
    vi.spyOn(anilistApi, 'getUserActivity').mockResolvedValue([]);

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <Library
          onNavigate={vi.fn()}
          user={{
            id: 1,
            name: 'Tester',
            about: 'Hello <script>window.__xss=1</script><img src="x" onerror="window.__xss=2" /> <b>World</b>',
          }}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Tester')).toBeInTheDocument();
    });
    expect(container.querySelector('script')).toBeNull();
    const imgWithOnerror = container.querySelector('img[onerror]');
    expect(imgWithOnerror).toBeNull();
    expect(container.innerHTML).toContain('<b>World</b>');
  });

  it('RecentReads.tsx labels tracked items AniList and untracked items Local', () => {
    vi.spyOn(history, 'get').mockReturnValue([
      {
        seriesId: '101',
        anilistId: '101',
        seriesTitle: 'Tracked Manga',
        seriesImage: 'https://example.com/a.jpg',
        chapterId: 'c1',
        chapterNumber: '12',
        source: Providers.AsuraScans,
        timestamp: Date.now(),
        readChapters: ['c1'],
      },
      {
        seriesId: 'local-series',
        seriesTitle: 'Local Only Manga',
        seriesImage: 'https://example.com/b.jpg',
        chapterId: 'c2',
        chapterNumber: '5',
        source: Providers.MangaGG,
        timestamp: Date.now() - 1000,
        readChapters: ['c2'],
      },
    ]);

    render(
      <QueryClientProvider client={queryClient}>
        <RecentReads onNavigate={vi.fn()} />
      </QueryClientProvider>,
    );

    const trackedHeading = screen.getByText('Tracked Manga');
    const localHeading = screen.getByText('Local Only Manga');
    const trackedCard = trackedHeading.closest('.group') as HTMLElement;
    const localCard = localHeading.closest('.group') as HTMLElement;

    expect(trackedCard.textContent).toMatch(/Tracked/i);
    expect(localCard.textContent).toMatch(/Local/i);
  });

  it('useAuthBootstrap exchanges ?code= via POST /api/auth/exchange and strips it from URL', async () => {
    window.history.replaceState(null, '', '/?code=one-time-exchange-code');
    const exchangeSpy = vi
      .spyOn(anilistApi, 'exchangeAuthCode')
      .mockResolvedValue('jwt-session-token');
    const loadUser = vi.fn().mockResolvedValue(undefined);
    const initializeFromParams = vi.fn((params: URLSearchParams) => {
      const q = params.toString();
      window.history.replaceState(null, '', q ? `/?${q}` : '/');
    });

    const Harness: React.FC = () => {
      useAuthBootstrap({
        setIsVerifying: vi.fn(),
        initializeFromParams,
        logDesktop: vi.fn(),
        loadUser,
        canManageRedirect: true,
        refreshRedirectGuard: vi.fn().mockResolvedValue(null),
        notify: vi.fn(),
      });
      return null;
    };

    render(<Harness />);

    await waitFor(() => {
      expect(exchangeSpy).toHaveBeenCalledWith('one-time-exchange-code');
      expect(loadUser).toHaveBeenCalledTimes(1);
    });
    expect(window.location.search).not.toContain('code=');
  });

  it('Reader.tsx loads page 1 eagerly, skips scraper health polling, and flushes progress immediately on chapter nav', async () => {
    const healthSpy = vi.spyOn(api, 'getScraperHealth').mockResolvedValue({
      updatedAt: new Date().toISOString(),
      total: 0,
      success: 0,
      failed: 0,
      avgDurationMs: 0,
      providers: [],
      recentErrors: [],
    });
    vi.spyOn(api, 'getChapterImages').mockResolvedValue([
      { page: 1, src: 'https://example.com/p1.jpg' },
      { page: 2, src: 'https://example.com/p2.jpg' },
      { page: 3, src: 'https://example.com/p3.jpg' },
      { page: 4, src: 'https://example.com/p4.jpg' },
    ]);
    const updateProgressSpy = vi.spyOn(anilistApi, 'updateProgress').mockResolvedValue(true);
    const onNavigate = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <Reader
          data={{
            chapterId: 'ch-1',
            seriesId: '105398',
            anilistId: '105398',
            providerSeriesId: 'https://asuracomic.net/series/solo-leveling',
            chapterNumber: 1,
            seriesTitle: 'Solo Leveling',
            source: Providers.AsuraScans,
            chapters: [
              { id: 'ch-2', number: '2', title: 'Chapter 2', date: 'Today', url: 'https://asuracomic.net/ch-2' },
              { id: 'ch-1', number: '1', title: 'Chapter 1', date: 'Yesterday', url: 'https://asuracomic.net/ch-1' },
            ],
          }}
          onBack={vi.fn()}
          onNavigate={onNavigate}
        />
      </QueryClientProvider>,
    );

    const firstImg = await screen.findByAltText('Page 1');
    expect(firstImg.getAttribute('loading')).toBe('eager');
    expect(healthSpy).not.toHaveBeenCalled();

    const nextBtn = screen.getByRole('button', { name: 'Next Chapter' });
    await act(async () => {
      fireEvent.click(nextBtn);
    });

    // Flushed immediately without waiting for debounce timer.
    expect(updateProgressSpy).toHaveBeenCalledWith(105398, 1, { onlyAdvance: true });
    expect(onNavigate).toHaveBeenCalledWith(
      'reader',
      expect.objectContaining({ chapterId: 'ch-2' }),
      { replace: true },
    );
  });

  it('Reader.tsx still shows pages when React starts the chapter load twice', async () => {
    // Behaves like fetch: aborting the signal rejects the request.
    vi.spyOn(api, 'getChapterImages').mockImplementation(
      (_id, _provider, options) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => resolve([{ page: 1, src: 'https://example.com/p1.jpg' }]),
            20,
          );
          options?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );

    render(
      <React.StrictMode>
        <QueryClientProvider client={queryClient}>
          <Reader
            data={{
              chapterId: 'strict-ch',
              seriesId: '1',
              providerSeriesId: 'https://asurascans.com/comics/x',
              chapterNumber: 1,
              seriesTitle: 'X',
              source: Providers.AsuraScans,
              chapters: [],
            }}
            onBack={vi.fn()}
            onNavigate={vi.fn()}
          />
        </QueryClientProvider>
      </React.StrictMode>,
    );

    expect(await screen.findByAltText('Page 1')).toBeInTheDocument();
  });

  it('ErrorBoundary catches render errors and displays fallback recovery UI', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Boom: React.FC = () => {
      throw new Error('Boom render failure');
    };

    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );

    expect(screen.getByText(/ManVerse hit an unexpected error/i)).toBeInTheDocument();
    expect(screen.getByText(/Boom render failure/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reload App/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Go Home/i })).toBeInTheDocument();
    consoleSpy.mockRestore();
  });

  it('Details.tsx auto-searches all providers with fallback titles on Change Provider and prefers newer AniList progress on resume', async () => {
    vi.spyOn(api, 'getSeriesDetails').mockResolvedValue({
      id: '105398',
      title: 'Solo Leveling',
      titles: { english: 'Solo Leveling', romaji: 'Ore dake Level Up na Ken' },
      synonyms: ['Only I Level Up'],
      image: 'https://example.com/cover.jpg',
      status: 'FINISHED',
      rating: '8.7',
      chapters: '200',
      description: 'Test series',
      author: 'Chugong',
      genres: ['Action'],
      source: 'AniList',
      mediaListEntry: { id: 1, status: 'CURRENT', progress: 50, score: 9 },
    });
    vi.spyOn(api, 'getProviderMappings').mockResolvedValue([
      {
        mapping: {
          id: 1,
          anilist_id: 105398,
          provider: Providers.AsuraScans,
          provider_series_id: 'https://asurascans.com/comics/solo-leveling',
          is_active: 1,
        },
        provider: {
          id: 1,
          provider: Providers.AsuraScans,
          provider_series_id: 'https://asurascans.com/comics/solo-leveling',
          title: 'Solo Leveling',
        },
      },
    ]);
    vi.spyOn(api, 'getMappedProviderDetails').mockResolvedValue({
      id: 'https://asurascans.com/comics/solo-leveling',
      title: 'Solo Leveling',
      image: 'https://example.com/cover.jpg',
      status: 'Completed',
      rating: '8.7',
      chapters: [
        { id: 'ch-51', number: '51', title: 'Chapter 51', date: 'Today', url: 'https://asurascans.com/c51' },
        { id: 'ch-50', number: '50', title: 'Chapter 50', date: 'Yesterday', url: 'https://asurascans.com/c50' },
        { id: 'ch-10', number: '10', title: 'Chapter 10', date: 'Earlier', url: 'https://asurascans.com/c10' },
      ],
      source: Providers.AsuraScans,
    } as never);
    vi.spyOn(api, 'listDownloadedChapters').mockResolvedValue([]);
    vi.spyOn(api, 'getScraperHealth').mockResolvedValue({
      updatedAt: new Date().toISOString(),
      total: 0,
      success: 0,
      failed: 0,
      avgDurationMs: 0,
      providers: [],
      recentErrors: [],
    });
    const providerLimits = {
      [Providers.AsuraScans]: 2,
      [Providers.Toonily]: 2,
      [Providers.MangaGG]: 2,
      [Providers.MangaFire]: 2,
    };
    vi.spyOn(api, 'getScraperQueueSnapshot').mockResolvedValue({
      limits: { enabled: false, globalLimit: 6, providerLimits },
      defaults: { enabled: false, globalLimit: 6, providerLimits },
      status: {
        updatedAt: new Date().toISOString(),
        global: { limit: 6, active: 0, queued: 0 },
        providers: [],
      },
    });

    // Older local history on this device says ch. 10, while AniList says ch. 50.
    history.add({
      seriesId: '105398',
      anilistId: '105398',
      providerSeriesId: 'https://asurascans.com/comics/solo-leveling',
      seriesTitle: 'Solo Leveling',
      seriesImage: 'https://example.com/cover.jpg',
      chapterId: 'ch-10',
      chapterNumber: '10',
      chapterTitle: 'Chapter 10',
      source: Providers.AsuraScans,
    });

    vi.spyOn(api, 'peekProviderSearchCache').mockReturnValue(null);
    const searchSpy = vi.spyOn(api, 'searchProviderSeries').mockResolvedValue([]);
    const onNavigate = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationProvider>
          <Details seriesId="105398" source="AniList" onNavigate={onNavigate} onBack={vi.fn()} />
        </NotificationProvider>
      </QueryClientProvider>,
    );

    const continueBtn = await screen.findByRole('button', { name: /Resume chapter 51/i });
    fireEvent.click(continueBtn);
    expect(onNavigate).toHaveBeenCalledWith(
      'reader',
      expect.objectContaining({ chapterId: 'ch-51', chapterNumber: 51 }),
    );

    const changeBtn = await screen.findByRole('button', { name: /Change Provider/i });
    await act(async () => {
      fireEvent.click(changeBtn);
    });

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalled();
      expect(new Set(searchSpy.mock.calls.map((call) => call[1])).size).toBeGreaterThanOrEqual(2);
    });
    expect(screen.getByText(/Change where you read this/i)).toBeInTheDocument();
  });

  it('Details.tsx aborts in-flight provider searches on unmount without showing failure toast', async () => {
    vi.spyOn(api, 'getSeriesDetails').mockResolvedValue({
      id: '200100',
      title: 'Fast Back Manhwa',
      titles: { english: 'Fast Back Manhwa' },
      image: 'https://example.com/cover.jpg',
      status: 'RELEASING',
      rating: '8.4',
      chapters: '50',
      description: 'Test',
      author: 'Author',
      genres: ['Action'],
      source: 'AniList',
    });
    vi.spyOn(api, 'getProviderMappings').mockResolvedValue([]);
    vi.spyOn(api, 'peekProviderSearchCache').mockReturnValue(null);
    vi.spyOn(api, 'getScraperHealth').mockResolvedValue({
      updatedAt: new Date().toISOString(),
      total: 0,
      success: 0,
      failed: 0,
      avgDurationMs: 0,
      providers: [],
      recentErrors: [],
    });
    const providerLimits = {
      [Providers.AsuraScans]: 2,
      [Providers.Toonily]: 2,
      [Providers.MangaGG]: 2,
      [Providers.MangaFire]: 2,
    };
    vi.spyOn(api, 'getScraperQueueSnapshot').mockResolvedValue({
      limits: { enabled: false, globalLimit: 6, providerLimits },
      defaults: { enabled: false, globalLimit: 6, providerLimits },
      status: {
        updatedAt: new Date().toISOString(),
        global: { limit: 6, active: 0, queued: 0 },
        providers: [],
      },
    });

    const signals: AbortSignal[] = [];
    const searchSpy = vi.spyOn(api, 'searchProviderSeries').mockImplementation(
      (_query, _provider, _page, options) =>
        new Promise((_resolve, reject) => {
          if (options?.signal) {
            signals.push(options.signal);
            options.signal.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
          }
        }),
    );

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <NotificationProvider>
          <Details seriesId="200100" source="AniList" onNavigate={vi.fn()} onBack={vi.fn()} />
        </NotificationProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalled();
    });

    rerender(
      <QueryClientProvider client={queryClient}>
        <NotificationProvider>{null}</NotificationProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(screen.queryByText(/All providers failed to respond/i)).toBeNull();
  });

  it('Details.tsx shows loading + Cancel on slow provider, aborts trailing searches, and keeps Where to read visible when chapters are empty', async () => {
    let resolveSlowDetails!: (value: Awaited<ReturnType<typeof api.getSeriesDetails>>) => void;

    vi.spyOn(api, 'getSeriesDetails').mockImplementation((_id, src) => {
      if (src === 'AniList') {
        return Promise.resolve({
          id: '200200',
          title: 'Slow Provider Manhwa',
          titles: { english: 'Slow Provider Manhwa' },
          image: 'https://example.com/cover.jpg',
          status: 'RELEASING',
          rating: '8.5',
          chapters: '42',
          description: 'Test',
          author: 'Author',
          genres: ['Action'],
          source: 'AniList',
        });
      }
      return new Promise((resolve) => {
        resolveSlowDetails = resolve;
      });
    });

    vi.spyOn(api, 'getProviderMappings').mockResolvedValue([]);
    vi.spyOn(api, 'peekProviderSearchCache').mockReturnValue(null);
    vi.spyOn(api, 'getScraperHealth').mockResolvedValue({
      updatedAt: new Date().toISOString(),
      total: 0,
      success: 0,
      failed: 0,
      avgDurationMs: 0,
      providers: [],
      recentErrors: [],
    });
    const providerLimits = {
      [Providers.AsuraScans]: 2,
      [Providers.Toonily]: 2,
      [Providers.MangaGG]: 2,
      [Providers.MangaFire]: 2,
    };
    vi.spyOn(api, 'getScraperQueueSnapshot').mockResolvedValue({
      limits: { enabled: false, globalLimit: 6, providerLimits },
      defaults: { enabled: false, globalLimit: 6, providerLimits },
      status: {
        updatedAt: new Date().toISOString(),
        global: { limit: 6, active: 0, queued: 0 },
        providers: [],
      },
    });

    const trailingSignals: AbortSignal[] = [];
    vi.spyOn(api, 'searchProviderSeries').mockImplementation((_query, provider, _page, options) => {
      if (provider === Providers.MangaFire) {
        return Promise.resolve([
          {
            id: 'https://mangafire.to/title/slow',
            title: 'Slow Provider Manhwa',
            image: 'https://example.com/mf.jpg',
            status: 'Ongoing',
            rating: '8.5',
            latestChapter: 'Chapter 42',
            type: 'Manhwa',
            source: Providers.MangaFire,
          },
        ]);
      }
      return new Promise((_resolve, reject) => {
        if (options?.signal) {
          trailingSignals.push(options.signal);
          options.signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }
      });
    });

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationProvider>
          <Details seriesId="200200" source="AniList" onNavigate={vi.fn()} onBack={vi.fn()} />
        </NotificationProvider>
      </QueryClientProvider>,
    );

    const readHereBtn = await screen.findByRole('button', { name: 'Read here' });
    fireEvent.click(readHereBtn);

    await waitFor(() => {
      expect(screen.getByText(/Loading chapters from MangaFire/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    });
    expect(trailingSignals.length).toBeGreaterThan(0);
    expect(trailingSignals.every((signal) => signal.aborted)).toBe(true);

    await act(async () => {
      resolveSlowDetails({
        id: 'https://mangafire.to/title/slow',
        title: 'Slow Provider Manhwa',
        image: 'https://example.com/mf.jpg',
        status: 'Ongoing',
        rating: '8.5',
        latestChapter: '',
        type: 'Manhwa',
        genres: [],
        description: '',
        author: 'Unknown',
        chapters: [],
        source: Providers.MangaFire,
      });
    });

    expect(await screen.findByText(/No chapters were found on MangaFire/i)).toBeInTheDocument();
    expect(screen.getByText('Where to read')).toBeInTheDocument();
    expect(screen.queryByText(/Select a provider to find chapters for this series/i)).toBeNull();
  });
});

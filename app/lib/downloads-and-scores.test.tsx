import '@testing-library/jest-dom/vitest';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Details from '../pages/Details';
import Library from '../pages/Library';
import Reader from '../pages/Reader';
import { NotificationProvider } from './notifications';
import { Providers } from './providers';
import { setStoredToken } from './api-client';
import { anilistApi } from './anilist';
import { queryClient as appQueryClient } from './query-client';

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const ok = (data: unknown) => jsonResponse(200, { success: true, data });

function renderWithProviders(node: React.ReactNode, client?: QueryClient) {
  const qc =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return {
    queryClient: qc,
    ...render(
      <QueryClientProvider client={qc}>
        <NotificationProvider>{node}</NotificationProvider>
      </QueryClientProvider>,
    ),
  };
}

describe('Score distribution, download queue, local library & offline reader', () => {
  const originalFetch = globalThis.fetch;
  const originalMatchMedia = window.matchMedia;
  const originalOpen = window.open;

  beforeEach(() => {
    vi.restoreAllMocks();
    appQueryClient.clear();
    localStorage.clear();
    sessionStorage.clear();
    setStoredToken(null);
    anilistApi.token = null;
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    window.matchMedia = originalMatchMedia;
    window.open = originalOpen;
    vi.useRealTimers();
  });

  it('Details.tsx Info tab renders definite-height score tracks, minimal zero bars, interactive peak readout, empty state, and Library Stats keeps working', async () => {
    const scoreDistribution = [
      { score: 10, amount: 0 },
      { score: 50, amount: 120 },
      { score: 80, amount: 450 },
      { score: 100, amount: 225 },
    ];
    let currentMediaId = 105398;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://127.0.0.1:3001');
        if (url.pathname === '/api/auth/guest') {
          return ok({ token: 'guest-token-1' });
        }
        if (url.pathname === '/api/anilist/media/105398') {
          return ok({
            id: 105398,
            title: { english: 'Solo Leveling', romaji: 'Ore dake Level Up na Ken' },
            coverImage: { extraLarge: 'https://example.com/sl.jpg' },
            status: 'FINISHED',
            averageScore: 86,
            meanScore: 85,
            popularity: 100000,
            favourites: 5000,
            genres: ['Action'],
            stats: {
              statusDistribution: [{ status: 'COMPLETED', amount: 500 }],
              scoreDistribution,
            },
          });
        }
        if (url.pathname === '/api/anilist/media/105399') {
          return ok({
            id: 105399,
            title: { english: 'Empty Stats Series', romaji: 'Empty Stats Series' },
            coverImage: { extraLarge: 'https://example.com/empty.jpg' },
            status: 'RELEASING',
            genres: ['Drama'],
            stats: {
              statusDistribution: [],
              scoreDistribution: [{ score: 10, amount: 0 }],
            },
          });
        }
        if (url.pathname.endsWith('/providers')) return ok([]);
        if (url.pathname === '/api/downloads') return ok({ jobs: [] });
        if (url.pathname === '/api/downloads/library') return ok({ items: [] });
        if (url.pathname === '/api/scraper/health') {
          return ok({
            updatedAt: new Date().toISOString(),
            total: 0,
            success: 0,
            failed: 0,
            avgDurationMs: 0,
            providers: [],
            recentErrors: [],
          });
        }
        if (url.pathname === '/api/scraper/limits') {
          const limits = {
            enabled: false,
            globalLimit: 6,
            providerLimits: {
              [Providers.AsuraScans]: 2,
              [Providers.Toonily]: 2,
              [Providers.MangaGG]: 2,
              [Providers.MangaFire]: 2,
            },
          };
          return ok({
            limits,
            defaults: limits,
            status: { updatedAt: new Date().toISOString(), global: { limit: 6, active: 0, queued: 0 }, providers: [] },
          });
        }
        if (url.pathname === '/api/library') {
          return ok({
            lists: [
              {
                name: 'Completed',
                entries: [
                  {
                    id: 1,
                    status: 'COMPLETED',
                    progress: 100,
                    score: 90,
                    updatedAt: 1_700_000_000,
                    media: {
                      id: currentMediaId,
                      title: { english: 'Solo Leveling', romaji: 'Solo Leveling' },
                      coverImage: { large: 'https://example.com/sl.jpg' },
                      genres: ['Action'],
                      chapters: 100,
                    },
                  },
                ],
              },
            ],
          });
        }
        if (url.pathname === '/api/library/stats') {
          return ok({
            stats: { mangaActivityHistory: [] },
            statistics: {
              manga: {
                count: 1,
                chaptersRead: 100,
                volumesRead: 0,
                meanScore: 90,
                standardDeviation: 0,
                minutesRead: 500,
                scores: [
                  { score: 70, count: 1 },
                  { score: 90, count: 3 },
                ],
                genres: [{ genre: 'Action', count: 1, meanScore: 90, minutesRead: 500, chaptersRead: 100 }],
                statuses: [{ status: 'COMPLETED', count: 1, meanScore: 90, chaptersRead: 100 }],
                formats: [{ format: 'MANGA', count: 1 }],
                countries: [{ country: 'KR', count: 1 }],
              },
            },
          });
        }
        return ok({});
      }),
    );

    const { container, unmount } = renderWithProviders(
      <Details seriesId="105398" source="AniList" onNavigate={vi.fn()} onBack={vi.fn()} />,
      appQueryClient,
    );

    const infoTab = await screen.findByRole('button', { name: 'Info' });
    fireEvent.click(infoTab);

    const scoreHeading = await screen.findByText('Score Distribution');
    const scoreCard = scoreHeading.closest('.card') as HTMLElement;
    expect(scoreCard).toBeTruthy();

    // Definite-height flex track structure
    const chartRow = scoreCard.querySelector('.h-36.items-stretch') as HTMLElement;
    expect(chartRow).toBeTruthy();
    const columns = Array.from(chartRow.children) as HTMLElement[];
    expect(columns).toHaveLength(4);
    for (const col of columns) {
      expect(col.className).toContain('h-full');
      expect(col.className).toContain('flex-1');
      const track = col.firstElementChild as HTMLElement;
      expect(track.className).toContain('w-full');
      expect(track.className).toContain('flex-1');
      expect(track.className).toContain('items-end');
    }

    // Zero-vote bar stays minimal 2px baseline (not 8% height)
    const zeroTrackBar = columns[0].firstElementChild?.firstElementChild as HTMLElement;
    expect(zeroTrackBar.className).toContain('h-[2px]');
    expect(zeroTrackBar.style.height).toBe('');

    // Peak readout initially shows highest bucket (80: 450 users)
    expect(scoreCard.textContent).toContain('Peak:');
    expect(scoreCard.textContent).toContain('Score 80');
    expect(scoreCard.textContent).toContain('450');

    // Tapping/clicking another column updates the selected readout
    fireEvent.click(columns[1]);
    expect(scoreCard.textContent).toContain('Selected:');
    expect(scoreCard.textContent).toContain('Score 50');
    expect(scoreCard.textContent).toContain('120');

    // Screen-reader list exists
    expect(scoreCard.querySelector('ul.sr-only')?.textContent).toContain('Score 80: 450 users');

    unmount();
    appQueryClient.clear();

    // Empty / all-zero score distribution renders fallback text
    currentMediaId = 105399;
    const emptyRender = renderWithProviders(
      <Details seriesId="105399" source="AniList" onNavigate={vi.fn()} onBack={vi.fn()} />,
      appQueryClient,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Info' }));
    expect(await screen.findByText('No score data available.')).toBeInTheDocument();
    emptyRender.unmount();

    // Library Stats score distribution still renders cleanly
    setStoredToken('account-jwt');
    anilistApi.token = 'account-jwt';
    renderWithProviders(<Library user={{ id: 1, name: 'Tester' }} onNavigate={vi.fn()} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Stats' }));
    expect(await screen.findByText('Scores you give')).toBeInTheDocument();
    expect(screen.getByText('Score spread')).toBeInTheDocument();
    expect(container).toBeTruthy();
  });

  it('Details.tsx shows live queued/downloading progress from useDownloadQueue and transitions to downloaded', async () => {
    let jobsState: Array<Record<string, unknown>> = [];
    let downloadedChaptersState: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://127.0.0.1:3001');
        if (url.pathname === '/api/auth/guest') {
          return ok({ token: 'guest-token-2' });
        }
        if (url.pathname === '/api/manga/provider') {
          return ok({
            id: 'https://asuracomic.net/series/solo-leveling',
            title: 'Solo Leveling',
            description: 'Arise.',
            image: 'https://example.com/cover.jpg',
            status: 'Ongoing',
            providerMangaId: 77,
            chapters: [
              {
                chapterNumber: '1',
                chapterTitle: 'Chapter 1',
                chapterUrl: 'https://asuracomic.net/series/solo-leveling/chapter/1',
                releaseDate: 'Today',
              },
            ],
          });
        }
        if (url.pathname === '/api/manga/provider/mapping') {
          return jsonResponse(404, { success: false, error: { code: 'NOT_FOUND', message: 'No mapping' } });
        }
        if (url.pathname === '/api/downloads' && init?.method === 'POST') {
          const job = {
            id: 'job-1',
            provider: Providers.AsuraScans,
            providerSeriesId: 'https://asuracomic.net/series/solo-leveling',
            providerMangaId: 77,
            chapterNumber: '1',
            seriesTitle: 'Solo Leveling',
            status: 'queued',
            attempts: 0,
            maxAttempts: 3,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          jobsState = [job];
          return ok(job);
        }
        if (url.pathname === '/api/downloads') {
          return ok({ jobs: jobsState });
        }
        if (url.pathname === '/api/downloads/series/77') {
          return ok({
            providerMangaId: 77,
            provider: Providers.AsuraScans,
            providerSeriesId: 'https://asuracomic.net/series/solo-leveling',
            title: 'Solo Leveling',
            image: 'https://example.com/cover.jpg',
            hasCover: true,
            chapters: downloadedChaptersState,
          });
        }
        return ok({});
      }),
    );

    renderWithProviders(
      <Details
        seriesId="https://asuracomic.net/series/solo-leveling"
        source={Providers.AsuraScans}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
      />,
      appQueryClient,
    );

    const downloadBtn = await screen.findByRole('button', { name: 'Download' });
    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    // Queued state + Cancel action
    expect(await screen.findByText('Queued')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    // Advance job to downloading 4/28 and refetch queue
    jobsState = [
      {
        ...jobsState[0],
        status: 'downloading',
        progress: { current: 4, total: 28 },
        updatedAt: Date.now() + 100,
      },
    ];
    await act(async () => {
      await appQueryClient.invalidateQueries({ queryKey: ['download-queue'] });
    });

    expect(await screen.findByText('Downloading 4/28')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    // Complete job -> transitions to downloaded with Read / Save PDF / Delete
    downloadedChaptersState = [
      {
        id: 501,
        providerMangaId: 77,
        chapterNumber: '1',
        chapterTitle: 'Chapter 1',
        fileName: 'chapter-1.pdf',
        relativePath: 'asurascans/solo-leveling/chapter-1.pdf',
        fileSizeBytes: 2_000_000,
        totalPages: 28,
        downloadedAt: Math.floor(Date.now() / 1000),
        hasLocalPages: true,
      },
    ];
    jobsState = [
      {
        ...jobsState[0],
        status: 'completed',
        downloadId: 501,
        progress: { current: 28, total: 28 },
        updatedAt: Date.now() + 200,
      },
    ];
    await act(async () => {
      await appQueryClient.invalidateQueries({ queryKey: ['download-queue'] });
    });

    expect(await screen.findByText('downloaded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Read' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save PDF' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete chapter 1' })).toBeInTheDocument();
  });

  it('Library.tsx Downloads tab opens local series without scraper calls, exports PDF via ticket without JWT in URL, and deletes a chapter', async () => {
    const requestedPaths: string[] = [];
    const openedUrls: string[] = [];
    window.open = vi.fn((url?: string | URL) => {
      if (url) openedUrls.push(String(url));
      return null;
    }) as typeof window.open;

    let seriesChapters = [
      {
        id: 901,
        providerMangaId: 55,
        chapterNumber: '12',
        chapterTitle: 'Awakening',
        fileName: 'ch-12.pdf',
        relativePath: 'asurascans/omniscient/ch-12.pdf',
        fileSizeBytes: 4_500_000,
        totalPages: 34,
        downloadedAt: Math.floor(Date.now() / 1000),
        hasLocalPages: true,
      },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://127.0.0.1:3001');
        requestedPaths.push(`${init?.method ?? 'GET'} ${url.pathname}`);
        if (url.pathname === '/api/auth/guest') {
          return ok({ token: 'secret-device-jwt-should-not-leak' });
        }
        if (url.pathname === '/api/library') {
          return ok({ lists: [] });
        }
        if (url.pathname === '/api/downloads') {
          return ok({ jobs: [] });
        }
        if (url.pathname === '/api/downloads/library') {
          return ok({
            items:
              seriesChapters.length > 0
                ? [
                    {
                      providerMangaId: 55,
                      provider: Providers.AsuraScans,
                      providerSeriesId: 'omniscient-reader',
                      title: 'Omniscient Reader',
                      image: 'https://example.com/orv.jpg',
                      chapterCount: seriesChapters.length,
                      totalSizeBytes: 4_500_000,
                      latestDownloadedAt: Math.floor(Date.now() / 1000),
                      hasCover: true,
                    },
                  ]
                : [],
          });
        }
        if (url.pathname === '/api/downloads/series/55') {
          return ok({
            providerMangaId: 55,
            provider: Providers.AsuraScans,
            providerSeriesId: 'omniscient-reader',
            title: 'Omniscient Reader',
            image: 'https://example.com/orv.jpg',
            hasCover: true,
            chapters: seriesChapters,
          });
        }
        if (url.pathname === '/api/downloads/901/ticket' && init?.method === 'POST') {
          return ok({ ticket: 'one-time-ticket-abc', expiresAt: Date.now() + 60_000 });
        }
        if (url.pathname === '/api/downloads/chapters/901' && init?.method === 'DELETE') {
          seriesChapters = [];
          return ok({ deleted: true });
        }
        return ok({});
      }),
    );

    const onNavigate = vi.fn();
    renderWithProviders(<Library user={null} onNavigate={onNavigate} />);

    const downloadsTab = await screen.findByRole('tab', { name: /Downloads/i });
    fireEvent.click(downloadsTab);

    const seriesCard = await screen.findByRole('button', { name: /Omniscient Reader/i });
    const coverImg = seriesCard.querySelector('img') as HTMLImageElement;
    expect(coverImg.src).toContain('/api/downloads/series/55/cover');

    fireEvent.click(seriesCard);

    expect(await screen.findByText(/Chapter 12 · Awakening/i)).toBeInTheDocument();
    // Zero upstream scraper calls made
    expect(requestedPaths.some((p) => p.includes('/api/manga'))).toBe(false);

    // Save PDF uses ticket URL with zero JWT token
    fireEvent.click(screen.getByRole('button', { name: 'Save PDF' }));
    await waitFor(() => expect(openedUrls).toHaveLength(1));
    expect(openedUrls[0]).toContain('/api/downloads/901/file');
    expect(openedUrls[0]).toContain('ticket=one-time-ticket-abc');
    expect(openedUrls[0]).toContain('download=1');
    expect(openedUrls[0]).not.toContain('token=');
    expect(openedUrls[0]).not.toContain('secret-device-jwt');

    // Read offline navigates with downloadId
    fireEvent.click(screen.getByRole('button', { name: 'Read offline' }));
    expect(onNavigate).toHaveBeenCalledWith(
      'reader',
      expect.objectContaining({
        downloadId: 901,
        providerMangaId: 55,
      }),
    );

    // Delete downloaded chapter (inline confirm)
    fireEvent.click(screen.getByRole('button', { name: 'Delete chapter 12' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete chapter 12' }));

    await waitFor(() => {
      expect(requestedPaths).toContain('DELETE /api/downloads/chapters/901');
    });
    expect(await screen.findByText('No downloaded chapters left in this series.')).toBeInTheDocument();
  });

  it('Reader.tsx loads local pages offline from /api/downloads/:id/pages and shows Save PDF on mobile viewports', async () => {
    const requestedPaths: string[] = [];
    const openedUrls: string[] = [];
    window.open = vi.fn((url?: string | URL) => {
      if (url) openedUrls.push(String(url));
      return null;
    }) as typeof window.open;

    // Simulate mobile viewport (<768px)
    window.matchMedia = vi.fn((query: string): MediaQueryList => ({
      matches: query.includes('max-width: 767px'),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    }));

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://127.0.0.1:3001');
        requestedPaths.push(`${init?.method ?? 'GET'} ${url.pathname}`);
        if (url.pathname === '/api/auth/guest') {
          return ok({ token: 'device-mobile-jwt' });
        }
        if (url.pathname === '/api/downloads/303/pages') {
          return ok({
            downloadId: 303,
            chapterNumber: '7',
            chapterTitle: 'Offline Test',
            pages: [
              { pageNumber: 1, url: '/api/downloads/303/pages/1?ticket=page-t1' },
              { pageNumber: 2, url: '/api/downloads/303/pages/2?ticket=page-t2' },
            ],
          });
        }
        if (url.pathname === '/api/downloads/series/88') {
          return ok({
            providerMangaId: 88,
            provider: Providers.AsuraScans,
            providerSeriesId: 'solo-leveling',
            title: 'Solo Leveling',
            image: null,
            hasCover: false,
            chapters: [
              {
                id: 303,
                providerMangaId: 88,
                chapterNumber: '7',
                chapterTitle: 'Offline Test',
                downloadedAt: Math.floor(Date.now() / 1000),
                hasLocalPages: true,
              },
            ],
          });
        }
        if (url.pathname === '/api/downloads/303/ticket' && init?.method === 'POST') {
          return ok({ ticket: 'mobile-pdf-ticket', expiresAt: Date.now() + 60_000 });
        }
        return ok({});
      }),
    );

    renderWithProviders(
      <Reader
        data={{
          chapterId: 'download-303',
          seriesId: 'solo-leveling',
          providerSeriesId: 'solo-leveling',
          providerMangaId: 88,
          downloadId: 303,
          chapterNumber: 7,
          seriesTitle: 'Solo Leveling',
          source: Providers.AsuraScans,
          chapters: [
            { id: 'download-303', number: '7', title: 'Chapter 7', date: 'Today', url: '' },
          ],
        }}
        onBack={vi.fn()}
        onNavigate={vi.fn()}
      />,
    );

    const page1 = (await screen.findByAltText('Page 1')) as HTMLImageElement;
    expect(page1.src).toContain('/api/downloads/303/pages/1?ticket=page-t1');
    expect(screen.getByText('Offline')).toBeInTheDocument();

    // Did not hit online scraper chapter endpoint
    expect(requestedPaths.some((p) => p.includes('/api/chapters/'))).toBe(false);

    // Save PDF button is rendered and visible (not hidden on mobile)
    const savePdfBtn = screen.getByRole('button', { name: 'Save PDF' });
    expect(savePdfBtn.className).not.toContain('hidden');
    fireEvent.click(savePdfBtn);

    await waitFor(() => expect(openedUrls).toHaveLength(1));
    expect(openedUrls[0]).toContain('/api/downloads/303/file');
    expect(openedUrls[0]).toContain('ticket=mobile-pdf-ticket');
    expect(openedUrls[0]).not.toContain('token=');
  });
});

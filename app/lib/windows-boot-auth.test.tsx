import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { LazyMotion, MotionConfig, domMax } from 'framer-motion';
import Home from '../pages/Home';
import AniListConnect from '../components/AniListConnect';
import { useAuthBootstrap } from '../hooks/useAuthBootstrap';
import { useRedirectGuard } from '../hooks/useRedirectGuard';
import { anilistApi } from './anilist';
import { api } from './api';
import {
  apiRequest,
  getApiUrl,
  getRuntimeInternalToken,
  getStoredToken,
  setRuntimeApiUrl,
  setRuntimeInternalToken,
  setStoredToken,
} from './api-client';
import {
  initDesktopApiBridge,
  resetApiReadyForTests,
} from './api-ready';
import { desktopApi, type ApiStatusPayload } from './desktop';
import { Providers } from './providers';
import { queryClient } from './query-client';

const DEFAULT_FILTERS = {
  format: 'All',
  status: 'All',
  genre: 'All',
  country: 'All',
  sort: 'Popularity',
};

const originalFetch = globalThis.fetch;
const originalIsAvailable = desktopApi.isAvailable;

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(
    JSON.stringify({
      success: status >= 200 && status < 300,
      ...(status >= 200 && status < 300 ? { data } : { error: data }),
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('Windows Desktop Boot Readiness, Auth & Search Timeouts', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    localStorage.clear();
    sessionStorage.clear();
    setRuntimeApiUrl(null);
    setRuntimeInternalToken(null);
    setStoredToken(null);
    anilistApi.token = null;
    (desktopApi as { isAvailable: boolean }).isAvailable = false;
    resetApiReadyForTests();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    (desktopApi as { isAvailable: boolean }).isAvailable = originalIsAvailable;
    resetApiReadyForTests();
    setRuntimeApiUrl(null);
    setRuntimeInternalToken(null);
    setStoredToken(null);
    anilistApi.token = null;
    vi.restoreAllMocks();
  });

  it('waits cleanly on cold desktop start until manverse:api-status ready, updates runtimeApiUrl, and renders Home manga', async () => {
    (desktopApi as { isAvailable: boolean }).isAvailable = true;
    resetApiReadyForTests();

    const callOrder: string[] = [];
    let emitApiStatus: ((status: ApiStatusPayload) => void) | null = null;
    vi.spyOn(desktopApi, 'onApiStatus').mockImplementation((cb) => {
      callOrder.push('onApiStatus');
      emitApiStatus = cb;
      return () => {
        emitApiStatus = null;
      };
    });
    vi.spyOn(desktopApi, 'getBootstrapState').mockImplementation(async () => {
      callOrder.push('getBootstrapState');
      return {
        apiUrl: 'http://127.0.0.1:3001',
        internalToken: 'boot-internal-token',
        apiReady: false,
        isMaximized: false,
        authToken: null,
        lanEnabled: false,
      };
    });

    const fetchedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (url.includes('/api/anilist/trending')) {
        return jsonResponse({
          media: [
            {
              id: 105398,
              title: { romaji: 'Solo Leveling', english: 'Solo Leveling' },
              coverImage: { large: 'https://example.com/sl.jpg' },
              status: 'FINISHED',
              averageScore: 87,
              chapters: 179,
              format: 'MANGA',
              genres: ['Action'],
            },
          ],
        });
      }
      if (url.includes('/api/anilist/popular')) {
        return jsonResponse({
          media: [
            {
              id: 30013,
              title: { romaji: 'One Piece', english: 'One Piece' },
              coverImage: { large: 'https://example.com/op.jpg' },
              status: 'RELEASING',
              averageScore: 92,
              chapters: null,
              format: 'MANGA',
              genres: ['Adventure'],
            },
          ],
        });
      }
      if (url.includes('/api/library')) {
        return jsonResponse({ lists: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domMax}>
          <QueryClientProvider client={queryClient}>
            <Home
              onNavigate={vi.fn()}
              user={null}
              globalSearchQuery=""
              globalFilters={DEFAULT_FILTERS}
              globalSearchSource="AniList"
              toggleFilters={vi.fn()}
            />
          </QueryClientProvider>
        </LazyMotion>
      </MotionConfig>,
    );

    await waitFor(() => {
      expect(emitApiStatus).not.toBeNull();
    });

    expect(callOrder.indexOf('onApiStatus')).toBeLessThan(callOrder.indexOf('getBootstrapState'));
    // Must not fire API fetches or show "No results found." while apiReady is false.
    expect(fetchedUrls).toEqual([]);
    expect(screen.queryByText('No results found.')).toBeNull();

    await act(async () => {
      emitApiStatus!({ state: 'ready', port: 41234 });
    });

    expect(getApiUrl()).toBe('http://127.0.0.1:41234');
    expect(invalidateSpy).toHaveBeenCalled();

    expect((await screen.findAllByText('Solo Leveling')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('One Piece')).length).toBeGreaterThan(0);
    expect(fetchedUrls.some((url) => url.startsWith('http://127.0.0.1:41234/api/anilist/trending'))).toBe(true);
    expect(fetchedUrls.some((url) => url.startsWith('http://127.0.0.1:41234/api/anilist/popular'))).toBe(true);

    // Subsequent sidecar restart updates runtimeApiUrl to the new port.
    await act(async () => {
      emitApiStatus!({ state: 'ready', port: 45678 });
    });
    expect(getApiUrl()).toBe('http://127.0.0.1:45678');
  });

  it('shows inline Retry button in Home if loadDefaultData fails after apiReady and recovers on click', async () => {
    (desktopApi as { isAvailable: boolean }).isAvailable = true;
    resetApiReadyForTests();

    let emitApiStatus: ((status: ApiStatusPayload) => void) | null = null;
    vi.spyOn(desktopApi, 'onApiStatus').mockImplementation((cb) => {
      emitApiStatus = cb;
      return () => {};
    });
    vi.spyOn(desktopApi, 'getBootstrapState').mockResolvedValue({
      apiUrl: 'http://127.0.0.1:41234',
      internalToken: 'tok',
      apiReady: true,
      isMaximized: false,
      authToken: null,
      lanEnabled: false,
    });

    let shouldFail = true;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/library')) {
        return jsonResponse({ lists: [] });
      }
      if (shouldFail) {
        return jsonResponse({ message: 'Sidecar warming up' }, 503);
      }
      return jsonResponse({
        media: [
          {
            id: 500,
            title: { romaji: 'Recovered Manga', english: 'Recovered Manga' },
            coverImage: { large: 'https://example.com/rec.jpg' },
            status: 'RELEASING',
            averageScore: 84,
            chapters: 40,
            format: 'MANGA',
            genres: ['Action'],
          },
        ],
      });
    }) as typeof fetch;

    render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domMax}>
          <QueryClientProvider client={queryClient}>
            <Home
              onNavigate={vi.fn()}
              user={null}
              globalSearchQuery=""
              globalFilters={DEFAULT_FILTERS}
              globalSearchSource="AniList"
              toggleFilters={vi.fn()}
            />
          </QueryClientProvider>
        </LazyMotion>
      </MotionConfig>,
    );

    const retryButton = await screen.findByRole('button', { name: 'Retry' });
    expect(retryButton).toBeInTheDocument();
    expect(emitApiStatus).not.toBeNull();

    shouldFail = false;
    fireEvent.click(retryButton);

    expect((await screen.findAllByText('Recovered Manga')).length).toBeGreaterThan(0);
  });

  it('keeps login unlocked on transient null credential status in useRedirectGuard and resolves once API is ready', async () => {
    (desktopApi as { isAvailable: boolean }).isAvailable = true;
    resetApiReadyForTests();

    let emitApiStatus: ((status: ApiStatusPayload) => void) | null = null;
    vi.spyOn(desktopApi, 'onApiStatus').mockImplementation((cb) => {
      emitApiStatus = cb;
      return () => {};
    });
    vi.spyOn(desktopApi, 'getBootstrapState').mockResolvedValue({
      apiUrl: 'http://127.0.0.1:41234',
      internalToken: 'tok',
      apiReady: false,
      isMaximized: false,
      authToken: null,
      lanEnabled: false,
    });
    vi.spyOn(desktopApi, 'getLanInfo').mockResolvedValue({
      enabled: false,
      host: null,
      uiPort: 3000,
      apiPort: 41234,
      uiUrl: 'http://127.0.0.1:3000',
      apiUrl: 'http://127.0.0.1:41234',
      bindHost: '127.0.0.1',
      addresses: [],
      uiRunning: false,
      apiRunning: true,
    });

    let apiOnline = false;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/anilist/status')) {
        if (!apiOnline) {
          throw new Error('Connection refused');
        }
        return jsonResponse({
          configured: true,
          source: 'runtime',
          redirectUri: 'http://127.0.0.1:41234/api/auth/anilist/callback',
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const onRestartRequired = vi.fn();
    let latestGuard: ReturnType<typeof useRedirectGuard>['redirectGuard'] = null;
    let refreshFn!: ReturnType<typeof useRedirectGuard>['refreshRedirectGuard'];
    let savedFn!: ReturnType<typeof useRedirectGuard>['handleCredentialsSaved'];

    const Harness: React.FC = () => {
      const guard = useRedirectGuard({
        canManageRedirect: true,
        notify: vi.fn(),
        onRestartRequired,
      });
      latestGuard = guard.redirectGuard;
      refreshFn = guard.refreshRedirectGuard;
      savedFn = guard.handleCredentialsSaved;
      return <div data-testid="blocked">{String(guard.redirectGuard?.blocked ?? 'null')}</div>;
    };

    render(<Harness />);

    await act(async () => {
      await refreshFn({ suppressModal: true });
    });

    expect(latestGuard?.blocked).toBe(false);
    expect(latestGuard?.reason).toBeNull();
    expect(latestGuard?.source).toBeNull();

    // API comes online and emits ready: useRedirectGuard re-checks automatically.
    apiOnline = true;
    await act(async () => {
      emitApiStatus!({ state: 'ready', port: 41234 });
    });

    await waitFor(() => {
      expect(latestGuard?.source).toBe('runtime');
      expect(latestGuard?.blocked).toBe(false);
    });

    // handleCredentialsSaved refreshes runtimeApiUrl and does NOT pop RestartPromptModal when healthy.
    vi.spyOn(desktopApi, 'getApiUrl').mockResolvedValue('http://127.0.0.1:49999');
    vi.spyOn(desktopApi, 'getInternalToken').mockResolvedValue('new-tok');
    vi.spyOn(desktopApi, 'getLanInfo').mockResolvedValue({
      enabled: false,
      host: null,
      uiPort: 3000,
      apiPort: 49999,
      uiUrl: 'http://127.0.0.1:3000',
      apiUrl: 'http://127.0.0.1:49999',
      bindHost: '127.0.0.1',
      addresses: [],
      uiRunning: false,
      apiRunning: true,
    });
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/anilist/status')) {
        return jsonResponse({
          configured: true,
          source: 'runtime',
          redirectUri: 'http://127.0.0.1:49999/api/auth/anilist/callback',
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await act(async () => {
      await savedFn();
    });

    expect(getApiUrl()).toBe('http://127.0.0.1:49999');
    expect(onRestartRequired).not.toHaveBeenCalled();
  });

  it('useAuthBootstrap consumes boot.authToken JWT without calling consumeAuthToken or exchange', async () => {
    (desktopApi as { isAvailable: boolean }).isAvailable = true;
    resetApiReadyForTests();

    const jwtToken = 'header.payload.signature';
    vi.spyOn(desktopApi, 'onApiStatus').mockImplementation(() => () => {});
    vi.spyOn(desktopApi, 'onAuthCallback').mockImplementation(() => () => {});
    vi.spyOn(desktopApi, 'getBootstrapState').mockResolvedValue({
      apiUrl: 'http://127.0.0.1:41234',
      internalToken: 'boot-tok',
      apiReady: true,
      isMaximized: false,
      authToken: jwtToken,
      lanEnabled: false,
    });
    const consumeSpy = vi.spyOn(desktopApi, 'consumeAuthToken').mockResolvedValue('should-not-use');
    const exchangeSpy = vi.spyOn(anilistApi, 'exchangeAuthCode');
    const loadUser = vi.fn().mockResolvedValue(undefined);

    const Harness: React.FC = () => {
      const [isVerifying, setIsVerifying] = useState(false);
      useAuthBootstrap({
        setIsVerifying,
        initializeFromParams: vi.fn(),
        logDesktop: vi.fn(),
        loadUser,
        canManageRedirect: true,
        refreshRedirectGuard: vi.fn().mockResolvedValue(null),
        notify: vi.fn(),
      });
      return <div data-testid="verifying">{String(isVerifying)}</div>;
    };

    render(<Harness />);

    await waitFor(() => {
      expect(loadUser).toHaveBeenCalledTimes(1);
    });
    expect(getStoredToken()).toBe(jwtToken);
    expect(consumeSpy).not.toHaveBeenCalled();
    expect(exchangeSpy).not.toHaveBeenCalled();
  });

  it('useAuthBootstrap exchanges non-JWT boot.authToken and live onAuthCallback deep links via /api/auth/exchange', async () => {
    (desktopApi as { isAvailable: boolean }).isAvailable = true;
    resetApiReadyForTests();

    let emitApiStatus: ((status: ApiStatusPayload) => void) | null = null;
    let emitAuthCallback: ((tokenOrCode: string) => void) | null = null;
    vi.spyOn(desktopApi, 'onApiStatus').mockImplementation((cb) => {
      emitApiStatus = cb;
      return () => {};
    });
    vi.spyOn(desktopApi, 'onAuthCallback').mockImplementation((cb) => {
      emitAuthCallback = cb;
      return () => {};
    });
    vi.spyOn(desktopApi, 'getBootstrapState').mockResolvedValue({
      apiUrl: 'http://127.0.0.1:41234',
      internalToken: 'boot-tok',
      apiReady: false,
      isMaximized: false,
      authToken: 'boot-oauth-code-123',
      lanEnabled: false,
    });

    const exchangedCodes: string[] = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/exchange')) {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { code: string };
        exchangedCodes.push(parsedBody.code);
        return jsonResponse({ token: `jwt.for.${parsedBody.code}` });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const loadUser = vi.fn().mockResolvedValue(undefined);

    const Harness: React.FC = () => {
      const [isVerifying, setIsVerifying] = useState(false);
      useAuthBootstrap({
        setIsVerifying,
        initializeFromParams: vi.fn(),
        logDesktop: vi.fn(),
        loadUser,
        canManageRedirect: true,
        refreshRedirectGuard: vi.fn().mockResolvedValue(null),
        notify: vi.fn(),
      });
      return <div data-testid="verifying">{String(isVerifying)}</div>;
    };

    render(<Harness />);

    await waitFor(() => {
      expect(emitApiStatus).not.toBeNull();
      expect(emitAuthCallback).not.toBeNull();
    });

    // Must wait for API ready before exchanging boot.authToken.
    expect(exchangedCodes).toEqual([]);

    await act(async () => {
      emitApiStatus!({ state: 'ready', port: 41234 });
    });

    await waitFor(() => {
      expect(exchangedCodes).toEqual(['boot-oauth-code-123']);
      expect(loadUser).toHaveBeenCalledTimes(1);
    });
    expect(getStoredToken()).toBe('jwt.for.boot-oauth-code-123');

    // Now simulate a live manverse:// deep link arriving while running.
    await act(async () => {
      emitAuthCallback!('live-deeplink-code-456');
    });

    await waitFor(() => {
      expect(exchangedCodes).toEqual(['boot-oauth-code-123', 'live-deeplink-code-456']);
      expect(loadUser).toHaveBeenCalledTimes(2);
    });
    expect(getStoredToken()).toBe('jwt.for.live-deeplink-code-456');
  });

  it('lazily fetches internal token in sendRequest and uses 60s timeout for MangaFire, Toonily, and MangaGG searches', async () => {
    (desktopApi as { isAvailable: boolean }).isAvailable = true;
    resetApiReadyForTests({ ready: true });
    expect(getRuntimeInternalToken()).toBeNull();

    const getInternalTokenSpy = vi
      .spyOn(desktopApi, 'getInternalToken')
      .mockResolvedValue('lazy-secret-token');

    let capturedInternalHeader: string | null = null;
    const timeoutDurations: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof delay === 'number' && delay >= 30_000) {
        timeoutDurations.push(delay);
      }
      return originalSetTimeout(fn, delay, ...args);
    }) as typeof setTimeout);

    globalThis.fetch = vi.fn(async (_input, init) => {
      capturedInternalHeader = new Headers(init?.headers).get('X-ManVerse-Token');
      return jsonResponse({
        currentPage: 1,
        hasNextPage: false,
        results: [
          {
            id: 'https://example.com/series/1',
            title: 'Test Series',
            image: 'https://example.com/cover.jpg',
          },
        ],
      });
    }) as typeof fetch;

    await apiRequest('/api/health', { skipAuth: true });
    expect(getInternalTokenSpy).toHaveBeenCalledTimes(1);
    expect(capturedInternalHeader).toBe('lazy-secret-token');

    timeoutDurations.length = 0;
    await api.searchProviderSeries('solo-mf', Providers.MangaFire, 1);
    await api.searchProviderSeriesMeta('solo-tn', Providers.Toonily, 1);
    await api.searchProviderSeries('solo-mg', Providers.MangaGG, 1);
    await api.searchProviderSeriesMeta('solo-mf-meta', Providers.MangaFire, 1);
    await api.searchProviderSeriesMeta('solo-mg-meta', Providers.MangaGG, 1);
    await api.searchProviderSeries('solo-tn-list', Providers.Toonily, 1);
    await api.searchProviderSeries('solo-as', Providers.AsuraScans, 1);

    expect(timeoutDurations).toEqual([
      60_000,
      60_000,
      60_000,
      60_000,
      60_000,
      60_000,
      30_000,
    ]);
    setTimeoutSpy.mockRestore();
  });

  it('AniListConnect uses LAN-aware redirect URI, syncs runtimeApiUrl, and confirms redirect after saving keys', async () => {
    (desktopApi as { isAvailable: boolean }).isAvailable = true;
    resetApiReadyForTests({ ready: true });

    vi.spyOn(desktopApi, 'getSettings').mockResolvedValue({
      notifierEnabled: false,
      launchOnStartup: false,
      pollBaseMinutes: 15,
      pollJitterMinutes: 5,
    });
    vi.spyOn(desktopApi, 'getLanInfo').mockResolvedValue({
      enabled: true,
      host: '192.168.1.42',
      uiPort: 3000,
      apiPort: 41234,
      uiUrl: 'http://192.168.1.42:3000',
      apiUrl: 'http://192.168.1.42:41234',
      bindHost: '0.0.0.0',
      addresses: [],
      uiRunning: true,
      apiRunning: true,
    });
    const updateSettingsSpy = vi.spyOn(desktopApi, 'updateSettings').mockResolvedValue({
      notifierEnabled: false,
      launchOnStartup: false,
      pollBaseMinutes: 15,
      pollJitterMinutes: 5,
      anilistClientId: '12345',
      anilistClientSecret: 'secret-abc',
      anilistRedirectUri: 'http://192.168.1.42:41234/api/auth/anilist/callback',
    });
    vi.spyOn(desktopApi, 'getApiUrl').mockResolvedValue('http://127.0.0.1:42222');
    vi.spyOn(desktopApi, 'getInternalToken').mockResolvedValue('updated-token');
    vi.spyOn(anilistApi, 'getCredentialStatus').mockResolvedValue({
      configured: false,
      source: 'none',
    });

    const onCredentialsSaved = vi.fn().mockResolvedValue(undefined);
    render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domMax}>
          <AniListConnect
            open={true}
            onClose={vi.fn()}
            onSignedIn={vi.fn()}
            onCredentialsSaved={onCredentialsSaved}
          />
        </LazyMotion>
      </MotionConfig>,
    );

    expect(
      await screen.findByText('http://192.168.1.42:41234/api/auth/anilist/callback'),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: '12345' } });
    fireEvent.change(screen.getByLabelText('Client Secret'), { target: { value: 'secret-abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));

    await waitFor(() => {
      expect(onCredentialsSaved).toHaveBeenCalledTimes(1);
    });
    expect(updateSettingsSpy).toHaveBeenCalledWith({
      anilistClientId: '12345',
      anilistClientSecret: 'secret-abc',
      anilistRedirectUri: 'http://192.168.1.42:41234/api/auth/anilist/callback',
    });
    expect(getApiUrl()).toBe('http://127.0.0.1:42222');
    expect(localStorage.getItem('manverse_anilist_redirect_confirmed')).toBe(
      'http://192.168.1.42:41234/api/auth/anilist/callback',
    );
    // Avoid unused import lint warning for initDesktopApiBridge if called directly in other tests.
    await initDesktopApiBridge();
  });

  it('shows Browser missing immediately for Toonily and MangaGG when scraper capabilities report no browser without firing searches to them', async () => {
    (desktopApi as { isAvailable: boolean }).isAvailable = false;
    resetApiReadyForTests();

    vi.spyOn(api, 'getScraperHealth').mockResolvedValue({
      updatedAt: new Date().toISOString(),
      total: 0,
      success: 0,
      failed: 0,
      avgDurationMs: 0,
      providers: [],
      recentErrors: [],
      capabilities: {
        browserAvailable: false,
        browserName: null,
        solverMode: 'auto',
        flareSolverrReachable: false,
        checkedAt: new Date().toISOString(),
        providers: [
          {
            provider: Providers.AsuraScans,
            mode: 'http',
            requiresBrowser: false,
            available: true,
          },
          {
            provider: Providers.Toonily,
            mode: 'challenge',
            requiresBrowser: true,
            available: false,
            reason:
              'Requires Google Chrome, Microsoft Edge, or Brave installed locally (or FlareSolverr).',
          },
          {
            provider: Providers.MangaGG,
            mode: 'challenge',
            requiresBrowser: true,
            available: false,
            reason:
              'Requires Google Chrome, Microsoft Edge, or Brave installed locally (or FlareSolverr).',
          },
          {
            provider: Providers.MangaFire,
            mode: 'browser',
            requiresBrowser: true,
            available: false,
            reason:
              'Requires Google Chrome, Microsoft Edge, or Brave installed locally (or PUPPETEER_EXECUTABLE_PATH).',
          },
        ],
      },
    });
    vi.spyOn(api, 'getScraperQueueSnapshot').mockResolvedValue({
      limits: {
        enabled: false,
        globalLimit: 6,
        providerLimits: {
          AsuraScans: 2,
          Toonily: 1,
          MangaGG: 1,
          MangaFire: 1,
        },
      },
      defaults: {
        enabled: false,
        globalLimit: 6,
        providerLimits: {
          AsuraScans: 2,
          Toonily: 1,
          MangaGG: 1,
          MangaFire: 1,
        },
      },
      status: {
        updatedAt: new Date().toISOString(),
        global: { limit: 6, active: 0, queued: 0 },
        providers: [],
      },
    });
    const searchedProviders: string[] = [];
    vi.spyOn(api, 'searchProviderSeriesMeta').mockImplementation(async (query, providerId) => {
      searchedProviders.push(providerId);
      return {
        currentPage: 1,
        hasNextPage: false,
        results: [
          {
            id: `${providerId}:solo`,
            title: query,
            image: 'https://example.com/asura.jpg',
            rating: '9.0',
            status: 'RELEASING',
            latestChapter: 'Ch. 1',
            type: 'Manhwa',
            genres: [],
            source: providerId,
          },
        ],
      };
    });

    render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={domMax}>
          <QueryClientProvider client={queryClient}>
            <Home
              onNavigate={vi.fn()}
              user={null}
              globalSearchQuery="Solo"
              globalFilters={DEFAULT_FILTERS}
              globalSearchSource="AllProviders"
            />
          </QueryClientProvider>
        </LazyMotion>
      </MotionConfig>,
    );

    await waitFor(() => {
      expect(screen.getAllByText('Browser missing').length).toBeGreaterThanOrEqual(2);
    });
    expect(
      screen.getAllByText(/Requires Google Chrome, Microsoft Edge, or Brave/i).length,
    ).toBeGreaterThan(0);
    expect(searchedProviders).toEqual([Providers.AsuraScans]);
  });
});

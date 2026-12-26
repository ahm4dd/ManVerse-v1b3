import React, { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionConfig, LazyMotion, domMax } from 'framer-motion';
import { anilistApi } from './anilist';
import { getStoredToken, setCustomApiUrl, setRuntimeApiUrl, setStoredToken } from './api-client';
import { onLoginPairingRequested, startAniListSignIn } from './connect';
import { useAuthBootstrap } from '../hooks/useAuthBootstrap';
import { useRedirectGuard } from '../hooks/useRedirectGuard';
import LoginBanner from '../components/LoginBanner';
import AniListConnect from '../components/AniListConnect';
import TopNavActions from '../components/TopNavActions';
import Login from '../pages/Login';

const originalLocationDescriptor = Object.getOwnPropertyDescriptor(window, 'location');
const originalFetch = globalThis.fetch;

function mockWindowLocation(url: string) {
  const parsed = new URL(url);
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: parsed.origin,
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      host: parsed.host,
      port: parsed.port,
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
      href: parsed.href,
      assign: vi.fn(),
      replace: vi.fn(),
      reload: vi.fn(),
    },
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(
    JSON.stringify({
      success: status >= 200 && status < 300,
      ...(status >= 200 && status < 300 ? { data } : { error: data }),
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('Web/LAN AniList OAuth & Pairing Integration', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    setRuntimeApiUrl(null);
    setCustomApiUrl(null);
    setStoredToken(null);
    anilistApi.token = null;
    delete (window as Window & { manverse?: unknown }).manverse;
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    if (originalLocationDescriptor) {
      Object.defineProperty(window, 'location', originalLocationDescriptor);
    }
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  describe('useRedirectGuard', () => {
    const runGuardWithStatus = async (status: {
      configured: boolean;
      source: 'env' | 'runtime' | 'none';
      redirectUri?: string;
    }) => {
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/auth/anilist/status')) {
          return jsonResponse(status);
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      let latestGuard: ReturnType<typeof useRedirectGuard>['redirectGuard'] = null;
      let refreshFn!: ReturnType<typeof useRedirectGuard>['refreshRedirectGuard'];

      const Harness: React.FC = () => {
        const guard = useRedirectGuard({
          canManageRedirect: false,
          notify: vi.fn(),
          onRestartRequired: vi.fn(),
        });
        latestGuard = guard.redirectGuard;
        refreshFn = guard.refreshRedirectGuard;
        return null;
      };

      render(<Harness />);
      await act(async () => {
        await refreshFn({ suppressModal: true });
      });
      return latestGuard;
    };

    it('does not block OAuth when configured=true and redirectUri is unset (dynamic callback)', async () => {
      mockWindowLocation('http://100.80.1.2:3001/');
      const guard = await runGuardWithStatus({
        configured: true,
        source: 'env',
        redirectUri: undefined,
      });
      expect(guard?.blocked).toBe(false);
      expect(guard?.mismatch).toBe(false);
      expect(guard?.reason).toBeNull();
    });

    it('does not block OAuth on remote browser when redirectUri is a non-loopback HTTP/HTTPS URL', async () => {
      mockWindowLocation('http://100.80.1.2:3001/');
      const guard = await runGuardWithStatus({
        configured: true,
        source: 'runtime',
        redirectUri: 'https://manverse.example.com/api/auth/anilist/callback',
      });
      expect(guard?.blocked).toBe(false);
      expect(guard?.mismatch).toBe(false);
      expect(guard?.reason).toBeNull();
    });

    it('blocks OAuth on remote browser when redirectUri points to a loopback host', async () => {
      mockWindowLocation('http://192.168.1.50:3001/');
      for (const loopbackUrl of [
        'http://127.0.0.1:3001/api/auth/anilist/callback',
        'http://localhost:3001/api/auth/anilist/callback',
        'http://[::1]:3001/api/auth/anilist/callback',
        'http://0.0.0.0:3001/api/auth/anilist/callback',
      ]) {
        const guard = await runGuardWithStatus({
          configured: true,
          source: 'runtime',
          redirectUri: loopbackUrl,
        });
        expect(guard?.blocked).toBe(true);
        expect(guard?.mismatch).toBe(true);
        expect(guard?.reason).toBe('mismatch');
      }
    });

    it('preserves mismatch blocking on loopback browser when configured redirect differs', async () => {
      mockWindowLocation('http://localhost:3000/');
      const guard = await runGuardWithStatus({
        configured: true,
        source: 'runtime',
        redirectUri: 'http://127.0.0.1:9999/api/auth/anilist/callback',
      });
      expect(guard?.blocked).toBe(true);
      expect(guard?.mismatch).toBe(true);
      expect(guard?.reason).toBe('mismatch');
    });
  });

  describe('useAuthBootstrap in React.StrictMode', () => {
    it('exchanges ?code= exactly once across StrictMode double-mount, calls loadUser, and clears isVerifying', async () => {
      window.history.replaceState(null, '', '/?code=strict-oauth-code-12345');
      const fetchCalls: string[] = [];
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        fetchCalls.push(url);
        if (url.includes('/api/auth/exchange')) {
          return jsonResponse({ token: 'session-jwt-from-exchange' });
        }
        if (url.includes('/api/auth/anilist/status')) {
          return jsonResponse({ configured: true, source: 'env' });
        }
        if (url.includes('/api/anilist/me')) {
          return jsonResponse({ id: 42, name: 'StrictTester' });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      const loadUser = vi.fn().mockResolvedValue(undefined);
      const initializeFromParams = vi.fn((params: URLSearchParams) => {
        const q = params.toString();
        window.history.replaceState(null, '', q ? `/?${q}` : '/');
      });

      const Harness: React.FC = () => {
        const [isVerifying, setIsVerifying] = useState(false);
        useAuthBootstrap({
          setIsVerifying,
          initializeFromParams,
          logDesktop: vi.fn(),
          loadUser,
          canManageRedirect: true,
          refreshRedirectGuard: vi.fn().mockResolvedValue(null),
          notify: vi.fn(),
        });
        return <div data-testid="verifying">{String(isVerifying)}</div>;
      };

      render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );

      await waitFor(() => {
        expect(loadUser).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('verifying')).toHaveTextContent('false');
      });

      const exchangeCalls = fetchCalls.filter((u) => u.includes('/api/auth/exchange'));
      expect(exchangeCalls).toHaveLength(1);
      expect(getStoredToken()).toBe('session-jwt-from-exchange');
      expect(window.location.search).not.toContain('code=');
    });

    it('claims #pair= exactly once across StrictMode double-mount and cleans hash via replaceState', async () => {
      window.history.replaceState(null, '', '/?view=home#pair=ABCD-EFGH');
      const claimedBodies: string[] = [];
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/auth/pair/claim')) {
          claimedBodies.push(String(init?.body ?? ''));
          return jsonResponse({ token: 'session-jwt-from-pair' });
        }
        if (url.includes('/api/auth/anilist/status')) {
          return jsonResponse({ configured: true, source: 'runtime' });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      const loadUser = vi.fn().mockResolvedValue(undefined);
      const notify = vi.fn();
      const initializeFromParams = vi.fn((params: URLSearchParams) => {
        const q = params.toString();
        window.history.replaceState(null, '', q ? `/?${q}` : '/');
      });

      const Harness: React.FC = () => {
        const [isVerifying, setIsVerifying] = useState(false);
        useAuthBootstrap({
          setIsVerifying,
          initializeFromParams,
          logDesktop: vi.fn(),
          loadUser,
          canManageRedirect: false,
          refreshRedirectGuard: vi.fn().mockResolvedValue(null),
          notify,
        });
        return <div data-testid="verifying">{String(isVerifying)}</div>;
      };

      render(
        <StrictMode>
          <Harness />
        </StrictMode>,
      );

      await waitFor(() => {
        expect(loadUser).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('verifying')).toHaveTextContent('false');
      });

      expect(claimedBodies).toEqual([JSON.stringify({ code: 'ABCD-EFGH' })]);
      expect(getStoredToken()).toBe('session-jwt-from-pair');
      expect(window.location.hash).toBe('');
      expect(notify).toHaveBeenCalledWith('Connected to your AniList account.', 'success');
    });
  });

  describe('requestSignIn URL handling', () => {
    it('preserves split custom Server URL instead of overwriting hostname with window.location.hostname', async () => {
      mockWindowLocation('https://app.manverse.example.com/');
      setCustomApiUrl('https://api.manverse.example.com');

      const requestedUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        requestedUrls.push(url);
        if (url.includes('/api/auth/anilist/status')) {
          return jsonResponse({ configured: true, source: 'env' });
        }
        if (url.includes('/api/auth/anilist/login')) {
          return jsonResponse({ authUrl: 'https://anilist.co/api/v2/oauth/authorize?client_id=1' });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      await anilistApi.requestSignIn(false);

      const loginCall = requestedUrls.find((u) => u.includes('/api/auth/anilist/login'));
      expect(loginCall).toBeTruthy();
      const parsedLogin = new URL(loginCall!);
      expect(parsedLogin.origin).toBe('https://api.manverse.example.com');
      expect(parsedLogin.searchParams.get('redirectUri')).toBe(
        'https://api.manverse.example.com/api/auth/anilist/callback',
      );
      expect(parsedLogin.searchParams.get('returnTo')).toBe('https://app.manverse.example.com');
    });

    it('rewrites loopback Server URL to remote window.location.hostname on LAN', async () => {
      mockWindowLocation('http://192.168.1.50:3000/');
      setRuntimeApiUrl('http://localhost:3001');

      const requestedUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        requestedUrls.push(url);
        if (url.includes('/api/auth/anilist/status')) {
          return jsonResponse({ configured: true, source: 'env' });
        }
        if (url.includes('/api/auth/anilist/login')) {
          return jsonResponse({ authUrl: 'https://anilist.co/api/v2/oauth/authorize?client_id=1' });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      await anilistApi.requestSignIn(false);

      const loginCall = requestedUrls.find((u) => u.includes('/api/auth/anilist/login'));
      expect(loginCall).toBeTruthy();
      const parsedLogin = new URL(loginCall!);
      expect(parsedLogin.searchParams.get('redirectUri')).toBe(
        'http://192.168.1.50:3001/api/auth/anilist/callback',
      );
    });
  });

  describe('Login, Connect, Banner & TopNav pairing UX', () => {
    it('extracts pairing token from pasted #pair= and ?pair= URLs in Login.tsx and claims via HTTP fetch', async () => {
      const claimPayloads: string[] = [];
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/auth/pair/claim')) {
          claimPayloads.push(String(init?.body ?? ''));
          return jsonResponse({ token: 'paired-jwt-token' });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      const onLoginSuccess = vi.fn();
      render(<Login onLoginSuccess={onLoginSuccess} />);

      const input = screen.getByLabelText('Device pairing code') as HTMLInputElement;
      fireEvent.change(input, {
        target: { value: 'http://192.168.1.50:3001/#pair=ABCD-EFGH' },
      });
      expect(input.value).toBe('ABCD-EFGH');

      fireEvent.click(screen.getByRole('button', { name: 'Pair device' }));

      await waitFor(() => {
        expect(onLoginSuccess).toHaveBeenCalledTimes(1);
      });
      expect(claimPayloads).toEqual([JSON.stringify({ code: 'ABCD-EFGH' })]);
      expect(getStoredToken()).toBe('paired-jwt-token');

      fireEvent.change(input, {
        target: { value: 'http://192.168.1.50:3001/?pair=WXYZ-1234' },
      });
      expect(input.value).toBe('WXYZ-1234');
    });

    it('routes remote loopback-blocked web browsers to pairing instead of full reload in startAniListSignIn and LoginBanner', async () => {
      mockWindowLocation('http://192.168.1.50:3001/');
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/auth/anilist/status')) {
          return jsonResponse({
            configured: true,
            source: 'runtime',
            redirectUri: 'http://127.0.0.1:3001/api/auth/anilist/callback',
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      const pairingEvents: number[] = [];
      const unsubscribe = onLoginPairingRequested(() => pairingEvents.push(1));

      try {
        await startAniListSignIn();
        expect(pairingEvents).toHaveLength(1);

        render(<LoginBanner />);
        fireEvent.click(screen.getByRole('button', { name: 'Connect AniList' }));

        await waitFor(() => {
          expect(pairingEvents).toHaveLength(2);
        });
        expect(window.location.assign).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
      }
    });

    it('shows pairing CTA in AniListConnect and TopNavActions when remote browser cannot use host OAuth', async () => {
      mockWindowLocation('http://192.168.1.50:3001/');
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/auth/anilist/status')) {
          return jsonResponse({
            configured: true,
            source: 'runtime',
            redirectUri: 'http://127.0.0.1:3001/api/auth/anilist/callback',
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      const onClose = vi.fn();
      const onOpenPairing = vi.fn();
      render(
        <MotionConfig reducedMotion="always">
          <LazyMotion features={domMax}>
            <AniListConnect
              open={true}
              onClose={onClose}
              onSignedIn={vi.fn()}
              onOpenPairing={onOpenPairing}
            />
          </LazyMotion>
        </MotionConfig>,
      );

      const pairButton = await screen.findByRole('button', {
        name: 'Connect with pairing code',
      });
      fireEvent.click(pairButton);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onOpenPairing).toHaveBeenCalledTimes(1);

      const onNavigateLogin = vi.fn();
      render(
        <MotionConfig reducedMotion="always">
          <LazyMotion features={domMax}>
            <TopNavActions
              user={null}
              theme="obsidian"
              prefersReducedMotion={true}
              baseThemes={[{ id: 'obsidian', name: 'Obsidian', color: '#000' }]}
              customThemes={[]}
              activeCustomThemeId={null}
              themePrimaryColor="#fff"
              showThemeMenu={false}
              showNotifications={false}
              showProfileMenu={false}
              showLoginMenu={true}
              syncLoading={false}
              syncPending={0}
              loginBlocked={true}
              loginBlockMessage="AniList login is locked to localhost on the host PC. Sign in with a pairing code."
              canManageRedirect={false}
              onToggleThemeMenu={vi.fn()}
              onCloseThemeMenu={vi.fn()}
              onSelectTheme={vi.fn()}
              onSelectCustomTheme={vi.fn()}
              onToggleNotifications={vi.fn()}
              onCloseNotifications={vi.fn()}
              onSyncNow={vi.fn()}
              onToggleProfileMenu={vi.fn()}
              onCloseProfileMenu={vi.fn()}
              onToggleLoginMenu={vi.fn()}
              onCloseLoginMenu={vi.fn()}
              onNavigateLibrary={vi.fn()}
              onNavigateRecentReads={vi.fn()}
              onOpenSettingsAccount={vi.fn()}
              onOpenSetupGuide={vi.fn()}
              onSwitchAccount={vi.fn()}
              onLogout={vi.fn()}
              onOpenRedirectFix={vi.fn()}
              onOAuthLogin={vi.fn()}
              onDemoLogin={vi.fn()}
              onNavigateLogin={onNavigateLogin}
            />
          </LazyMotion>
        </MotionConfig>,
      );

      const menuPairBtn = screen.getByRole('menuitem', { name: 'Connect with pairing code' });
      fireEvent.click(menuPairBtn);
      expect(onNavigateLogin).toHaveBeenCalledTimes(1);
    });
  });
});

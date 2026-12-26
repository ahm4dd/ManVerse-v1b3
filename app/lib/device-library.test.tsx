import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Library from '../pages/Library';
import SavedHere from '../pages/library/SavedHere';
import type { LibraryEntry } from '../pages/library/types';
import { anilistApi } from './anilist';
import { apiRequest, setStoredToken } from './api-client';

const DEVICE_KEY = 'manverse_device_token';

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (data: unknown) => reply(200, { success: true, data });
const refuse = (code: string) => reply(401, { success: false, error: { code, message: code } });

const entry = (id: number, title: string, extra: Partial<LibraryEntry> = {}): LibraryEntry => ({
  id,
  status: 'CURRENT',
  progress: 5,
  score: null,
  updatedAt: 1_700_000_000,
  media: { id, title: { romaji: title, english: title }, coverImage: { large: 'x.jpg' }, genres: [], chapters: 20 },
  ...extra,
});

/** A server that knows a set of tokens; records what it was asked and as whom. */
function serve(valid: Set<string>, handle: (path: string, init: RequestInit) => Response) {
  const calls: Array<{ path: string; method: string; token: string | null; body: unknown }> = [];
  let issued = 0;
  const guest = { down: false, refuses: false };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname;
      const token = new Headers(init.headers).get('Authorization')?.replace('Bearer ', '') ?? null;
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path, method: init.method ?? 'GET', token, body });
      if (path === '/api/auth/guest') {
        if (guest.down) return reply(500, { success: false, error: { code: 'INTERNAL', message: 'down' } });
        if (body?.token && guest.refuses) return refuse('INVALID_TOKEN');
        issued += 1;
        valid.add(`device-${issued}`);
        return ok({ token: `device-${issued}` });
      }
      if (!token) return refuse('AUTH_REQUIRED');
      if (!valid.has(token)) return refuse('INVALID_TOKEN');
      return handle(path, init);
    }),
  );
  return { calls, guest };
}

const withQueries = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>,
  );

beforeEach(() => {
  localStorage.clear();
  setStoredToken(null);
  anilistApi.token = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('device session', () => {
  it('opens one session for requests made together, then reuses it', async () => {
    const { calls } = serve(new Set(), () => ok('fine'));
    await Promise.all([apiRequest('/api/library'), apiRequest('/api/downloads')]);
    await apiRequest('/api/library');
    expect(calls.filter((call) => call.path === '/api/auth/guest')).toHaveLength(1);
    expect(calls.at(-1)?.token).toBe('device-1');
  });

  it('stays the same reader when the session has ended', async () => {
    localStorage.setItem(DEVICE_KEY, 'ended');
    const { calls } = serve(new Set(), () => ok('fine'));
    await expect(apiRequest('/api/library')).resolves.toBe('fine');
    expect(calls.find((call) => call.path === '/api/auth/guest')?.body).toEqual({ token: 'ended' });
  });

  it('never throws the identity away because the server is having trouble', async () => {
    localStorage.setItem(DEVICE_KEY, 'ended');
    const { guest } = serve(new Set(), () => ok('fine'));
    guest.down = true;
    await expect(apiRequest('/api/library')).rejects.toThrow();
    expect(localStorage.getItem(DEVICE_KEY)).toBe('ended');
  });

  it('starts afresh only when the server refuses the old identity', async () => {
    localStorage.setItem(DEVICE_KEY, 'unknown');
    const { guest } = serve(new Set(), () => ok('fine'));
    guest.refuses = true;
    await expect(apiRequest('/api/library')).resolves.toBe('fine');
    expect(localStorage.getItem(DEVICE_KEY)).toBe('device-1');
  });

  it('uses the account while there is one, and never replaces it with a device session', async () => {
    localStorage.setItem(DEVICE_KEY, 'device-0');
    setStoredToken('account');
    const { calls } = serve(new Set(['device-0']), () => ok('fine'));
    await expect(apiRequest('/api/library')).rejects.toThrow();
    expect(calls.map((call) => call.token)).toEqual(['account']);
    await apiRequest('/api/library', { asDevice: true });
    expect(calls.at(-1)?.token).toBe('device-0');
  });
});

describe('Library without an AniList account', () => {
  it('shows, updates and removes the series kept on this device', async () => {
    let lists = [{ name: 'Current', entries: [entry(11, 'Kept Here')] }];
    const { calls } = serve(new Set(), (path, init) => {
      if (init.method === 'DELETE') {
        lists = [];
        return ok({ deleted: true });
      }
      if (path === '/api/library') return ok({ lists });
      return ok({});
    });
    withQueries(<Library user={null} onNavigate={vi.fn()} />);

    fireEvent.click(await screen.findByRole('tab', { name: 'Manga List' }));
    expect(await screen.findByText('Kept Here')).toBeInTheDocument();
    expect(calls.some((call) => call.path.startsWith('/api/anilist'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'One chapter further in Kept Here' }));
    await waitFor(() =>
      expect(calls).toContainEqual({ path: '/api/library/11', method: 'PUT', token: 'device-1', body: { progress: 6 } }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove it' }));
    expect(await screen.findByText('No reading series yet.')).toBeInTheDocument();
  });

  it('offers a way on when nothing has been read yet', async () => {
    serve(new Set(), (path) => ok(path === '/api/library' ? { lists: [] } : {}));
    const onNavigate = vi.fn();
    withQueries(<Library user={null} onNavigate={onNavigate} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Find something to read' }));
    expect(onNavigate).toHaveBeenCalledWith('recommendations');
  });
});

describe('after connecting an account', () => {
  it('adds what is missing from AniList only when asked, and does not ask again', async () => {
    localStorage.setItem(DEVICE_KEY, 'device-0');
    vi.spyOn(anilistApi, 'getDeviceLibrary').mockResolvedValue({
      lists: [{ name: 'Current', entries: [entry(1, 'On both'), entry(2, 'Only here', { score: 80 })] }],
    } as never);
    const save = vi.spyOn(anilistApi, 'updateEntry').mockResolvedValue(true);
    withQueries(<SavedHere entries={[entry(1, 'On both')]} onAdded={vi.fn()} />);

    const button = await screen.findByRole('button', { name: 'Add to AniList' });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add to AniList' })).toBeNull());
    expect(save.mock.calls).toEqual([[{ mediaId: 2, status: 'CURRENT', progress: 5, score: 80 }]]);
  });
});

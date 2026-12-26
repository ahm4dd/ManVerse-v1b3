import { Notification, Series, SeriesDetails } from '../types';
import { apiRequest, getApiUrl, getStoredToken, setStoredToken } from './api-client';
import { desktopApi } from './desktop';

const DEMO_TOKEN = 'DEMO_MODE_TOKEN';
const USER_CACHE_KEY = 'manverse_user';
const USER_CACHE_TTL_MS = 5 * 60 * 1000;

type DesktopBridge = {
  log?: (entry: { message: string; data: Record<string, unknown> | null }) => void;
};

type WindowWithManverse = Window & { manverse?: DesktopBridge };

type AniListUser = {
  id?: number | null;
  name?: string;
  avatar?: unknown;
};

type AniListLibraryEntry = {
  id: number;
  progress: number;
  updatedAt?: number;
  media: {
    id: number;
    title: {
      romaji: string;
      english?: string | null;
    };
    coverImage: {
      extraLarge?: string;
      large?: string;
    };
    bannerImage?: string | null;
    status?: string;
    chapters?: number | null;
  };
};

type AniListLibraryResponse = {
  lists: Array<{
    name?: string;
    entries: AniListLibraryEntry[];
  }>;
};

type AniListTitle = {
  romaji?: string | null;
  english?: string | null;
  native?: string | null;
  userPreferred?: string | null;
};

type AniListImage = {
  extraLarge?: string | null;
  large?: string | null;
  medium?: string | null;
};

type AniListNameNode = {
  id?: number;
  name?: {
    full?: string | null;
  } | null;
  image?: {
    large?: string | null;
    medium?: string | null;
  } | null;
};

type AniListStaffEdge = {
  role?: string | null;
  node?: AniListNameNode | null;
};

type AniListCharacterEdge = {
  role?: string | null;
  node?: AniListNameNode | null;
};

type AniListMediaSummary = {
  id: number;
  title: AniListTitle;
  coverImage?: AniListImage | null;
  bannerImage?: string | null;
  status?: string | null;
  averageScore?: number | null;
  updatedAt?: number;
  nextAiringEpisode?: {
    airingAt: number;
    timeUntilAiring: number;
    episode: number;
  } | null;
  chapters?: number | null;
  format?: string | null;
  genres?: string[];
};

type AniListMediaListResponse = {
  media: AniListMediaSummary[];
};

type AniListMediaDetails = AniListMediaSummary & {
  description?: string | null;
  recommendations?: {
    nodes?: Array<{
      mediaRecommendation?: AniListMediaSummary | null;
    }> | null;
  } | null;
  mediaListEntry?: {
    id?: number;
    status?: string | null;
    progress?: number | null;
    score?: number | null;
    notes?: string | null;
    repeat?: number | null;
    startedAt?: { year?: number | null; month?: number | null; day?: number | null } | null;
    completedAt?: { year?: number | null; month?: number | null; day?: number | null } | null;
  } | null;
  staff?: {
    edges?: AniListStaffEdge[] | null;
  } | null;
  characters?: {
    edges?: AniListCharacterEdge[] | null;
  } | null;
  volumes?: number | null;
  countryOfOrigin?: string | null;
  meanScore?: number | null;
  popularity?: number | null;
  favourites?: number | null;
  source?: string | null;
  startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  endDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  synonyms?: string[] | null;
  tags?: { id: number; name: string; rank: number; isMediaSpoiler?: boolean }[] | null;
  rankings?: { id: number; rank: number; type?: string; allTime?: boolean; context?: string }[] | null;
  stats?: {
    statusDistribution?: { status: string; amount: number }[] | null;
    scoreDistribution?: { score: number; amount: number }[] | null;
  } | null;
  siteUrl?: string | null;
};

type JwtPayload = {
  id?: number | string;
  userId?: number | string;
  username?: string;
  name?: string;
  avatar?: unknown;
  anilistToken?: string;
  [key: string]: unknown;
};

type CachedUserRecord = {
  token: string;
  expiresAt: number;
  apiUrl?: string;
  user: AniListUser;
};

function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as WindowWithManverse).manverse);
}

function normalizeApiUrl(value: string): string {
  return value.replace(/\/$/, '');
}

function getCacheApiUrl(): string {
  try {
    return normalizeApiUrl(getApiUrl());
  } catch {
    return '';
  }
}

function logDesktopAuth(message: string, data?: Record<string, unknown>) {
  if (typeof window === 'undefined') return;
  const bridge = (window as WindowWithManverse).manverse;
  if (bridge?.log) {
    bridge.log({ message, data: data ?? null });
  }
}

function decodeJwtPayload(token: string): JwtPayload | null {
  if (typeof window === 'undefined') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const json = atob(padded);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function readCachedUser(token: string): AniListUser | null {
  if (typeof window === 'undefined') return null;
  if (isDesktopRuntime()) return null;
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedUserRecord | null;
    if (!parsed?.token || !parsed?.expiresAt || !parsed?.user) return null;
    if (parsed.token !== token) return null;
    if (parsed.apiUrl && parsed.apiUrl !== getCacheApiUrl()) return null;
    if (!parsed.apiUrl && getCacheApiUrl()) return null;
    if (Date.now() > parsed.expiresAt) {
      localStorage.removeItem(USER_CACHE_KEY);
      return null;
    }
    return parsed.user;
  } catch {
    return null;
  }
}

function writeCachedUser(token: string, user: AniListUser) {
  if (typeof window === 'undefined') return;
  if (isDesktopRuntime()) return;
  const payload: CachedUserRecord = {
    token,
    user,
    apiUrl: getCacheApiUrl(),
    expiresAt: Date.now() + USER_CACHE_TTL_MS,
  };
  localStorage.setItem(USER_CACHE_KEY, JSON.stringify(payload));
}

function clearCachedUser() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(USER_CACHE_KEY);
}

// --- MOCK DATA ---

const MOCK_USER = {
  id: 101010,
  name: "ManVerse Demo",
  avatar: { large: "https://s4.anilist.co/file/anilistcdn/user/avatar/large/default.png" },
  bannerImage: "https://images.unsplash.com/photo-1541701494587-cb58502866ab?q=80&w=2070&auto=format&fit=crop",
  about: "Welcome to the <strong>ManVerse Demo</strong>. This data is simulated to let you test the dashboard, stats, and library features without logging in."
};

const MOCK_ACTIVITY_HISTORY = Array.from({ length: 365 }, (_, i) => {
  const date = new Date();
  date.setDate(date.getDate() - i);
  // Random activity
  const rand = Math.random();
  let amount = 0;
  let level = 0;
  
  if (rand > 0.7) {
    amount = Math.floor(Math.random() * 15);
    if (amount > 0) level = 1;
    if (amount > 3) level = 2;
    if (amount > 7) level = 3;
    if (amount > 12) level = 4;
  }
  
  return {
    date: Math.floor(date.getTime() / 1000),
    amount,
    level
  };
}).reverse();

const MOCK_STATS = {
  User: {
    stats: {
      mangaActivityHistory: MOCK_ACTIVITY_HISTORY
    },
    statistics: {
      manga: {
        count: 142,
        chaptersRead: 3420,
        volumesRead: 215,
        meanScore: 78.5,
        standardDeviation: 12,
        minutesRead: 154000,
        genres: [
          { genre: 'Action', count: 85, meanScore: 79, minutesRead: 50000, chaptersRead: 1200 },
          { genre: 'Adventure', count: 64, meanScore: 81, minutesRead: 40000, chaptersRead: 950 },
          { genre: 'Fantasy', count: 58, meanScore: 76, minutesRead: 35000, chaptersRead: 800 },
          { genre: 'Drama', count: 32, meanScore: 85, minutesRead: 20000, chaptersRead: 400 },
          { genre: 'Comedy', count: 28, meanScore: 72, minutesRead: 15000, chaptersRead: 300 }
        ],
        statuses: [
          { status: 'CURRENT', count: 12, meanScore: 0, chaptersRead: 0 },
          { status: 'COMPLETED', count: 45, meanScore: 82, chaptersRead: 0 },
          { status: 'PLANNING', count: 65, meanScore: 0, chaptersRead: 0 },
          { status: 'PAUSED', count: 5, meanScore: 0, chaptersRead: 0 },
          { status: 'DROPPED', count: 15, meanScore: 40, chaptersRead: 0 }
        ],
        formats: [
          { format: 'MANGA', count: 90 },
          { format: 'ONE_SHOT', count: 12 },
          { format: 'NOVEL', count: 40 }
        ],
        countries: [
          { country: 'JP', count: 95 },
          { country: 'KR', count: 42 },
          { country: 'CN', count: 5 }
        ]
      }
    }
  }
};

const MOCK_LIBRARY_ENTRIES = [
  {
    id: 1,
    status: 'CURRENT',
    progress: 175,
    score: 0,
    updatedAt: Math.floor(Date.now() / 1000),
    media: {
      id: 105398,
      title: { romaji: 'Solo Leveling', english: 'Solo Leveling' },
      coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx105398-b673VN5ZJLk8.jpg', extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx105398-b673VN5ZJLk8.jpg' },
      bannerImage: 'https://s4.anilist.co/file/anilistcdn/media/manga/banner/105398-1440.jpg',
      format: 'MANGA',
      status: 'FINISHED',
      chapters: 179,
      volumes: 12,
      genres: ['Action', 'Adventure', 'Fantasy'],
      averageScore: 85,
      countryOfOrigin: 'KR'
    }
  },
  {
    id: 2,
    status: 'CURRENT',
    progress: 1045,
    score: 95,
    updatedAt: Math.floor(Date.now() / 1000) - 10000,
    media: {
      id: 30013,
      title: { romaji: 'One Piece', english: 'One Piece' },
      coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx30013-o17Qqf16y1j6.jpg', extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx30013-o17Qqf16y1j6.jpg' },
      bannerImage: 'https://s4.anilist.co/file/anilistcdn/media/manga/banner/30013-1440.jpg',
      format: 'MANGA',
      status: 'RELEASING',
      chapters: null,
      volumes: null,
      genres: ['Action', 'Adventure', 'Comedy'],
      averageScore: 92,
      countryOfOrigin: 'JP'
    }
  },
  {
    id: 3,
    status: 'PLANNING',
    progress: 0,
    score: 0,
    updatedAt: Math.floor(Date.now() / 1000) - 50000,
    media: {
      id: 30002,
      title: { romaji: 'Berserk', english: 'Berserk' },
      coverImage: { large: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx30002-715n8i3D9X8k.png', extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx30002-715n8i3D9X8k.png' },
      bannerImage: 'https://s4.anilist.co/file/anilistcdn/media/manga/banner/30002-1440.jpg',
      format: 'MANGA',
      status: 'RELEASING',
      chapters: null,
      volumes: null,
      genres: ['Action', 'Adventure', 'Drama'],
      averageScore: 95,
      countryOfOrigin: 'JP'
    }
  }
];

const MOCK_LIBRARY = {
  MediaListCollection: {
    lists: [
      { name: 'Reading', entries: MOCK_LIBRARY_ENTRIES.filter(e => e.status === 'CURRENT') },
      { name: 'Planning', entries: MOCK_LIBRARY_ENTRIES.filter(e => e.status === 'PLANNING') },
      { name: 'Completed', entries: [] },
      { name: 'Dropped', entries: [] },
      { name: 'Paused', entries: [] },
    ]
  }
};

const MOCK_ACTIVITY = {
  Page: {
    activities: [
      {
        id: 1,
        status: 'read chapter',
        progress: 1045,
        createdAt: Math.floor(Date.now() / 1000) - 300,
        media: {
          id: 30013,
          title: { userPreferred: 'One Piece' },
          coverImage: { medium: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx30013-o17Qqf16y1j6.jpg' }
        }
      },
      {
        id: 2,
        status: 'read chapter',
        progress: 175,
        createdAt: Math.floor(Date.now() / 1000) - 86400,
        media: {
          id: 105398,
          title: { userPreferred: 'Solo Leveling' },
          coverImage: { medium: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/medium/bx105398-b673VN5ZJLk8.jpg' }
        }
      }
    ]
  }
};


function timeAgo(timestamp?: number | null): string {
  if (!timestamp) return '';
  const seconds = Math.floor((Date.now() / 1000) - timestamp);
  
  let interval = seconds / 31536000;
  if (interval > 1) return Math.floor(interval) + "y ago";
  
  interval = seconds / 2592000;
  if (interval > 1) return Math.floor(interval) + "mo ago";
  
  interval = seconds / 86400;
  if (interval > 1) return Math.floor(interval) + "d ago";
  
  interval = seconds / 3600;
  if (interval > 1) return Math.floor(interval) + "h ago";
  
  interval = seconds / 60;
  if (interval > 1) return Math.floor(interval) + "m ago";
  
  return "Just now";
}

export interface SearchFilters {
  format?: string;
  status?: string;
  genre?: string;
  country?: string;
  sort?: string;
}

export const anilistApi = {
  token: typeof window !== 'undefined' ? getStoredToken() : null,

  setToken(token: string) {
    const normalized = token.trim();
    this.token = normalized;
    setStoredToken(normalized);
    clearCachedUser();
  },

  async exchangeAuthCode(code: string, options?: { signal?: AbortSignal }): Promise<string> {
    const data = await apiRequest<{ token: string }>('/api/auth/exchange', {
      method: 'POST',
      skipAuth: true,
      signal: options?.signal,
      body: JSON.stringify({ code }),
    });
    if (!data?.token) {
      throw new Error('Missing session token in auth exchange response');
    }
    this.setToken(data.token);
    return data.token;
  },

  async startDevicePairing(options?: { signal?: AbortSignal }): Promise<{
    code: string;
    shortCode: string;
    expiresAt: number;
    expiresInSeconds: number;
  }> {
    return apiRequest('/api/auth/pair/start', {
      method: 'POST',
      signal: options?.signal,
    });
  },

  async claimDevicePairing(code: string, options?: { signal?: AbortSignal }): Promise<string> {
    const data = await apiRequest<{ token: string }>('/api/auth/pair/claim', {
      method: 'POST',
      skipAuth: true,
      signal: options?.signal,
      body: JSON.stringify({ code: code.trim() }),
    });
    if (!data?.token) {
      throw new Error('Missing session token in device pairing response');
    }
    this.setToken(data.token);
    return data.token;
  },

  async cancelDevicePairing(): Promise<void> {
    await apiRequest('/api/auth/pair/cancel', { method: 'POST' }).catch(() => {});
  },

  logout() {
    if (this.token && this.token !== DEMO_TOKEN) {
      apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {
        // Ignore logout request errors while clearing local session state.
      });
    }
    this.token = null;
    setStoredToken(null);
    clearCachedUser();
  },

  async getLoginUrl() {
    return (await this.requestSignIn(false)).authUrl;
  },

  /** A sign-in that happens in the system browser; collect its outcome with the ticket. */
  async startBrowserSignIn() {
    const data = await this.requestSignIn(true);
    if (!data.ticket) throw new Error('The API did not return a sign-in ticket');
    return { authUrl: data.authUrl, ticket: data.ticket };
  },

  async pollSignIn(ticket: string, signal?: AbortSignal) {
    return apiRequest<{ status: 'pending' | 'expired' | 'done'; code?: string; error?: string }>(
      '/api/auth/anilist/poll',
      { method: 'POST', skipAuth: true, signal, timeoutMs: 10_000, body: JSON.stringify({ ticket }) },
    );
  },

  async requestSignIn(handoff: boolean) {
    const params = new URLSearchParams();
    if (typeof window !== 'undefined' && window.location?.origin) {
      const status = await this.getCredentialStatus();
      const runtimeHost = window.location.hostname;
      const isLocalHost = (host: string) => {
        const normalized = host.trim().toLowerCase();
        return (
          normalized === 'localhost' ||
          normalized === '127.0.0.1' ||
          normalized === '::1' ||
          normalized === '[::1]' ||
          normalized === '0.0.0.0'
        );
      };
      const isEquivalentHost = (a: string, b: string) =>
        a === b || (isLocalHost(a) && isLocalHost(b));
      let resolvedRedirectUri: string | null = null;

      if (status?.redirectUri) {
        if (desktopApi.isAvailable) {
          resolvedRedirectUri = status.redirectUri;
        } else {
          try {
            const statusHost = new URL(status.redirectUri).hostname;
            if (isEquivalentHost(statusHost, runtimeHost)) {
              resolvedRedirectUri = status.redirectUri;
            }
          } catch {
            // ignore invalid status redirectUri
          }
        }
      }

      if (!resolvedRedirectUri) {
        const apiUrl = new URL(getApiUrl());
        if (runtimeHost && isLocalHost(apiUrl.hostname) && !isLocalHost(runtimeHost)) {
          apiUrl.hostname = runtimeHost;
        }
        resolvedRedirectUri = `${apiUrl.origin}/api/auth/anilist/callback`;
      }
      params.set('redirectUri', resolvedRedirectUri);
      params.set('returnTo', window.location.origin);
    } else {
      params.set('redirectUri', `${getApiUrl()}/api/auth/anilist/callback`);
    }
    if (handoff) params.set('handoff', '1');
    return apiRequest<{ authUrl: string; ticket?: string }>(
      `/api/auth/anilist/login?${params.toString()}`,
      { method: 'POST', skipAuth: true },
    );
  },

  async getCredentialStatus() {
    try {
      return await apiRequest<{
        configured: boolean;
        source: 'env' | 'runtime' | 'none';
        redirectUri?: string;
      }>('/api/auth/anilist/status', { skipAuth: true });
    } catch {
      return null;
    }
  },

  async getCurrentUser(options?: { signal?: AbortSignal }): Promise<AniListUser | null> {
    if (this.token === DEMO_TOKEN) return MOCK_USER;

    if (!this.token) return null;
    const cached = readCachedUser(this.token);
    if (cached) return cached;
    let fallbackUser: AniListUser | null = null;
    const payload = decodeJwtPayload(this.token);
    if (payload) {
      const rawId = payload.id ?? payload.userId ?? null;
      const numericId =
        typeof rawId === 'number'
          ? rawId
          : typeof rawId === 'string'
            ? Number(rawId)
            : null;
      const resolvedId = Number.isFinite(numericId) ? numericId : null;
      const username = payload.username || payload.name;
      if (resolvedId !== null || username) {
        fallbackUser = {
          id: resolvedId,
          name: typeof username === 'string' ? username : 'Account',
          avatar: payload.avatar ?? undefined,
        };
      }
    } else {
      logDesktopAuth('auth.jwt.decode_failed');
    }

    logDesktopAuth('auth.user.fetch', {
      apiUrl: getApiUrl(),
      tokenLength: this.token.length,
    });

    const recoverAuthToken = async () => {
      if (!this.token) return null;
      logDesktopAuth('auth.recover.start', { tokenLength: this.token.length });
      try {
        const recoverPayload = await apiRequest<{ token: string; user: AniListUser | null }>(
          '/api/auth/recover',
          {
            method: 'POST',
            skipAuth: true,
            signal: options?.signal,
            body: JSON.stringify({ token: this.token }),
          },
        );
        if (recoverPayload?.token) {
          this.setToken(recoverPayload.token);
          if (recoverPayload.user) {
            writeCachedUser(this.token, recoverPayload.user);
          }
          logDesktopAuth('auth.recover.ok', {
            tokenLength: recoverPayload.token.length,
            userId: recoverPayload.user?.id ?? null,
          });
          return recoverPayload.user ?? null;
        }
      } catch (error) {
        const err = error as Error & { status?: number; code?: string };
        logDesktopAuth('auth.recover.failed', {
          status: err?.status ?? null,
          code: err?.code ?? null,
          message: err?.message ?? null,
        });
      }
      return null;
    };

    try {
      const user = await apiRequest<AniListUser>('/api/anilist/me', { signal: options?.signal });
      writeCachedUser(this.token, user);
      logDesktopAuth('auth.user.ok', { id: user?.id ?? null });
      return user;
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') {
        throw e;
      }
      console.error('AniList profile fetch failed:', e);
      const err = e as Error & { status?: number; code?: string };
      const message = err?.message?.toLowerCase?.() || '';
      logDesktopAuth('auth.user.failed', {
        status: err?.status ?? null,
        code: err?.code ?? null,
        message: err?.message ?? null,
      });
      const isAuthError =
        err?.status === 401 ||
        err?.code === 'AUTH_REQUIRED' ||
        err?.code === 'AUTH_ERROR' ||
        err?.code === 'INVALID_TOKEN' ||
        err?.code === 'ANILIST_TOKEN_MISSING' ||
        message.includes('token') ||
        message.includes('authorization');
      if (isAuthError) {
        if (err?.code === 'INVALID_TOKEN') {
          const recovered = await recoverAuthToken();
          if (recovered) return recovered;
        }
        logDesktopAuth('auth.user.logout', {
          reason: err?.code || err?.status || 'auth_error',
        });
        this.logout();
        return null;
      }
      if (fallbackUser) {
        writeCachedUser(this.token, fallbackUser);
        logDesktopAuth('auth.user.fallback', { id: fallbackUser?.id ?? null });
        return fallbackUser;
      }
      return null;
    }
  },

  async getUserStats(_userId: number, options?: { signal?: AbortSignal }) {
    if (this.token === DEMO_TOKEN) return MOCK_STATS.User;
    return await apiRequest<unknown>('/api/library/stats', { signal: options?.signal });
  },

  async getUserActivity(_userId: number, options?: { signal?: AbortSignal }) {
    if (this.token === DEMO_TOKEN) return MOCK_ACTIVITY.Page.activities;
    return await apiRequest<unknown>('/api/anilist/activity', { signal: options?.signal });
  },

  async getFullUserLibrary(
    _userId: number,
    options?: { signal?: AbortSignal },
  ): Promise<AniListLibraryResponse> {
    if (this.token === DEMO_TOKEN) return MOCK_LIBRARY.MediaListCollection as AniListLibraryResponse;
    return await apiRequest<AniListLibraryResponse>('/api/library', { signal: options?.signal });
  },

  async getUserReadingList(
    _userId: number,
    options?: { signal?: AbortSignal },
  ): Promise<AniListLibraryEntry[]> {
    if (this.token === DEMO_TOKEN) {
      return MOCK_LIBRARY.MediaListCollection.lists.flatMap((l) => l.entries);
    }
    const data = await apiRequest<AniListLibraryResponse>('/api/library?status=CURRENT', {
      signal: options?.signal,
    });
    if (!data?.lists) return [];
    return data.lists.flatMap((l) => l.entries);
  },

  async getNotifications(options?: { signal?: AbortSignal }): Promise<Notification[]> {
    if (this.token === DEMO_TOKEN) return [];
    if (!this.token) return [];
    try {
      return await apiRequest<Notification[]>('/api/anilist/notifications', {
        signal: options?.signal,
      });
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw e;
      console.error('Failed to fetch notifications', e);
      return [];
    }
  },

  async search(
    query: string,
    page = 1,
    filters: SearchFilters = {},
    options?: { signal?: AbortSignal },
  ): Promise<Series[]> {
    const params = new URLSearchParams();
    params.set('query', query || '');
    params.set('page', page.toString());

    if (filters.format && filters.format !== 'All') params.set('format', filters.format);
    if (filters.status && filters.status !== 'All') params.set('status', filters.status);
    if (filters.genre && filters.genre !== 'All') params.set('genre', filters.genre);
    if (filters.country && filters.country !== 'All') params.set('country', filters.country);
    if (filters.sort) params.set('sort', filters.sort);

    const data = await apiRequest<AniListMediaListResponse>(
      `/api/anilist/search?${params.toString()}`,
      { signal: options?.signal },
    );
    return data.media.map(this.mapMediaToSeries);
  },

  async getTrending(page = 1, options?: { signal?: AbortSignal }): Promise<Series[]> {
    const data = await apiRequest<AniListMediaListResponse>(
      `/api/anilist/trending?page=${page}`,
      { signal: options?.signal },
    );
    return data.media.map(this.mapMediaToSeries);
  },

  async getPopular(page = 1, options?: { signal?: AbortSignal }): Promise<Series[]> {
    const data = await apiRequest<AniListMediaListResponse>(
      `/api/anilist/popular?page=${page}`,
      { signal: options?.signal },
    );
    return data.media.map(this.mapMediaToSeries);
  },

  async getTopRated(page = 1, options?: { signal?: AbortSignal }): Promise<Series[]> {
    const data = await apiRequest<AniListMediaListResponse>(
      `/api/anilist/top-rated?page=${page}`,
      { signal: options?.signal },
    );
    return data.media.map(this.mapMediaToSeries);
  },

  async getDetails(id: number, options?: { signal?: AbortSignal }): Promise<SeriesDetails> {
    const media = await apiRequest<AniListMediaDetails>(`/api/anilist/media/${id}`, {
      signal: options?.signal,
    });

    if (this.token === DEMO_TOKEN && !media.mediaListEntry) {
       const mockEntry = MOCK_LIBRARY_ENTRIES.find(e => e.media.id === id);
       if (mockEntry) {
         media.mediaListEntry = {
            id: mockEntry.id,
            status: mockEntry.status,
            progress: mockEntry.progress,
            score: mockEntry.score,
            notes: "Demo note",
            repeat: 0,
            startedAt: { year: 2023, month: 1, day: 1 },
            completedAt: null
         };
       }
    }

    const staff = media.staff?.edges || [];
    const author =
      staff.find((edge) => edge.role?.toLowerCase().includes('story'))?.node?.name?.full || 'Unknown';
    const artist =
      staff.find((edge) => edge.role?.toLowerCase().includes('art'))?.node?.name?.full || 'Unknown';
    const staffMembers = staff
      .filter((edge) => typeof edge.node?.id === 'number')
      .map((edge) => ({
        id: edge.node!.id as number,
        name: edge.node?.name?.full || 'Unknown',
        role: edge.role || undefined,
        image: edge.node?.image?.large || edge.node?.image?.medium || undefined,
      }));
    const characters = (media.characters?.edges || [])
      .filter((edge) => typeof edge.node?.id === 'number')
      .map((edge) => ({
        id: edge.node!.id as number,
        name: edge.node?.name?.full || 'Unknown',
        role: edge.role || undefined,
        image: edge.node?.image?.large || edge.node?.image?.medium || undefined,
      }));
    const description = media.description?.replace(/<br>/g, '\n').replace(/<[^>]*>?/gm, '') || 'No description available.';

    const recs: Series[] =
      media.recommendations?.nodes
        ?.map((node) => node.mediaRecommendation)
        .filter((item): item is AniListMediaSummary => Boolean(item))
        .map((item) => this.mapMediaToSeries(item)) ?? [];

    let latestChapterText = 'Not Started';
    if (media.mediaListEntry) {
      latestChapterText = `Progress: ${media.mediaListEntry.progress}`;
      if (media.chapters) latestChapterText += ` / ${media.chapters}`;
    } else if (media.chapters) {
      latestChapterText = `${media.chapters} Chapters`;
    }

    const recentChapters = [];
    const dateStr = timeAgo(media.updatedAt);
    
    if (media.nextAiringEpisode) {
        const days = Math.floor(media.nextAiringEpisode.timeUntilAiring / (3600 * 24));
        recentChapters.push({
            name: `Ep ${media.nextAiringEpisode.episode}`,
            date: `in ${days}d`
        });
    } else if (media.chapters) {
        recentChapters.push({
            name: `Vol ${media.volumes || '?'} Ch ${media.chapters}`,
            date: dateStr || (media.status === 'FINISHED' ? 'End' : 'Latest')
        });
    }

    const rawUserListStatus = media.mediaListEntry?.status;
    const userListStatus: SeriesDetails['userListStatus'] =
      rawUserListStatus === 'CURRENT' ||
      rawUserListStatus === 'PLANNING' ||
      rawUserListStatus === 'COMPLETED' ||
      rawUserListStatus === 'DROPPED' ||
      rawUserListStatus === 'PAUSED' ||
      rawUserListStatus === 'REPEATING'
        ? rawUserListStatus
        : null;

    return {
      id: media.id.toString(),
      title: media.title.english || media.title.romaji || 'Untitled',
      image: media.coverImage?.extraLarge || media.coverImage?.large || media.coverImage?.medium || '',
      bannerImage: media.bannerImage ?? undefined,
      status: media.status || 'Unknown',
      rating: media.averageScore ? (media.averageScore / 10).toFixed(1) : 'N/A',
      latestChapter: latestChapterText,
      recentChapters,
      updatedAt: media.updatedAt,
      type: media.format === 'MANGA' ? 'Manga' : 'Manhwa', 
      genres: media.genres ?? [],
      description: description,
      author,
      artist,
      serialization: 'Unknown',
      updatedOn: 'N/A',
      chapters: [], 
      source: 'AniList',
      recommendations: recs,
      userListStatus,
      nextAiringEpisode: media.nextAiringEpisode ?? undefined,
      format: media.format || null,
      countryOfOrigin: media.countryOfOrigin || null,
      averageScore: media.averageScore ?? null,
      meanScore: media.meanScore ?? null,
      popularity: media.popularity ?? null,
      favourites: media.favourites ?? null,
      sourceMaterial: media.source ?? null,
      startDate: media.startDate ?? null,
      endDate: media.endDate ?? null,
      titles: {
        romaji: media.title?.romaji ?? null,
        english: media.title?.english ?? null,
        native: media.title?.native ?? null,
        userPreferred: media.title?.userPreferred ?? null,
      },
      synonyms: media.synonyms ?? [],
      tags: media.tags ?? [],
      characters,
      staffMembers,
      rankings: media.rankings ?? [],
      statusDistribution: media.stats?.statusDistribution ?? [],
      scoreDistribution: media.stats?.scoreDistribution ?? [],
      siteUrl: media.siteUrl ?? undefined,
      ...((media.mediaListEntry) ? { mediaListEntry: media.mediaListEntry } : {})
    };
  },

  async updateProgress(mediaId: number, progress: number, options?: { onlyAdvance?: boolean }) {
    if (this.token === DEMO_TOKEN) return true;
    try {
      await apiRequest<unknown>(`/api/library/${mediaId}`, {
        method: 'PUT',
        // AniList counts whole chapters, so 12.5 is chapter 12.
        body: JSON.stringify({ progress: Math.floor(progress), ...options }),
      });
      return true;
    } catch (e) {
      return false;
    }
  },

  async updateStatus(mediaId: number, status: string) {
    if (this.token === DEMO_TOKEN) return true;
    try {
      await apiRequest<unknown>(`/api/library/${mediaId}`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      return true;
    } catch (e) {
      return false;
    }
  },

  async updateEntry(variables: Record<string, unknown>) {
    if (this.token === DEMO_TOKEN) return true;
    try {
      const { mediaId, ...payload } = variables;
      if (typeof payload.progress === 'number') payload.progress = Math.floor(payload.progress);
      await apiRequest<unknown>(`/api/library/${mediaId}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  },

  /** Everything kept on this device, whether or not an account is connected. */
  async getDeviceLibrary(options?: { signal?: AbortSignal }): Promise<AniListLibraryResponse> {
    return apiRequest<AniListLibraryResponse>('/api/library', { signal: options?.signal, asDevice: true });
  },

  async removeEntry(mediaId: number) {
    if (this.token === DEMO_TOKEN) return true;
    try {
      await apiRequest<unknown>(`/api/library/${mediaId}`, { method: 'DELETE' });
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  },

  async syncPending() {
    if (this.token === DEMO_TOKEN) return;
    if (!this.token) return;
    try {
      return await apiRequest<unknown>('/api/sync/all', { method: 'POST' });
    } catch (e) {
      console.error('Sync failed:', e);
    }
  },

  async getSyncStatus() {
    if (this.token === DEMO_TOKEN) return { pending: 0, items: [] };
    if (!this.token) return { pending: 0, items: [] };
    try {
      const status = await apiRequest<{ pending?: number; items?: unknown[] }>('/api/sync/status');
      return {
        pending: status.pending ?? 0,
        items: Array.isArray(status.items) ? status.items : [],
      };
    } catch (e) {
      console.error('Sync status failed:', e);
      return { pending: 0, items: [] };
    }
  },

  mapMediaToSeries(media: AniListMediaSummary): Series {
    let statusText = 'N/A';
    const recentChapters: {name: string, date: string}[] = [];
    const dateStr = timeAgo(media.updatedAt);
    const hasChapterCount = media.chapters !== null && media.chapters !== undefined;

    if (media.nextAiringEpisode) {
       const days = Math.floor(media.nextAiringEpisode.timeUntilAiring / (3600 * 24));
       statusText = `EP ${media.nextAiringEpisode.episode} in ${days}d`;
       recentChapters.push({ name: `Episode ${media.nextAiringEpisode.episode}`, date: `in ${days}d` });
    } else if (hasChapterCount) {
       statusText = `Chapter ${media.chapters}`;
       recentChapters.push({ name: `Chapter ${media.chapters}`, date: dateStr || (media.status === 'FINISHED' ? 'End' : 'Latest') });
    } else if (dateStr) {
       statusText = 'Updated';
       recentChapters.push({ name: 'Updated', date: dateStr });
    } else {
       statusText = media.status || 'Unknown';
    }

    return {
      id: media.id.toString(),
      title: media.title.english || media.title.romaji || 'Untitled',
      image: media.coverImage?.extraLarge || media.coverImage?.large || media.coverImage?.medium || '',
      bannerImage: media.bannerImage ?? undefined,
      status: media.status || 'Unknown',
      rating: media.averageScore ? (media.averageScore / 10).toFixed(1) : 'N/A',
      latestChapter: statusText, 
      recentChapters: recentChapters,
      updatedAt: media.updatedAt,
      type: media.format === 'MANGA' ? 'Manga' : 'Manhwa',
      genres: media.genres ?? [],
      source: 'AniList',
      nextAiringEpisode: media.nextAiringEpisode ?? undefined
    };
  }
};

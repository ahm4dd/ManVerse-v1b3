import {
  AniListAuth,
  AniListClient,
  anilistConfig,
  type AuthToken,
  type MediaListStatus,
} from '@manverse/anilist';
import { createHash } from 'node:crypto';
import { LruCache } from '../utils/cache.ts';
import { getRuntimeConfigValue } from '../utils/runtime-config.ts';

const MAX_USER_CLIENTS = 100;

function requireEnv(name: string): string {
  const raw = process.env[name] || getRuntimeConfigValue(name);
  const value = raw ? String(raw).trim().replace(/^['"]|['"]$/g, '') : '';
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
}

function tokenFingerprint(accessToken: string): string {
  return createHash('sha256').update(accessToken).digest('hex').slice(0, 16);
}

export class AniListService {
  private static instance: AniListService | null = null;
  private guestClient = AniListClient.create();
  private cache = new LruCache({ maxEntries: 500, sweepIntervalMs: 5 * 60 * 1000 });
  private userClients = new Map<string, AniListClient>();
  private userCacheTtl = {
    currentUser: 60,
    library: 60,
    stats: 120,
    activity: 60,
    notifications: 60,
  };

  static getInstance(): AniListService {
    if (!AniListService.instance) {
      AniListService.instance = new AniListService();
    }
    return AniListService.instance;
  }

  private async cached<T>(key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T> {
    const ttlMs = Math.max(0, ttlSeconds) * 1000;
    return this.cache.getOrLoad(key, ttlMs, () => loader());
  }

  private getClientWithToken(accessToken: string): AniListClient {
    const fp = tokenFingerprint(accessToken);
    const cached = this.userClients.get(fp);
    if (cached) {
      // Refresh LRU ordering.
      this.userClients.delete(fp);
      this.userClients.set(fp, cached);
      return cached;
    }

    if (this.userClients.size >= MAX_USER_CLIENTS) {
      const oldestKey = this.userClients.keys().next().value;
      if (oldestKey !== undefined) {
        this.userClients.delete(oldestKey);
      }
    }

    const client = AniListClient.create({
      token: {
        accessToken,
        tokenType: 'Bearer',
        expiresIn: 0,
        expiresAt: Date.now(),
      },
    });
    this.userClients.set(fp, client);
    return client;
  }

  invalidateUserCache(userId?: number, mediaId?: number): void {
    const matchesUserMedia = (key: string): boolean => {
      if (!key.startsWith('fp:')) return false;
      if (mediaId !== undefined) {
        return key.endsWith(`:media:${mediaId}`);
      }
      return key.includes(':media:');
    };

    if (userId !== undefined) {
      this.cache.clearMatching(
        (key) =>
          key.startsWith(`user:${userId}:library:`) ||
          key === `user:${userId}:stats` ||
          key === `user:${userId}:activity` ||
          matchesUserMedia(key),
      );
      return;
    }
    this.cache.clearMatching(
      (key) =>
        key.includes(':library:') ||
        key.endsWith(':stats') ||
        key.endsWith(':activity') ||
        matchesUserMedia(key),
    );
  }

  private getAuthClient(redirectUri?: string): AniListAuth {
    const port = process.env.PORT || '3001';
    const fallbackRedirectUri = `http://localhost:${port}/api/auth/anilist/callback`;
    const resolvedRedirectUri =
      redirectUri || process.env.ANILIST_REDIRECT_URI || fallbackRedirectUri;
    return new AniListAuth({
      clientId: requireEnv('ANILIST_CLIENT_ID'),
      clientSecret: requireEnv('ANILIST_CLIENT_SECRET'),
      redirectUri: resolvedRedirectUri,
    });
  }

  getAuthorizationUrl(redirectUri?: string): string {
    return this.getAuthClient(redirectUri).getAuthorizationUrl();
  }

  async exchangeCodeForToken(code: string, redirectUri?: string): Promise<AuthToken> {
    const auth = this.getAuthClient(redirectUri);
    return auth.exchangeCodeForToken(code);
  }

  async getCurrentUser(token: AuthToken) {
    const accessToken = token.accessToken;
    // Key by SHA-256 fingerprint — never store raw OAuth tokens in cache keys.
    const key = `fp:${tokenFingerprint(accessToken)}:me`;
    return this.cached(key, this.userCacheTtl.currentUser, () =>
      this.getClientWithToken(accessToken).getCurrentUser(),
    );
  }

  async getUserStats(userId: number, accessToken: string) {
    const key = `user:${userId}:stats`;
    return this.cached(key, this.userCacheTtl.stats, () =>
      this.getClientWithToken(accessToken).getUserStats(userId),
    );
  }

  async getUserActivity(userId: number, accessToken: string) {
    const key = `user:${userId}:activity`;
    return this.cached(key, this.userCacheTtl.activity, () =>
      this.getClientWithToken(accessToken).getUserActivity(userId),
    );
  }

  async getNotifications(accessToken: string) {
    const key = `fp:${tokenFingerprint(accessToken)}:notifications`;
    return this.cached(key, this.userCacheTtl.notifications, () =>
      this.getClientWithToken(accessToken).getNotifications(),
    );
  }

  async searchManga(query: string, page = 1) {
    const normalized = query.trim().toLowerCase();
    const key = `search:${normalized}:${page}`;
    return this.cached(key, anilistConfig.cache.searchResults, () =>
      this.guestClient.searchManga(query, page),
    );
  }

  async searchMangaWithFilters(
    query: string,
    page = 1,
    filters: { sort?: string[]; format?: string; status?: string; genre?: string; country?: string },
  ) {
    const normalized = query.trim().toLowerCase();
    const sortedFilters = JSON.stringify({
      sort: filters.sort ?? null,
      format: filters.format ?? null,
      status: filters.status ?? null,
      genre: filters.genre ?? null,
      country: filters.country ?? null,
    });
    const key = `search:${normalized}:${page}:${sortedFilters}`;
    return this.cached(key, anilistConfig.cache.searchResults, () =>
      this.guestClient.searchManga(query, page, filters),
    );
  }

  async getTrending(page = 1) {
    const key = `trending:${page}`;
    return this.cached(key, anilistConfig.cache.searchResults, () =>
      this.guestClient.getTrendingManga(page),
    );
  }

  async getPopular(page = 1) {
    const key = `popular:${page}`;
    return this.cached(key, anilistConfig.cache.searchResults, () =>
      this.guestClient.getPopularManga(page),
    );
  }

  async getTopRated(page = 1) {
    const key = `top-rated:${page}`;
    return this.cached(key, anilistConfig.cache.searchResults, () =>
      this.guestClient.getTopRatedManga(page),
    );
  }

  async getMangaDetails(id: number) {
    const key = `media:${id}`;
    return this.cached(key, anilistConfig.cache.mediaDetails, () =>
      this.guestClient.getMangaDetails(id),
    );
  }

  async getMangaDetailsForUser(accessToken: string, id: number) {
    const key = `fp:${tokenFingerprint(accessToken)}:media:${id}`;
    return this.cached(key, 60, () => this.getClientWithToken(accessToken).getMangaDetails(id));
  }

  async getUserLibrary(userId: number, accessToken: string, status?: MediaListStatus) {
    const statusKey = status ?? 'ALL';
    const key = `user:${userId}:library:${statusKey}`;
    return this.cached(key, this.userCacheTtl.library, () =>
      this.getClientWithToken(accessToken).getUserMangaCollection(userId, status),
    );
  }

  async updateProgress(accessToken: string, mediaId: number, progress: number, userId?: number) {
    const res = await this.getClientWithToken(accessToken).updateProgress(mediaId, progress);
    this.invalidateUserCache(userId, mediaId);
    return res;
  }

  async updateStatus(
    accessToken: string,
    mediaId: number,
    status: MediaListStatus,
    userId?: number,
  ) {
    const res = await this.getClientWithToken(accessToken).updateStatus(mediaId, status);
    this.invalidateUserCache(userId, mediaId);
    return res;
  }

  async updateEntry(
    accessToken: string,
    input: {
      mediaId: number;
      status?: MediaListStatus;
      score?: number;
      progress?: number;
      notes?: string;
    },
    userId?: number,
  ) {
    const res = await this.getClientWithToken(accessToken).updateEntry({
      ...input,
      // The mutation takes whole numbers only.
      ...(input.score !== undefined ? { score: Math.round(input.score) } : {}),
      ...(input.progress !== undefined ? { progress: Math.floor(input.progress) } : {}),
    });
    this.invalidateUserCache(userId, input.mediaId);
    return res;
  }

  async addToList(accessToken: string, mediaId: number, status: MediaListStatus, userId?: number) {
    const res = await this.getClientWithToken(accessToken).addToList(mediaId, status);
    this.invalidateUserCache(userId, mediaId);
    return res;
  }

  async removeFromList(accessToken: string, entryId: number, userId?: number) {
    const res = await this.getClientWithToken(accessToken).removeFromList(entryId);
    this.invalidateUserCache(userId);
    return res;
  }
}

export const anilistService = AniListService.getInstance();

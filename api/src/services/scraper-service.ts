import {
  ProviderMetadata,
  Providers,
  isAllowedImageUrl,
  isAllowedProviderUrl,
  type Manhwa,
  type ManhwaChapter,
  type ProviderType,
  type SearchResult,
} from '@manverse/core';
import {
  clearScraperCache,
  deleteScraperCacheEntry,
  getScraperCacheEntry,
  setScraperCacheEntry,
} from '@manverse/database';
import {
  BrowserPool,
  DEFAULT_FLARESOLVERR_URL,
  ProviderHttpClient,
  ScraperError,
  ScraperFactory,
  createPageSolver,
  detectBrowserInfo,
  isCloudflareChallenge,
  statusError,
  type IProviderScraper,
  type ScrapeContext,
} from '@manverse/scrapers';
import { LruCache } from '../utils/cache.ts';
import { scraperQueue, type ScraperOperation } from './scraper-queue.ts';

const MEMORY_TTL_MS = {
  search: 5 * 60 * 1000,
  details: 20 * 60 * 1000,
  chapter: 20 * 60 * 1000,
};

const PERSISTENT_TTL_MS = {
  search: 30 * 60 * 1000,
  details: 4 * 60 * 60 * 1000,
  chapter: 12 * 60 * 60 * 1000,
};

const MAX_CONCURRENT_IMAGE_FETCHES_PER_PROVIDER = 6;

export type CacheLoadSource = 'memory' | 'disk' | 'live';

export interface ScraperProviderCapability {
  provider: ProviderType;
  mode: 'http' | 'browser' | 'challenge';
  requiresBrowser: boolean;
  available: boolean;
  reason?: string;
}

export interface ScraperCapabilities {
  browserAvailable: boolean;
  browserName: string | null;
  solverMode: 'flaresolverr' | 'ezsolver' | 'auto' | 'none';
  flareSolverrReachable: boolean;
  checkedAt: string;
  providers: ScraperProviderCapability[];
}

const CAPABILITIES_CACHE_TTL_MS = 15_000;
const FLARESOLVERR_PROBE_TIMEOUT_MS = 400;

interface ImageSlotWaiter {
  resolve: (release: () => void) => void;
  reject: (reason?: unknown) => void;
  cleanup?: () => void;
}

class ProviderImageLimiter {
  private readonly maxConcurrent: number;
  private active = new Map<ProviderType, number>();
  private queues = new Map<ProviderType, ImageSlotWaiter[]>();

  constructor(maxConcurrent: number) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  private createRelease(provider: ProviderType): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const queue = this.queues.get(provider);
      const next = queue?.shift();
      if (next) {
        next.cleanup?.();
        next.resolve(this.createRelease(provider));
        return;
      }
      const current = this.active.get(provider) ?? 0;
      if (current <= 1) {
        this.active.delete(provider);
      } else {
        this.active.set(provider, current - 1);
      }
    };
  }

  acquire(provider: ProviderType, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new ScraperError('ABORTED', 'Image fetch aborted', { provider }));
    }

    const current = this.active.get(provider) ?? 0;
    if (current < this.maxConcurrent) {
      this.active.set(provider, current + 1);
      return Promise.resolve(this.createRelease(provider));
    }

    return new Promise<() => void>((resolve, reject) => {
      let queue = this.queues.get(provider);
      if (!queue) {
        queue = [];
        this.queues.set(provider, queue);
      }

      const waiter: ImageSlotWaiter = { resolve, reject };
      if (signal) {
        const onAbort = () => {
          const idx = queue.indexOf(waiter);
          if (idx >= 0) queue.splice(idx, 1);
          reject(new ScraperError('ABORTED', 'Image fetch aborted', { provider }));
        };
        waiter.cleanup = () => signal.removeEventListener('abort', onAbort);
        signal.addEventListener('abort', onAbort, { once: true });
      }
      queue.push(waiter);
    });
  }
}

export const ALLOWED_RASTER_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

function normalizeContentType(raw: string | null): string {
  return (raw ?? '').split(';')[0].trim().toLowerCase();
}

function isSolverConnectionError(error: unknown): boolean {
  if (error instanceof ScraperError && error.code === 'BROWSER_UNAVAILABLE') {
    return true;
  }
  if (error instanceof TypeError) {
    return true;
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNRESET' ||
    code === 'EHOSTUNREACH'
  );
}

export interface ImageStreamResult {
  stream: ReadableStream<Uint8Array>;
  contentType: string;
  contentLength: string | null;
}

export class ScraperService {
  private static browserPool = new BrowserPool();
  // FlareSolverr unless MANVERSE_SOLVER says otherwise; used only after a challenge.
  private static pageSolver = createPageSolver();

  static getPageSolverId(): string | undefined {
    return ScraperService.pageSolver?.id;
  }
  private static capabilitiesCache: {
    expiresAt: number;
    value: ScraperCapabilities;
  } | null = null;
  private static capabilitiesInFlight: Promise<ScraperCapabilities> | null = null;

  static resetCapabilitiesCacheForTests(): void {
    ScraperService.capabilitiesCache = null;
    ScraperService.capabilitiesInFlight = null;
  }

  static async getRuntimeCapabilities(options: {
    browserInfo?: ReturnType<typeof detectBrowserInfo>;
    solverMode?: ScraperCapabilities['solverMode'];
    probeFlareSolverr?: () => Promise<boolean>;
    forceRefresh?: boolean;
  } = {}): Promise<ScraperCapabilities> {
    const customOverride = Boolean(
      options.browserInfo || options.solverMode || options.probeFlareSolverr,
    );
    if (!customOverride && !options.forceRefresh && ScraperService.capabilitiesCache) {
      if (Date.now() < ScraperService.capabilitiesCache.expiresAt) {
        return ScraperService.capabilitiesCache.value;
      }
    }
    if (!customOverride && ScraperService.capabilitiesInFlight) {
      return ScraperService.capabilitiesInFlight;
    }

    const compute = async (): Promise<ScraperCapabilities> => {
      const browser = options.browserInfo ?? detectBrowserInfo();
      const rawSolver =
        options.solverMode ??
        ((ScraperService.getPageSolverId() as ScraperCapabilities['solverMode'] | undefined) ||
          'none');
      const solverMode: ScraperCapabilities['solverMode'] =
        rawSolver === 'flaresolverr' ||
        rawSolver === 'ezsolver' ||
        rawSolver === 'auto' ||
        rawSolver === 'none'
          ? rawSolver
          : 'none';

      let flareSolverrReachable = false;
      if (
        (solverMode === 'auto' || solverMode === 'flaresolverr') &&
        (!browser.available || solverMode === 'flaresolverr')
      ) {
        if (options.probeFlareSolverr) {
          flareSolverrReachable = await options.probeFlareSolverr().catch(() => false);
        } else {
          const base =
            process.env.MANVERSE_SOLVER_URL?.trim() ||
            process.env.FLARESOLVERR_URL?.trim() ||
            DEFAULT_FLARESOLVERR_URL;
          try {
            const res = await fetch(new URL('/', base).toString(), {
              method: 'GET',
              signal: AbortSignal.timeout(FLARESOLVERR_PROBE_TIMEOUT_MS),
            });
            flareSolverrReachable = res.status > 0;
          } catch {
            // FlareSolverr daemon is not running locally; report unreachable cleanly.
            flareSolverrReachable = false;
          }
        }
      }

      const challengeAvailable =
        solverMode === 'none'
          ? false
          : solverMode === 'flaresolverr'
            ? flareSolverrReachable
            : solverMode === 'ezsolver'
              ? browser.available
              : browser.available || flareSolverrReachable;

      const browserReason =
        'Requires Google Chrome, Microsoft Edge, or Brave installed locally (or PUPPETEER_EXECUTABLE_PATH).';
      const challengeReason =
        solverMode === 'none'
          ? 'Page solver is disabled (MANVERSE_SOLVER=none).'
          : solverMode === 'flaresolverr'
            ? 'Requires FlareSolverr running locally or switch solver mode.'
            : 'Requires Google Chrome, Microsoft Edge, or Brave installed locally (or FlareSolverr).';

      const capabilities: ScraperCapabilities = {
        browserAvailable: browser.available,
        browserName: browser.name,
        solverMode,
        flareSolverrReachable,
        checkedAt: new Date().toISOString(),
        providers: [
          {
            provider: Providers.AsuraScans,
            mode: 'http',
            requiresBrowser: false,
            available: true,
          },
          {
            provider: Providers.MangaFire,
            mode: 'browser',
            requiresBrowser: true,
            available: browser.available,
            ...(browser.available ? {} : { reason: browserReason }),
          },
          {
            provider: Providers.Toonily,
            mode: 'challenge',
            requiresBrowser: true,
            available: challengeAvailable,
            ...(challengeAvailable ? {} : { reason: challengeReason }),
          },
          {
            provider: Providers.MangaGG,
            mode: 'challenge',
            requiresBrowser: true,
            available: challengeAvailable,
            ...(challengeAvailable ? {} : { reason: challengeReason }),
          },
        ],
      };

      if (!customOverride) {
        ScraperService.capabilitiesCache = {
          expiresAt: Date.now() + CAPABILITIES_CACHE_TTL_MS,
          value: capabilities,
        };
      }
      return capabilities;
    };

    if (customOverride) {
      return compute();
    }
    const promise = compute().finally(() => {
      if (ScraperService.capabilitiesInFlight === promise) {
        ScraperService.capabilitiesInFlight = null;
      }
    });
    ScraperService.capabilitiesInFlight = promise;
    return promise;
  }
  private static memoryCache = new LruCache({ maxEntries: 1000, sweepIntervalMs: 5 * 60 * 1000 });
  private static scrapers = new Map<ProviderType, IProviderScraper>();
  private static httpClients = new Map<ProviderType, ProviderHttpClient>();
  private static imageLimiter = new ProviderImageLimiter(MAX_CONCURRENT_IMAGE_FETCHES_PER_PROVIDER);

  private static isValidSearchResult(result: SearchResult): boolean {
    if (!result?.results?.length) return false;
    return result.results.some((entry) => Boolean(entry.id && entry.title && entry.image));
  }

  private static isValidDetails(result: Manhwa): boolean {
    return Boolean(result?.title && result?.chapters?.length);
  }

  private static shouldCacheChapter(provider: ProviderType, result: ManhwaChapter): boolean {
    if (!result?.length) return false;
    const urls = result
      .map((page) => page.img)
      .filter((src) => typeof src === 'string' && /^https:\/\//i.test(src));
    const unique = new Set(urls.map((src) => src.trim()).filter(Boolean));
    if (unique.size === 0) return false;
    if (provider === Providers.MangaFire && unique.size < 2) {
      return false;
    }
    return true;
  }

  static getBrowserPool(): BrowserPool {
    return ScraperService.browserPool;
  }

  static getHttpClient(provider: ProviderType): ProviderHttpClient {
    let client = ScraperService.httpClients.get(provider);
    if (!client) {
      const meta = ProviderMetadata[provider];
      client = new ProviderHttpClient({
        provider,
        defaultReferer: meta.referer,
      });
      ScraperService.httpClients.set(provider, client);
    }
    return client;
  }

  static getHttpClientHeaders(provider: ProviderType, targetUrl: string): Record<string, string> {
    const client = ScraperService.getHttpClient(provider);
    const meta = ProviderMetadata[provider];
    const headers: Record<string, string> = {
      'User-Agent': client.getUserAgent(),
      Referer: meta.referer,
    };
    const cookie = client.cookieJar.getCookieHeader(targetUrl);
    if (cookie) {
      headers.Cookie = cookie;
    }
    return headers;
  }

  private getScraper(provider: ProviderType): IProviderScraper {
    let scraper = ScraperService.scrapers.get(provider);
    if (!scraper) {
      scraper = ScraperFactory.createScraper(provider);
      ScraperService.scrapers.set(provider, scraper);
    }
    return scraper;
  }

  private createContext(
    provider: ProviderType,
    signal?: AbortSignal,
    timeoutMs = 20_000,
  ): ScrapeContext {
    return {
      http: ScraperService.getHttpClient(provider),
      browser: ScraperService.browserPool,
      solver: ScraperService.pageSolver,
      signal,
      timeoutMs,
    };
  }

  static clearCache(options?: {
    provider?: ProviderType;
    operation?: 'search' | 'details' | 'chapter';
  }): { memory: number; disk: number } {
    const provider = options?.provider;
    const operation = options?.operation;

    let memory = 0;
    if (!provider && !operation) {
      memory = ScraperService.memoryCache.clearAll();
    } else {
      memory = ScraperService.memoryCache.clearMatching((key) => {
        if (!key.startsWith('provider:')) return false;
        if (provider && !key.startsWith(`provider:${provider}:`)) return false;
        if (operation && !key.includes(`:${operation}:`)) return false;
        return true;
      });
    }

    let disk = 0;
    try {
      disk = clearScraperCache({ provider, operation });
    } catch {
      // If DB is not initialized yet during shutdown/tests, return 0 cleared disk rows.
      disk = 0;
    }

    return { memory, disk };
  }

  private async runWithTwoTierCacheWithSource<T>(options: {
    cacheKey: string;
    provider: ProviderType;
    operation: 'search' | 'details' | 'chapter';
    memoryTtlMs: number;
    persistentTtlMs: number;
    refresh?: boolean;
    signal?: AbortSignal;
    validate: (value: T) => boolean;
    loader: (sharedSignal: AbortSignal) => Promise<T>;
  }): Promise<{ value: T; source: CacheLoadSource }> {
    if (!options.refresh) {
      // Tier 1: RAM LRU ALWAYS checked before SQLite!
      const memHit = ScraperService.memoryCache.get<T>(options.cacheKey);
      if (memHit !== null && options.validate(memHit)) {
        return { value: memHit, source: 'memory' };
      }
      if (memHit !== null) {
        ScraperService.memoryCache.delete(options.cacheKey);
      }

      // Tier 2: SQLite scraper_cache.
      try {
        const dbHit = getScraperCacheEntry<T>(options.cacheKey);
        if (dbHit && options.validate(dbHit.payload)) {
          ScraperService.memoryCache.set(options.cacheKey, dbHit.payload, options.memoryTtlMs);
          return { value: dbHit.payload, source: 'disk' };
        }
        if (dbHit) {
          deleteScraperCacheEntry(options.cacheKey);
        }
      } catch {
        // Proceed to live scrape if persistent cache is unavailable.
      }
    }

    let loadedFromUpstream = false;
    const lane = options.provider === Providers.MangaFire ? 'browser' : 'http';
    const value = await ScraperService.memoryCache.getOrLoad<T>(
      options.cacheKey,
      options.memoryTtlMs,
      async (sharedSignal) => {
        loadedFromUpstream = true;
        const result = await scraperQueue.enqueue(
          options.provider,
          options.operation as ScraperOperation,
          () => options.loader(sharedSignal),
          sharedSignal,
          lane,
        );

        if (options.validate(result)) {
          try {
            setScraperCacheEntry({
              key: options.cacheKey,
              provider: options.provider,
              operation: options.operation,
              payload: result,
              ttlMs: options.persistentTtlMs,
            });
          } catch {
            // Non-fatal: still return live result if SQLite write fails.
          }
        }

        return result;
      },
      {
        signal: options.signal,
        forceRefresh: options.refresh,
        validate: options.validate,
      },
    );

    return { value, source: loadedFromUpstream ? 'live' : 'memory' };
  }

  private async runWithTwoTierCache<T>(options: {
    cacheKey: string;
    provider: ProviderType;
    operation: 'search' | 'details' | 'chapter';
    memoryTtlMs: number;
    persistentTtlMs: number;
    refresh?: boolean;
    signal?: AbortSignal;
    validate: (value: T) => boolean;
    loader: (sharedSignal: AbortSignal) => Promise<T>;
  }): Promise<T> {
    const { value } = await this.runWithTwoTierCacheWithSource(options);
    return value;
  }

  async search(
    query: string,
    page = 1,
    provider: ProviderType = Providers.AsuraScans,
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<SearchResult> {
    const normalizedQuery = query.trim().toLowerCase();
    const cacheKey = `provider:${provider}:search:${normalizedQuery}:${page}`;
    const scraper = this.getScraper(provider);

    return this.runWithTwoTierCache<SearchResult>({
      cacheKey,
      provider,
      operation: 'search',
      memoryTtlMs: MEMORY_TTL_MS.search,
      persistentTtlMs: PERSISTENT_TTL_MS.search,
      refresh: options?.refresh,
      signal: options?.signal,
      validate: (value) => ScraperService.isValidSearchResult(value),
      loader: (sharedSignal) =>
        scraper.search(this.createContext(provider, sharedSignal, 20_000), query, page),
    });
  }

  async getSeriesDetailsWithSource(
    id: string,
    provider: ProviderType = Providers.AsuraScans,
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<{ details: Manhwa; source: CacheLoadSource }> {
    const trimmed = id.trim();
    if (!isAllowedProviderUrl(trimmed, provider)) {
      throw new ScraperError('INVALID_URL', `Invalid or disallowed series URL for ${provider}`, {
        provider,
        url: trimmed,
      });
    }

    const cacheKey = `provider:${provider}:details:${trimmed}`;
    const scraper = this.getScraper(provider);
    const timeoutMs = provider === Providers.MangaFire ? 75_000 : 45_000;

    const { value, source } = await this.runWithTwoTierCacheWithSource<Manhwa>({
      cacheKey,
      provider,
      operation: 'details',
      memoryTtlMs: MEMORY_TTL_MS.details,
      persistentTtlMs: PERSISTENT_TTL_MS.details,
      refresh: options?.refresh,
      signal: options?.signal,
      validate: (value) => ScraperService.isValidDetails(value),
      loader: (sharedSignal) =>
        scraper.getSeriesDetails(this.createContext(provider, sharedSignal, timeoutMs), trimmed),
    });

    return { details: value, source };
  }

  async getSeriesDetails(
    id: string,
    provider: ProviderType = Providers.AsuraScans,
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<Manhwa> {
    const { details } = await this.getSeriesDetailsWithSource(id, provider, options);
    return details;
  }

  async getChapterImages(
    id: string,
    provider: ProviderType = Providers.AsuraScans,
    options?: { refresh?: boolean; signal?: AbortSignal },
  ): Promise<ManhwaChapter> {
    const trimmed = id.trim();
    if (!isAllowedProviderUrl(trimmed, provider)) {
      throw new ScraperError('INVALID_URL', `Invalid or disallowed chapter URL for ${provider}`, {
        provider,
        url: trimmed,
      });
    }

    const cacheKey = `provider:${provider}:chapter:${trimmed}`;
    const scraper = this.getScraper(provider);

    return this.runWithTwoTierCache<ManhwaChapter>({
      cacheKey,
      provider,
      operation: 'chapter',
      memoryTtlMs: MEMORY_TTL_MS.chapter,
      persistentTtlMs: PERSISTENT_TTL_MS.chapter,
      refresh: options?.refresh,
      signal: options?.signal,
      validate: (value) => ScraperService.shouldCacheChapter(provider, value),
      loader: async (sharedSignal) => {
        const pages = await scraper.getChapterPages(
          this.createContext(provider, sharedSignal, 25_000),
          trimmed,
        );
        if (!pages.length) {
          throw new ScraperError('PARSE_ERROR', 'No chapter images found', {
            provider,
            url: trimmed,
          });
        }
        return pages;
      },
    });
  }

  /** The whole image, for callers that write it to disk. */
  async fetchImageBytes(
    url: string,
    provider: ProviderType,
    referer?: string,
    options?: { signal?: AbortSignal; accept?: string },
  ): Promise<Uint8Array> {
    const image = await this.fetchImageStream(url, provider, referer, options);
    return new Uint8Array(await new Response(image.stream).arrayBuffer());
  }

  private async fetchImageWithSolver(
    url: string,
    provider: ProviderType,
    pageUrl: string,
    signal?: AbortSignal,
  ): Promise<ImageStreamResult> {
    const image = await ScraperService.pageSolver!.fetchResource(provider, { url, pageUrl, signal });
    if (!isAllowedImageUrl(image.url)) {
      throw new ScraperError('INVALID_URL', 'Image redirected to a host that is not allowed', {
        provider,
        url: image.url,
      });
    }
    if (image.status < 200 || image.status >= 300) {
      throw statusError(provider, image.status, url);
    }
    const contentType = normalizeContentType(image.contentType);
    if (!ALLOWED_RASTER_IMAGE_TYPES.has(contentType)) {
      throw new ScraperError(
        'UPSTREAM_ERROR',
        `Rejected non-raster image Content-Type: ${contentType || 'missing'}`,
        { provider, url, status: 502 },
      );
    }
    return {
      stream: new Blob([image.body]).stream(),
      contentType,
      contentLength: String(image.body.byteLength),
    };
  }

  /**
   * Streams images directly over HTTP using the provider's cookie jar and default Referer.
   * NEVER launches a Puppeteer tab per image.
   */
  async fetchImageStream(
    url: string,
    provider: ProviderType,
    referer?: string,
    options?: { signal?: AbortSignal; accept?: string },
  ): Promise<ImageStreamResult> {
    if (!isAllowedImageUrl(url)) {
      throw new ScraperError('INVALID_URL', 'Image host is not allowed', { provider, url });
    }

    const meta = ProviderMetadata[provider];
    const appliedReferer = referer && isAllowedProviderUrl(referer) ? referer : meta.referer;
    const httpClient = ScraperService.getHttpClient(provider);

    const doFetch = () =>
      httpClient.fetchResponse(url, {
        referer: appliedReferer,
        signal: options?.signal,
        timeoutMs: 15_000,
        headers: {
          Accept: options?.accept || 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
        },
        allowedHostCheck: (hopUrl) => isAllowedImageUrl(hopUrl),
      });

    const upstreamError = (status: number) =>
      status >= 500
        ? statusError(provider, status, url)
        : new ScraperError('UPSTREAM_ERROR', `Image upstream returned HTTP ${status}`, {
            provider,
            url,
            status,
          });

    const release = await ScraperService.imageLimiter.acquire(provider, options?.signal);
    try {
      let response = await doFetch();

      // Retry once after single-flight Cloudflare clearance if upstream challenges the image CDN.
      if (response.status === 403 || response.status === 503) {
        const snippet = await response.text().catch(() => '');
        if (isCloudflareChallenge(response.status, response.headers, snippet.slice(0, 4096))) {
          // Challenge cookies do not work from Node, so a solver returns the image itself.
          if (ScraperService.pageSolver) {
            try {
              return await this.fetchImageWithSolver(url, provider, appliedReferer, options?.signal);
            } catch (solverErr) {
              if (!isSolverConnectionError(solverErr)) {
                throw solverErr;
              }
              await ScraperService.browserPool.harvestClearance(
                provider,
                appliedReferer,
                httpClient,
                options?.signal,
              );
              response = await doFetch();
            }
          } else {
            await ScraperService.browserPool.harvestClearance(
              provider,
              appliedReferer,
              httpClient,
              options?.signal,
            );
            response = await doFetch();
          }
        } else {
          throw upstreamError(response.status);
        }
      }

      if (!response.ok || !response.body) {
        throw upstreamError(response.status);
      }

      const contentType = normalizeContentType(response.headers.get('content-type'));
      if (!ALLOWED_RASTER_IMAGE_TYPES.has(contentType)) {
        await response.body.cancel().catch(() => {});
        throw new ScraperError(
          'UPSTREAM_ERROR',
          `Rejected non-raster image Content-Type: ${contentType || 'missing'}`,
          { provider, url, status: 502 },
        );
      }

      return {
        stream: response.body,
        contentType,
        contentLength: response.headers.get('content-length'),
      };
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    await ScraperService.shutdown();
  }

  static async shutdown(): Promise<void> {
    await ScraperService.browserPool.shutdown();
    await ScraperService.pageSolver?.close();
  }
}

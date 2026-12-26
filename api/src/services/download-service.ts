import {
  Providers,
  isAllowedImageUrl,
  isAllowedProviderUrl,
  type DownloadProgress,
  type ManhwaChapter,
  type PDFDownloadOptions,
  type ProviderType,
} from '@manverse/core';
import {
  assertPathInsideDir,
  formatChapterFileNumber,
  resolveAppPaths,
  sanitizeDisplayPathSegment,
} from '@manverse/core/paths';
import {
  countFileReferences,
  countPagesDirReferences,
  deleteDownloadedChapter,
  deleteDownloadedSeries,
  getDownloadedChapter,
  getDownloadedChapterById,
  getDownloadedSizeForSeries,
  getProviderMangaById,
  getProviderMangaByProviderId,
  listDownloadedChapters,
  listDownloadedSeries,
  recordDownloadedChapter,
  upsertProviderManga,
  type DownloadedChapterRecord,
} from '@manverse/database';
import { FileSystemDownloader, PDFDownloader } from '@manverse/downloader';
import { PDFKitGenerator } from '@manverse/pdf';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ScraperService } from './scraper-service.ts';

function parsePositiveInt(raw: string | undefined, fallback: number, min = 1, max = 100): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(parsed, max));
}

const MAX_RETAINED_FINISHED_JOBS = 200;
const SERIES_META_FILENAME = '.manverse-series.json';

type DownloadStatus = 'queued' | 'downloading' | 'completed' | 'failed' | 'canceled';

export interface DownloadQueueRequest {
  provider?: ProviderType;
  providerSeriesId: string;
  chapterId?: string;
  chapterUrl?: string;
  chapterNumber: string;
  chapterTitle?: string;
  seriesTitle?: string;
  seriesImage?: string;
  seriesStatus?: string;
  seriesRating?: string;
  seriesChapters?: string;
  force?: boolean;
  seriesBudgetMb?: number;
  userId?: string | null;
}

export interface DownloadJob {
  id: string;
  provider: ProviderType;
  providerSeriesId: string;
  providerMangaId?: number;
  chapterId?: string;
  chapterUrl: string;
  chapterNumber: string;
  chapterTitle?: string;
  seriesTitle?: string;
  seriesImage?: string;
  status: DownloadStatus;
  progress?: DownloadProgress;
  attempts: number;
  maxAttempts: number;
  error?: string;
  filePath?: string;
  fileSize?: number;
  downloadId?: number;
  createdAt: number;
  updatedAt: number;
  force?: boolean;
  userId?: string | null;
  cancelRequested?: boolean;
}

export interface LibrarySeriesItem {
  providerMangaId: number;
  provider: string;
  providerSeriesId: string;
  title: string;
  image: string | null;
  anilistId: number | null;
  chapterCount: number;
  totalSizeBytes: number;
  latestDownloadedAt: number | null;
  hasCover: boolean;
}

interface SeriesFolderMeta {
  provider: string;
  providerSeriesId: string;
  providerMangaId?: number;
}

function decodeBase64Url(input?: string): string {
  if (!input) return '';
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  try {
    return Buffer.from(`${normalized}${padding}`, 'base64').toString('utf-8');
  } catch {
    return '';
  }
}

export function unwrapProxiedImageUrl(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (parsed.pathname === '/api/chapters/image') {
      const inner = parsed.searchParams.get('url')?.trim();
      return inner || null;
    }
  } catch {
    // Non-URL strings fall through.
  }
  return trimmed;
}

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function readSeriesMeta(seriesDir: string): SeriesFolderMeta | null {
  const metaPath = path.join(seriesDir, SERIES_META_FILENAME);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<SeriesFolderMeta>;
    if (typeof parsed.provider === 'string' && typeof parsed.providerSeriesId === 'string') {
      return {
        provider: parsed.provider,
        providerSeriesId: parsed.providerSeriesId,
        providerMangaId:
          typeof parsed.providerMangaId === 'number' ? parsed.providerMangaId : undefined,
      };
    }
  } catch {
    // Corrupt metadata file treated as absent.
  }
  return null;
}

export class DownloadService {
  private static instance: DownloadService | null = null;
  private jobs = new Map<string, DownloadJob>();
  private controllers = new Map<string, AbortController>();
  private queue: string[] = [];
  private active = 0;
  private scraper = new ScraperService();
  private downloader = new PDFDownloader(new FileSystemDownloader(), new PDFKitGenerator());
  private providerNextStart = new Map<ProviderType, number>();

  private get concurrency(): number {
    return parsePositiveInt(process.env.DOWNLOAD_CONCURRENCY, 1, 1, 5);
  }

  private get imageConcurrency(): number {
    return parsePositiveInt(process.env.DOWNLOAD_IMAGE_CONCURRENCY, 5, 1, 10);
  }

  private get jobIntervalMs(): number {
    return parsePositiveInt(process.env.DOWNLOAD_JOB_INTERVAL_MS, 1500, 0, 60_000);
  }

  private get retryLimit(): number {
    return parsePositiveInt(process.env.DOWNLOAD_RETRY_LIMIT, 2, 1, 5);
  }

  private get defaultSeriesBudgetMb(): number {
    return parsePositiveInt(process.env.DOWNLOAD_SERIES_BUDGET_MB, 1024, 10, 100_000);
  }

  getDownloadsRoot(): string {
    return resolveAppPaths().downloadsDir;
  }

  static getInstance(): DownloadService {
    if (!DownloadService.instance) {
      DownloadService.instance = new DownloadService();
    }
    return DownloadService.instance;
  }

  private evictOldJobs(): void {
    const finished = Array.from(this.jobs.values())
      .filter((job) => job.status === 'completed' || job.status === 'failed' || job.status === 'canceled')
      .sort((a, b) => a.updatedAt - b.updatedAt);

    while (finished.length > MAX_RETAINED_FINISHED_JOBS) {
      const oldest = finished.shift();
      if (oldest) {
        this.jobs.delete(oldest.id);
        this.controllers.delete(oldest.id);
      }
    }
  }

  private reconcileChapters(
    providerMangaId?: number,
    userId?: string,
  ): DownloadedChapterRecord[] {
    const downloadsRoot = this.getDownloadsRoot();
    const rows = listDownloadedChapters(providerMangaId, userId);
    const alive: DownloadedChapterRecord[] = [];

    for (const row of rows) {
      let insideRoot = false;
      try {
        assertPathInsideDir(downloadsRoot, row.file_path);
        insideRoot = true;
      } catch {
        insideRoot = false;
      }

      if (!insideRoot || !isRegularFile(row.file_path)) {
        deleteDownloadedChapter(row.id, row.user_id);
        continue;
      }
      alive.push(row);
    }

    return alive;
  }

  listJobs(userId?: string | null): DownloadJob[] {
    const all = Array.from(this.jobs.values());
    const filtered = userId ? all.filter((job) => job.userId === userId) : all;
    return filtered.sort((a, b) => b.createdAt - a.createdAt);
  }

  listDownloadedSeries(userId?: string): LibrarySeriesItem[] {
    const downloadsRoot = this.getDownloadsRoot();
    const validChapters = this.reconcileChapters(undefined, userId);
    const seriesDirMap = new Map<number, string>();
    for (const chapter of validChapters) {
      if (!seriesDirMap.has(chapter.provider_manga_id)) {
        seriesDirMap.set(chapter.provider_manga_id, path.dirname(chapter.file_path));
      }
    }

    return listDownloadedSeries(userId).map((item) => {
      const dir = seriesDirMap.get(item.provider_manga_id);
      let hasCover = false;
      if (dir) {
        try {
          const coverPath = assertPathInsideDir(downloadsRoot, path.join(dir, 'cover.jpg'));
          hasCover = isRegularFile(coverPath);
        } catch {
          hasCover = false;
        }
      }

      return {
        providerMangaId: item.provider_manga_id,
        provider: item.provider,
        providerSeriesId: item.provider_id,
        title: item.title,
        image: item.image,
        anilistId: item.anilist_id,
        chapterCount: item.chapters_downloaded,
        totalSizeBytes: item.total_size,
        latestDownloadedAt: item.last_downloaded,
        hasCover,
      };
    });
  }

  listDownloadedChapters(providerMangaId?: number, userId?: string): DownloadedChapterRecord[] {
    return this.reconcileChapters(providerMangaId, userId);
  }

  getSeriesCoverPath(providerMangaId: number, userId?: string): string | null {
    const downloadsRoot = this.getDownloadsRoot();
    const chapters = this.reconcileChapters(providerMangaId, userId);
    const candidateDirs = new Set<string>();

    for (const chapter of chapters) {
      candidateDirs.add(path.dirname(chapter.file_path));
    }

    if (candidateDirs.size === 0) {
      const providerManga = getProviderMangaById(providerMangaId);
      if (providerManga) {
        candidateDirs.add(
          this.resolveSeriesDir(
            downloadsRoot,
            providerManga.provider as ProviderType,
            providerManga.provider_id,
            providerManga.title,
            providerManga.id,
          ),
        );
      }
    }

    for (const dir of candidateDirs) {
      try {
        const coverPath = assertPathInsideDir(downloadsRoot, path.join(dir, 'cover.jpg'));
        if (isRegularFile(coverPath)) {
          return coverPath;
        }
      } catch {
        // Ignore invalid paths outside root.
      }
    }

    return null;
  }

  getJob(id: string, userId?: string | null): DownloadJob | null {
    const job = this.jobs.get(id) ?? null;
    if (!job) return null;
    if (userId && job.userId && job.userId !== userId) return null;
    return job;
  }

  getDownloadedChapterById(id: number) {
    return getDownloadedChapterById(id);
  }

  async deleteChapter(id: number, userId: string): Promise<DownloadedChapterRecord | null> {
    const deleted = deleteDownloadedChapter(id, userId);
    if (!deleted) return null;
    await this.cleanupDeletedRecords([deleted]);
    return deleted;
  }

  async deleteSeries(providerMangaId: number, userId: string): Promise<number> {
    const deleted = deleteDownloadedSeries(providerMangaId, userId);
    if (deleted.length === 0) return 0;
    await this.cleanupDeletedRecords(deleted);
    return deleted.length;
  }

  private async cleanupDeletedRecords(records: DownloadedChapterRecord[]): Promise<void> {
    const downloadsRoot = this.getDownloadsRoot();
    const seriesDirsToCheck = new Set<string>();

    for (const record of records) {
      if (record.file_path) {
        try {
          const safeFilePath = assertPathInsideDir(downloadsRoot, record.file_path);
          seriesDirsToCheck.add(path.dirname(safeFilePath));
          if (countFileReferences(record.file_path) === 0) {
            await unlink(safeFilePath).catch(() => {
              // Best-effort file removal.
            });
          }
        } catch {
          // Ignore paths outside downloads root.
        }
      }

      if (record.pages_dir) {
        try {
          const safePagesDir = assertPathInsideDir(downloadsRoot, record.pages_dir);
          if (countPagesDirReferences(record.pages_dir) === 0) {
            await rm(safePagesDir, { recursive: true, force: true }).catch(() => {
              // Best-effort page dir removal.
            });
            const pagesParent = path.dirname(safePagesDir);
            if (path.basename(pagesParent) === '.pages') {
              await rmdir(pagesParent).catch(() => {
                // Only removes .pages when empty.
              });
            }
          }
        } catch {
          // Ignore paths outside downloads root.
        }
      }
    }

    for (const seriesDir of seriesDirsToCheck) {
      try {
        const safeSeriesDir = assertPathInsideDir(downloadsRoot, seriesDir);
        if (!fs.existsSync(safeSeriesDir)) continue;
        const entries = await readdir(safeSeriesDir, { withFileTypes: true });
        const hasPdfs = entries.some(
          (entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.pdf'),
        );
        if (hasPdfs) continue;

        const pagesRoot = path.join(safeSeriesDir, '.pages');
        let hasPageDirs = false;
        if (fs.existsSync(pagesRoot)) {
          const pageEntries = await readdir(pagesRoot);
          hasPageDirs = pageEntries.length > 0;
        }
        if (hasPageDirs) continue;

        // No chapters remain in this series folder; remove metadata/cover/empty folder safely.
        await rm(safeSeriesDir, { recursive: true, force: true }).catch(() => {
          // Best-effort cleanup of empty series folder.
        });
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  async enqueue(request: DownloadQueueRequest): Promise<DownloadJob> {
    const provider = request.provider ?? Providers.AsuraScans;
    const chapterUrl = request.chapterUrl || decodeBase64Url(request.chapterId) || '';
    const userKey = request.userId ?? '';

    if (!chapterUrl || !isAllowedProviderUrl(chapterUrl, provider)) {
      throw new Error('A valid HTTPS chapter URL for the specified provider is required');
    }

    // Deduplicate active or queued jobs for the same chapter and user.
    for (const existingJob of this.jobs.values()) {
      if (
        (existingJob.status === 'queued' || existingJob.status === 'downloading') &&
        existingJob.provider === provider &&
        existingJob.providerSeriesId === request.providerSeriesId &&
        existingJob.chapterNumber === request.chapterNumber &&
        (existingJob.userId ?? '') === userKey
      ) {
        return existingJob;
      }
    }

    const cleanSeriesImage = unwrapProxiedImageUrl(request.seriesImage);
    const providerRecord =
      getProviderMangaByProviderId(provider, request.providerSeriesId) ??
      (request.seriesTitle
        ? upsertProviderManga({
            provider,
            provider_id: request.providerSeriesId,
            title: request.seriesTitle,
            image: cleanSeriesImage,
            status: request.seriesStatus ?? null,
            rating: request.seriesRating ?? null,
            chapters: request.seriesChapters ?? null,
          })
        : null);

    if (!providerRecord) {
      throw new Error('Provider series metadata is missing');
    }

    const existing = getDownloadedChapter(providerRecord.id, request.chapterNumber, userKey);
    if (existing) {
      let existsOnDisk = false;
      try {
        assertPathInsideDir(this.getDownloadsRoot(), existing.file_path);
        existsOnDisk = isRegularFile(existing.file_path);
      } catch {
        existsOnDisk = false;
      }
      if (!existsOnDisk) {
        deleteDownloadedChapter(existing.id, userKey);
      } else if (!request.force) {
        const job: DownloadJob = {
          id: randomUUID(),
          provider,
          providerSeriesId: request.providerSeriesId,
          providerMangaId: providerRecord.id,
          chapterId: request.chapterId,
          chapterUrl,
          chapterNumber: request.chapterNumber,
          chapterTitle: request.chapterTitle,
          seriesTitle: providerRecord.title,
          seriesImage: unwrapProxiedImageUrl(providerRecord.image) ?? undefined,
          status: 'completed',
          attempts: 0,
          maxAttempts: this.retryLimit,
          filePath: existing.file_path,
          fileSize: existing.file_size ?? undefined,
          downloadId: existing.id,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          userId: userKey,
        };
        this.jobs.set(job.id, job);
        this.evictOldJobs();
        return job;
      }
    }

    this.reconcileChapters(providerRecord.id, userKey);
    const budgetMb = request.seriesBudgetMb ?? this.defaultSeriesBudgetMb;
    const budgetBytes = budgetMb * 1024 * 1024;
    const currentSize = getDownloadedSizeForSeries(providerRecord.id, userKey);
    if (currentSize >= budgetBytes) {
      throw new Error('Series storage budget exceeded');
    }

    const now = Date.now();
    const job: DownloadJob = {
      id: randomUUID(),
      provider,
      providerSeriesId: request.providerSeriesId,
      providerMangaId: providerRecord.id,
      chapterId: request.chapterId,
      chapterUrl,
      chapterNumber: request.chapterNumber,
      chapterTitle: request.chapterTitle,
      seriesTitle: providerRecord.title,
      seriesImage: cleanSeriesImage ?? unwrapProxiedImageUrl(providerRecord.image) ?? undefined,
      status: 'queued',
      attempts: 0,
      maxAttempts: this.retryLimit,
      createdAt: now,
      updatedAt: now,
      force: request.force,
      userId: userKey,
    };

    this.jobs.set(job.id, job);
    this.controllers.set(job.id, new AbortController());
    this.queue.push(job.id);
    this.pump();
    return job;
  }

  cancel(id: string, userId?: string | null): DownloadJob | null {
    const job = this.getJob(id, userId);
    if (!job) return null;
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'canceled') {
      return job;
    }
    job.cancelRequested = true;
    this.controllers.get(id)?.abort(new Error('Download canceled by user'));
    if (job.status === 'queued') {
      this.queue = this.queue.filter((queuedId) => queuedId !== id);
      job.status = 'canceled';
      job.updatedAt = Date.now();
      this.controllers.delete(id);
      this.evictOldJobs();
    }
    return job;
  }

  shutdown(): void {
    for (const [id, controller] of this.controllers.entries()) {
      controller.abort(new Error('Server shutting down'));
      const job = this.jobs.get(id);
      if (job && (job.status === 'queued' || job.status === 'downloading')) {
        job.cancelRequested = true;
        job.status = 'canceled';
        job.updatedAt = Date.now();
      }
    }
    this.queue = [];
    this.controllers.clear();
  }

  private pump(): void {
    const limit = this.concurrency;
    while (this.active < limit && this.queue.length > 0) {
      const nextId = this.queue.shift();
      if (!nextId) break;
      const job = this.jobs.get(nextId);
      if (!job) continue;
      if (job.cancelRequested) {
        job.status = 'canceled';
        job.updatedAt = Date.now();
        this.controllers.delete(nextId);
        continue;
      }
      this.active += 1;
      this.runJob(job)
        .catch((error) => {
          console.error('[download] job failed:', error);
        })
        .finally(() => {
          this.active = Math.max(0, this.active - 1);
          this.controllers.delete(job.id);
          this.evictOldJobs();
          this.pump();
        });
    }
  }

  private async runJob(job: DownloadJob): Promise<void> {
    const controller = this.controllers.get(job.id);
    const signal = controller?.signal;
    job.status = 'downloading';
    job.updatedAt = Date.now();

    while (job.attempts < job.maxAttempts) {
      if (job.cancelRequested || signal?.aborted) {
        job.status = 'canceled';
        job.updatedAt = Date.now();
        return;
      }

      job.attempts += 1;
      try {
        await this.waitForProviderWindow(job.provider, signal);
        const chapterPages = await this.scraper.getChapterImages(job.chapterUrl, job.provider, {
          signal,
        });
        const output = await this.downloadToPdf(job, chapterPages, signal);
        if (job.cancelRequested || signal?.aborted) {
          if (countFileReferences(output.filePath) === 0) {
            await unlink(output.filePath).catch(() => {
              // Best-effort cleanup of canceled output.
            });
          }
          if (output.pagesDir && countPagesDirReferences(output.pagesDir) === 0) {
            await rm(output.pagesDir, { recursive: true, force: true }).catch(() => {
              // Best-effort cleanup of canceled pages.
            });
          }
          job.status = 'canceled';
          job.updatedAt = Date.now();
          return;
        }

        const record = recordDownloadedChapter({
          providerMangaId: job.providerMangaId as number,
          chapterNumber: job.chapterNumber,
          filePath: output.filePath,
          fileSize: output.fileSize,
          pagesDir: output.pagesDir,
          userId: job.userId ?? '',
        });

        job.status = 'completed';
        job.filePath = output.filePath;
        job.fileSize = output.fileSize;
        job.downloadId = record.id;
        job.error = undefined;
        job.updatedAt = Date.now();
        return;
      } catch (error) {
        if (job.cancelRequested || signal?.aborted) {
          job.status = 'canceled';
          job.updatedAt = Date.now();
          return;
        }
        job.error = error instanceof Error ? error.message : 'Download failed';
        job.updatedAt = Date.now();
        if (job.attempts >= job.maxAttempts) {
          job.status = 'failed';
          return;
        }
      }
    }
  }

  private async waitForProviderWindow(provider: ProviderType, signal?: AbortSignal): Promise<void> {
    const interval = this.jobIntervalMs;
    if (interval <= 0) return;

    // Reserve next start slot BEFORE awaiting so concurrent workers never wake simultaneously.
    const now = Date.now();
    const scheduled = Math.max(now, this.providerNextStart.get(provider) ?? now);
    this.providerNextStart.set(provider, scheduled + interval);
    const delay = scheduled - now;
    if (delay <= 0) return;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delay);
      timer.unref?.();
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error('Download canceled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private isSeriesDirOwnedByOther(
    candidateDir: string,
    provider: ProviderType,
    providerSeriesId: string,
    providerMangaId: number,
  ): boolean {
    if (!fs.existsSync(candidateDir)) return false;

    const meta = readSeriesMeta(candidateDir);
    if (meta) {
      return meta.provider !== provider || meta.providerSeriesId !== providerSeriesId;
    }

    const resolvedCandidate = path.resolve(candidateDir);
    const prefix = resolvedCandidate.endsWith(path.sep)
      ? resolvedCandidate
      : `${resolvedCandidate}${path.sep}`;
    const existingRows = listDownloadedChapters();
    return existingRows.some(
      (row) =>
        row.provider_manga_id !== providerMangaId &&
        path.resolve(row.file_path).startsWith(prefix),
    );
  }

  private resolveSeriesDir(
    downloadsRoot: string,
    provider: ProviderType,
    providerSeriesId: string,
    seriesTitle: string,
    providerMangaId: number,
  ): string {
    const baseName = sanitizeDisplayPathSegment(seriesTitle || providerSeriesId, 120);
    const hashSuffix = createHash('sha256')
      .update(`${provider}:${providerSeriesId}`)
      .digest('hex')
      .slice(0, 6);

    const candidates = [
      baseName,
      sanitizeDisplayPathSegment(`${baseName} [${provider}]`, 120),
      sanitizeDisplayPathSegment(`${baseName} [${provider} ${hashSuffix}]`, 120),
    ];

    for (const folderName of candidates) {
      const candidateDir = assertPathInsideDir(downloadsRoot, path.join(downloadsRoot, folderName));
      if (!this.isSeriesDirOwnedByOther(candidateDir, provider, providerSeriesId, providerMangaId)) {
        return candidateDir;
      }
    }

    return assertPathInsideDir(
      downloadsRoot,
      path.join(downloadsRoot, sanitizeDisplayPathSegment(`${baseName} [${hashSuffix}]`, 120)),
    );
  }

  private async downloadCoverBestEffort(
    job: DownloadJob,
    seriesDir: string,
    downloadsRoot: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const coverUrl = unwrapProxiedImageUrl(job.seriesImage);
    if (!coverUrl || !isAllowedImageUrl(coverUrl)) return;

    const coverPath = assertPathInsideDir(downloadsRoot, path.join(seriesDir, 'cover.jpg'));
    if (isRegularFile(coverPath)) return;

    try {
      const bytes = await this.scraper.fetchImageBytes(coverUrl, job.provider, undefined, {
        signal,
        accept: 'image/jpeg,image/png,image/webp,*/*;q=0.8',
      });
      if (bytes.byteLength === 0) return;
      const tmpCover = assertPathInsideDir(
        downloadsRoot,
        path.join(seriesDir, `.cover-${randomUUID()}.tmp`),
      );
      await writeFile(tmpCover, bytes);
      await rename(tmpCover, coverPath);
    } catch {
      // Best-effort cover download: never block or fail chapter download.
    }
  }

  private async downloadToPdf(
    job: DownloadJob,
    chapterPages: ManhwaChapter,
    signal?: AbortSignal,
  ): Promise<{ filePath: string; fileSize: number; pagesDir: string | null }> {
    const downloadsRoot = this.getDownloadsRoot();
    const seriesDir = this.resolveSeriesDir(
      downloadsRoot,
      job.provider,
      job.providerSeriesId,
      job.seriesTitle || job.providerSeriesId,
      job.providerMangaId as number,
    );
    const paddedChapter = formatChapterFileNumber(job.chapterNumber || 'chapter');
    const targetPdfPath = assertPathInsideDir(
      downloadsRoot,
      path.join(seriesDir, `Chapter ${paddedChapter}.pdf`),
    );
    const pagesDir = assertPathInsideDir(
      downloadsRoot,
      path.join(seriesDir, '.pages', `ch-${paddedChapter}`),
    );

    await mkdir(seriesDir, { recursive: true });
    const metaPath = assertPathInsideDir(downloadsRoot, path.join(seriesDir, SERIES_META_FILENAME));
    if (!fs.existsSync(metaPath)) {
      await writeFile(
        metaPath,
        JSON.stringify({
          provider: job.provider,
          providerSeriesId: job.providerSeriesId,
          providerMangaId: job.providerMangaId,
        }),
        'utf8',
      );
    }

    const cookieHeaders =
      chapterPages[0]?.img
        ? ScraperService.getHttpClientHeaders(job.provider, chapterPages[0].img)
        : undefined;

    const downloadOptions: PDFDownloadOptions & { keepPagesDir?: string } = {
      path: targetPdfPath,
      concurrency: this.imageConcurrency,
      headers: cookieHeaders,
      // Always route image downloads through ScraperService for SSRF, redirect, cookie, and MIME checks.
      fetchImage: (url, init) =>
        this.scraper.fetchImageBytes(url, job.provider, init.referer, {
          ...init,
          accept: 'image/webp,image/png,image/jpeg,*/*;q=0.8',
        }),
      signal,
      force: job.force,
      keepPagesDir: pagesDir,
      onProgress: (progress) => {
        job.progress = progress;
        job.updatedAt = Date.now();
      },
    };

    const result = await this.downloader.downloadChapter(chapterPages, downloadOptions);

    if (!result.success || !result.pdfPath) {
      if (countPagesDirReferences(pagesDir) === 0) {
        await rm(pagesDir, { recursive: true, force: true }).catch(() => {
          // Best-effort cleanup on failed PDF build.
        });
      }
      throw result.errors[0] || new Error('Download failed');
    }

    await this.downloadCoverBestEffort(job, seriesDir, downloadsRoot, signal);

    let hasLocalPages = false;
    if (fs.existsSync(pagesDir)) {
      const files = await readdir(pagesDir);
      hasLocalPages = files.length > 0;
    }

    const stat = fs.statSync(result.pdfPath);
    return {
      filePath: result.pdfPath,
      fileSize: stat.size,
      pagesDir: hasLocalPages ? pagesDir : null,
    };
  }
}

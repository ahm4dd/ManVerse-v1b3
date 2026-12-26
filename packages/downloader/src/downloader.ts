import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pLimit from 'p-limit';
import {
  ImageExtensions,
  defaultBrowserConfig,
  type DownloadOptions,
  type DownloadResult,
  type IDownloader,
  type ManhwaChapter,
} from '@manverse/core';
import {
  defaultConcurrentDownloads,
  defaultDownloadRetries,
  downloadUserAgent,
  timeoutPerImageDownload,
} from './constants.ts';

export interface FileSystemDownloadOptions extends DownloadOptions {
  /** Optional directory where ordered page files (001.jpg, 002.png, ...) are preserved atomically. */
  keepPagesDir?: string;
}

function resolveExtensionFromUrl(rawUrl: string): string {
  try {
    const pathname = new URL(rawUrl).pathname;
    const ext = path.extname(pathname).toLowerCase();
    if (/^\.[a-z0-9]{2,5}$/.test(ext)) {
      return ext;
    }
  } catch {
    // Fallback to .jpg for malformed URLs.
  }
  return ImageExtensions.JPG;
}

async function detectPageExtension(filePath: string): Promise<string> {
  try {
    const buf = await readFile(filePath);
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return '.jpg';
    }
    if (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      return '.png';
    }
    if (
      buf.length >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP'
    ) {
      return '.webp';
    }
    if (buf.length >= 4 && buf.toString('ascii', 0, 3) === 'GIF') {
      return '.gif';
    }
  } catch {
    // Fall back to path extension if reading fails.
  }
  return path.extname(filePath).toLowerCase() || ImageExtensions.JPG;
}

function isNonRetryableDownloadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const err = error as Error & { code?: unknown; status?: unknown };
  if (err.code === 'INVALID_URL' || err.code === 'NOT_FOUND' || err.code === 'ABORTED') {
    return true;
  }
  if (
    typeof err.status === 'number' &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 429 &&
    err.code !== 'CLOUDFLARE_CHALLENGE'
  ) {
    return true;
  }
  const statusMatch = error.message.match(/HTTP (?:Error )?(\d{3})/);
  if (statusMatch) {
    const status = Number.parseInt(statusMatch[1], 10);
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
      return true;
    }
  }
  return false;
}

function createCombinedSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Image download timed out after ${timeoutMs}ms`));
  }, Math.max(1, timeoutMs));
  timer.unref?.();

  const onAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('Download aborted'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onAbort();
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onAbort);
      }
    },
  };
}

async function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error('Download aborted');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Download aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function preserveOrderedPagesAtomically(
  orderedFiles: string[],
  keepPagesDir: string,
): Promise<void> {
  const parentDir = path.dirname(keepPagesDir);
  await mkdir(parentDir, { recursive: true });
  const stagingDir = path.join(parentDir, `.tmp-pages-${randomUUID()}`);

  try {
    await mkdir(stagingDir, { recursive: true });
    for (let i = 0; i < orderedFiles.length; i += 1) {
      const srcFile = orderedFiles[i];
      const ext = await detectPageExtension(srcFile);
      const pageFileName = `${String(i + 1).padStart(3, '0')}${ext}`;
      await copyFile(srcFile, path.join(stagingDir, pageFileName));
    }
    await rm(keepPagesDir, { recursive: true, force: true });
    await rename(stagingDir, keepPagesDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {
      // Best-effort cleanup of staging directory.
    });
    throw error;
  }
}

export class FileSystemDownloader implements IDownloader {
  async downloadChapter(
    chapter: ManhwaChapter,
    options: FileSystemDownloadOptions,
  ): Promise<DownloadResult> {
    const startTime = Date.now();
    if (!Array.isArray(chapter) || chapter.length === 0) {
      return {
        success: false,
        files: [],
        errors: [new Error('Chapter contains no images to download')],
        timeTakenMs: Date.now() - startTime,
      };
    }

    const {
      path: outputDir,
      concurrency = defaultConcurrentDownloads,
      headers = {},
      signal,
      fetchImage,
      timeoutMs = timeoutPerImageDownload,
      retries = defaultDownloadRetries,
      onProgress,
      keepPagesDir,
    } = options;

    const errors: Error[] = [];
    const downloadedFiles: string[] = [];

    await mkdir(outputDir, { recursive: true });

    const limit = pLimit(Math.max(1, concurrency));
    let completed = 0;
    const total = chapter.length;
    onProgress?.({ total, current: 0 });

    const tasks = chapter.map((item, index) =>
      limit(async () => {
        if (signal?.aborted) {
          errors.push(new Error('Download aborted'));
          return;
        }

        const urlExt = resolveExtensionFromUrl(item.img);
        const fileName = `${(index + 1).toString().padStart(4, '0')}${urlExt}`;
        const filePath = path.join(outputDir, fileName);

        const requestHeaders: Record<string, string> = {
          ...headers,
          ...(item.headerForImage ? { Referer: item.headerForImage } : {}),
          'User-Agent':
            headers['User-Agent'] || defaultBrowserConfig.userAgent || downloadUserAgent,
        };

        try {
          await this.downloadFileWithRetry(item.img, filePath, requestHeaders, {
            signal,
            timeoutMs,
            retries: Math.max(0, retries),
            fetchImage,
          });
          downloadedFiles.push(filePath);
          completed += 1;
          onProgress?.({ total, current: completed, currentFile: fileName });
        } catch (error) {
          const err =
            error instanceof Error ? error : new Error(`Failed to download ${item.img}`);
          errors.push(err);
        }
      }),
    );

    await Promise.all(tasks);
    downloadedFiles.sort();

    if (keepPagesDir && errors.length === 0 && !signal?.aborted) {
      try {
        await preserveOrderedPagesAtomically(downloadedFiles, keepPagesDir);
      } catch (error) {
        errors.push(
          error instanceof Error ? error : new Error('Failed to preserve ordered local pages'),
        );
      }
    }

    return {
      success: errors.length === 0 && !signal?.aborted,
      files: downloadedFiles,
      errors,
      timeTakenMs: Date.now() - startTime,
    };
  }

  private async downloadFileWithRetry(
    url: string,
    dest: string,
    headers: Record<string, string>,
    opts: {
      signal?: AbortSignal;
      timeoutMs: number;
      retries: number;
      fetchImage?: DownloadOptions['fetchImage'];
    },
  ): Promise<void> {
    let lastError: unknown;
    const maxAttempts = opts.retries + 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (opts.signal?.aborted) {
        throw new Error('Download aborted');
      }

      try {
        await this.downloadFile(url, dest, headers, opts.timeoutMs, opts.signal, opts.fetchImage);
        return;
      } catch (error) {
        lastError = error;
        if (opts.signal?.aborted || attempt + 1 >= maxAttempts || isNonRetryableDownloadError(error)) {
          throw error;
        }
        const backoffMs = 250 * Math.pow(2, attempt);
        await delayWithAbort(backoffMs, opts.signal);
      }
    }

    throw lastError instanceof Error ? lastError : new Error(`Failed to download ${url}`);
  }

  private async downloadFile(
    url: string,
    dest: string,
    headers: Record<string, string>,
    timeoutMs: number,
    externalSignal?: AbortSignal,
    fetchImage?: DownloadOptions['fetchImage'],
  ): Promise<void> {
    const { signal, cleanup } = createCombinedSignal(timeoutMs, externalSignal);
    try {
      if (fetchImage) {
        await writeFile(dest, await fetchImage(url, { referer: headers.Referer, signal }));
        return;
      }
      const response = await fetch(url, {
        method: 'GET',
        headers,
        signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP Error ${response.status}: ${response.statusText}`);
      }

      const data = new Uint8Array(await response.arrayBuffer());
      await writeFile(dest, data);
    } finally {
      cleanup();
    }
  }
}

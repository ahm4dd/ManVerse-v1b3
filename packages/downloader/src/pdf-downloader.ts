import { randomUUID } from 'node:crypto';
import { access, copyFile, mkdir, rename, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  IDownloader,
  IPDFGenerator,
  ManhwaChapter,
  PDFDownloadOptions,
  PDFDownloadResult,
} from '@manverse/core';
import { PDFDownloaderConstants } from './constants.ts';

async function fileExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function moveFileAtomic(source: string, destination: string): Promise<void> {
  try {
    await rename(source, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'EXDEV') {
      await copyFile(source, destination);
      await unlink(source);
      return;
    }
    throw error;
  }
}

/**
 * PDFDownloader downloads chapter images into an isolated temp directory under
 * os.tmpdir(), generates the PDF atomically, moves it into place, and always
 * cleans up temp files on both success and failure.
 */
export class PDFDownloader implements IDownloader {
  private imageDownloader: IDownloader;
  private pdfGenerator: IPDFGenerator;

  constructor(imageDownloader: IDownloader, pdfGenerator: IPDFGenerator) {
    this.imageDownloader = imageDownloader;
    this.pdfGenerator = pdfGenerator;
  }

  async downloadChapter(
    chapter: ManhwaChapter,
    options: PDFDownloadOptions,
  ): Promise<PDFDownloadResult> {
    const startTime = Date.now();

    const expectedPdfPath = options.path.endsWith(PDFDownloaderConstants.PDF_EXTENSION)
      ? options.path
      : `${options.path}${PDFDownloaderConstants.PDF_EXTENSION}`;

    if ((await fileExists(expectedPdfPath)) && !options.force) {
      return {
        success: true,
        files: [],
        errors: [],
        timeTakenMs: 0,
        pdfPath: expectedPdfPath,
      };
    }

    const tempDir = path.join(os.tmpdir(), `${PDFDownloaderConstants.TEMP_DIR_PREFIX}${randomUUID()}`);
    const imagesDir = path.join(tempDir, 'images');
    const tempPdfPath = path.join(tempDir, 'chapter.pdf');
    let shouldKeepImages = false;

    try {
      await mkdir(imagesDir, { recursive: true });

      const downloadResult = await this.imageDownloader.downloadChapter(chapter, {
        ...options,
        path: imagesDir,
      });

      if (!downloadResult.success) {
        return {
          ...downloadResult,
          pdfPath: '',
          timeTakenMs: Date.now() - startTime,
        };
      }

      if (options.signal?.aborted) {
        return {
          ...downloadResult,
          success: false,
          errors: [...downloadResult.errors, new Error('Download aborted')],
          pdfPath: '',
          timeTakenMs: Date.now() - startTime,
        };
      }

      await this.pdfGenerator.generate(downloadResult.files, tempPdfPath);

      // Ensure only the parent directory of the target .pdf file exists (fixes EISDIR bug!).
      await mkdir(path.dirname(expectedPdfPath), { recursive: true });
      await moveFileAtomic(tempPdfPath, expectedPdfPath);

      shouldKeepImages = Boolean(options.keepImages);
      return {
        ...downloadResult,
        pdfPath: expectedPdfPath,
        timeTakenMs: Date.now() - startTime,
      };
    } catch (error) {
      const err = error instanceof Error ? error : new Error('PDF generation failed');
      return {
        success: false,
        files: [],
        errors: [err],
        pdfPath: '',
        timeTakenMs: Date.now() - startTime,
      };
    } finally {
      if (!shouldKeepImages) {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {
          // Best-effort temp cleanup.
        });
      }
    }
  }
}

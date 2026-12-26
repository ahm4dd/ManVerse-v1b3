import fs from 'node:fs';
import { unlink } from 'node:fs/promises';
import PDFDocument from 'pdfkit';
import pLimit from 'p-limit';
import type { IPDFGenerator } from '@manverse/core';
import { PDFConstants } from './constants.ts';
import { clampPdfDimensions, prepareImageForPdf } from './image-codec.ts';

export class PDFKitGenerator implements IPDFGenerator {
  async generate(imagePaths: string[], outputPath: string): Promise<void> {
    if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
      throw new Error('At least one image path is required to generate a PDF');
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const doc = new PDFDocument({ autoFirstPage: false, font: '' });
      const stream = fs.createWriteStream(outputPath);

      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        const err = error instanceof Error ? error : new Error(String(error));
        try {
          doc.unpipe(stream);
        } catch {
          // Ignore unpipe errors during teardown.
        }
        stream.destroy();
        void unlink(outputPath).catch(() => {
          // Best-effort removal of partial/corrupt output file.
        });
        reject(err);
      };

      doc.on('error', fail);
      stream.on('error', fail);
      stream.on('finish', () => {
        if (settled) return;
        settled = true;
        resolve();
      });

      doc.pipe(stream);

      this.processImages(doc, imagePaths)
        .then(() => {
          if (!settled) {
            doc.end();
          }
        })
        .catch(fail);
    });
  }

  private async processImages(doc: PDFKit.PDFDocument, imagePaths: string[]): Promise<void> {
    const limit = pLimit(PDFConstants.CONCURRENCY);

    for (let i = 0; i < imagePaths.length; i += PDFConstants.BATCH_SIZE) {
      const batchPaths = imagePaths.slice(i, i + PDFConstants.BATCH_SIZE);
      const prepared = await Promise.all(
        batchPaths.map((filePath) => limit(() => prepareImageForPdf(filePath))),
      );

      for (const img of prepared) {
        const pageDims = clampPdfDimensions(
          img.width,
          img.height,
          PDFConstants.MAX_PDF_PAGE_POINTS,
        );
        if (pageDims.width <= 0 || pageDims.height <= 0) continue;

        doc.addPage({
          size: [pageDims.width, pageDims.height],
          margin: PDFConstants.DEFAULT_MARGIN,
        });

        doc.image(img.buffer, 0, 0, {
          width: pageDims.width,
          height: pageDims.height,
        });
      }
    }
  }
}

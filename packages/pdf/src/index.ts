export { PDFKitGenerator } from './generator.ts';
export { PDFConstants } from './constants.ts';
export {
  clampPdfDimensions,
  decodeWebpToJpeg,
  detectImageFormat,
  parseJpegDimensions,
  parsePngDimensions,
  prepareImageForPdf,
} from './image-codec.ts';

import { PDFKitGenerator } from './generator.ts';

/** @deprecated Use PDFKitGenerator class instead */
export async function convertWebPToPdf(webpFiles: string[], outputPath: string): Promise<void> {
  const generator = new PDFKitGenerator();
  await generator.generate(webpFiles, outputPath);
}

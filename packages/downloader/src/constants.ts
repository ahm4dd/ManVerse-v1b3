import { defaultBrowserConfig } from '@manverse/core';

export const defaultConcurrentDownloads = 5;
export const downloadUserAgent = defaultBrowserConfig.userAgent as string;
export const timeoutPerImageDownload = 30_000;
export const defaultDownloadRetries = 3;

export const PDFDownloaderConstants = {
  TEMP_DIR_PREFIX: 'manverse-pdf-',
  PDF_EXTENSION: '.pdf',
};

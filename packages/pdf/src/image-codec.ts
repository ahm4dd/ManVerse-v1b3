import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import jpegJs from 'jpeg-js';
import { PDFConstants } from './constants.ts';
import { WEBP_DEC_WASM_BASE64 } from './webp-wasm-data.ts';

export type SupportedImageFormat = 'jpeg' | 'png' | 'webp' | 'unknown';

export interface PreparedPdfImage {
  buffer: Buffer;
  width: number;
  height: number;
  format: 'jpeg' | 'png';
}

const require = createRequire(import.meta.url);
let webpDecodePromise: Promise<(buf: ArrayBuffer) => Promise<ImageData>> | null = null;

export function detectImageFormat(buf: Buffer): SupportedImageFormat {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return 'unknown';
}

export function parsePngDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Invalid PNG header: missing IHDR chunk');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width === 0 || height === 0) {
    throw new Error('Invalid PNG dimensions');
  }
  return { width, height };
}

export function parseJpegDimensions(buf: Buffer): { width: number; height: number } {
  let offset = 2; // skip SOI (0xFFD8)
  while (offset < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    offset += 2;

    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (offset + 2 > buf.length) break;
    const segmentLength = buf.readUInt16BE(offset);

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (offset + 7 > buf.length) break;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width === 0 || height === 0) {
        throw new Error('Invalid JPEG dimensions');
      }
      return { width, height };
    }

    offset += segmentLength;
  }

  throw new Error('Invalid JPEG image: SOF marker not found');
}

export function clampPdfDimensions(
  width: number,
  height: number,
  maxPoints: number = PDFConstants.MAX_PDF_PAGE_POINTS,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: 0, height: 0 };
  }
  const largest = Math.max(width, height);
  if (largest <= maxPoints) {
    return { width, height };
  }
  const scale = maxPoints / largest;
  return {
    width: Math.max(1, Math.round(width * scale * 100) / 100),
    height: Math.max(1, Math.round(height * scale * 100) / 100),
  };
}

export async function loadWebpDecoderWasmBytes(
  readWasmFile?: () => Promise<Uint8Array>,
): Promise<Uint8Array> {
  try {
    if (readWasmFile) {
      return await readWasmFile();
    }
    const wasmPath = require.resolve('@jsquash/webp/codec/dec/webp_dec.wasm');
    return await readFile(wasmPath);
  } catch {
    // Embedded base64 fallback for compiled single-file sidecars where node_modules is absent.
    return Buffer.from(WEBP_DEC_WASM_BASE64, 'base64');
  }
}

async function getWebpDecoder(): Promise<(buf: ArrayBuffer) => Promise<ImageData>> {
  if (!webpDecodePromise) {
    webpDecodePromise = (async () => {
      const decodeModule = (await import('@jsquash/webp/decode.js')) as {
        init: (moduleOrOpts: WebAssembly.Module) => Promise<void>;
        default: (buffer: ArrayBuffer) => Promise<ImageData>;
      };
      const wasmBytes = await loadWebpDecoderWasmBytes();
      const wasmModule = await WebAssembly.compile(new Uint8Array(wasmBytes));
      await decodeModule.init(wasmModule);
      return decodeModule.default;
    })();
  }
  return webpDecodePromise;
}

export async function decodeWebpToJpeg(
  buf: Buffer,
  quality: number = PDFConstants.WEBP_JPEG_QUALITY,
): Promise<PreparedPdfImage> {
  const decode = await getWebpDecoder();
  const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const imageData = await decode(arrayBuffer);
  const encoded = jpegJs.encode(
    {
      data: Buffer.from(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength),
      width: imageData.width,
      height: imageData.height,
    },
    quality,
  );
  return {
    buffer: Buffer.from(encoded.data),
    width: imageData.width,
    height: imageData.height,
    format: 'jpeg',
  };
}

export async function prepareImageForPdf(filePath: string): Promise<PreparedPdfImage> {
  const raw = await readFile(filePath);
  const format = detectImageFormat(raw);

  if (format === 'jpeg') {
    const dims = parseJpegDimensions(raw);
    return { buffer: raw, width: dims.width, height: dims.height, format: 'jpeg' };
  }

  if (format === 'png') {
    const dims = parsePngDimensions(raw);
    return { buffer: raw, width: dims.width, height: dims.height, format: 'png' };
  }

  if (format === 'webp') {
    return decodeWebpToJpeg(raw);
  }

  throw new Error(`Unsupported or corrupt image format in ${filePath}`);
}

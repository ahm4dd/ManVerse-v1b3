import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import jpegJs from 'jpeg-js';
import {
  PDFKitGenerator,
  clampPdfDimensions,
  decodeWebpToJpeg,
  detectImageFormat,
  prepareImageForPdf,
} from './index.ts';
import { loadWebpDecoderWasmBytes } from './image-codec.ts';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createTinyPng(width = 2, height = 2): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rawRows = Buffer.alloc((width * 3 + 1) * height, 128);
  for (let y = 0; y < height; y += 1) {
    rawRows[y * (width * 3 + 1)] = 0; // filter type 0
  }
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(rawRows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const TINY_PNG = createTinyPng(2, 2);

// Valid 1x1 lossless WebP image (VP8L).
const TINY_WEBP = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');

function createTinyJpeg(): Buffer {
  const width = 4;
  const height = 2;
  const data = Buffer.alloc(width * height * 4, 200);
  return Buffer.from(jpegJs.encode({ data, width, height }, 85).data);
}

describe('image codec and dimension clamping', () => {
  it('detects jpeg/png/webp magic bytes and clamps ultra-tall webtoon pages', () => {
    const jpeg = createTinyJpeg();
    assert.equal(detectImageFormat(jpeg), 'jpeg');
    assert.equal(detectImageFormat(TINY_PNG), 'png');
    assert.equal(detectImageFormat(TINY_WEBP), 'webp');
    assert.equal(detectImageFormat(Buffer.from('not-an-image')), 'unknown');

    const clamped = clampPdfDimensions(800, 28800, 14400);
    assert.equal(clamped.height, 14400);
    assert.equal(clamped.width, 400);
  });

  it('passes JPEG and PNG straight through without re-encoding', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mv-pdf-codec-'));
    try {
      const jpgPath = path.join(dir, 'a.jpg');
      const pngPath = path.join(dir, 'b.png');
      const jpeg = createTinyJpeg();
      await writeFile(jpgPath, jpeg);
      await writeFile(pngPath, TINY_PNG);

      const prepJpg = await prepareImageForPdf(jpgPath);
      assert.equal(prepJpg.format, 'jpeg');
      assert.equal(prepJpg.width, 4);
      assert.equal(prepJpg.height, 2);
      assert.equal(prepJpg.buffer.equals(jpeg), true);

      const prepPng = await prepareImageForPdf(pngPath);
      assert.equal(prepPng.format, 'png');
      assert.equal(prepPng.width, 2);
      assert.equal(prepPng.height, 2);
      assert.equal(prepPng.buffer.equals(TINY_PNG), true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('converts WebP to JPEG via pure-WASM @jsquash/webp', async () => {
    const converted = await decodeWebpToJpeg(TINY_WEBP, 88);
    assert.equal(converted.format, 'jpeg');
    assert.equal(converted.width, 1);
    assert.equal(converted.height, 1);
    assert.equal(detectImageFormat(converted.buffer), 'jpeg');
  });

  it('falls back to embedded WASM bytes when file loading fails and compiles cleanly', async () => {
    const fallbackBytes = await loadWebpDecoderWasmBytes(async () => {
      throw new Error('ENOENT: simulated compiled sidecar missing node_modules');
    });
    assert.ok(fallbackBytes.byteLength > 10_000);
    const compiled = await WebAssembly.compile(new Uint8Array(fallbackBytes));
    assert.ok(compiled instanceof WebAssembly.Module);
  });
});

describe('PDFKitGenerator', () => {
  it('rejects cleanly when imagePaths is empty', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mv-pdf-empty-'));
    const outPath = path.join(dir, 'empty.pdf');
    try {
      await assert.rejects(
        () => new PDFKitGenerator().generate([], outPath),
        /at least one image/i,
      );
      await assert.rejects(() => access(outPath));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('generates a valid multi-format PDF from JPEG, PNG, and WebP', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mv-pdf-gen-'));
    try {
      const jpgPath = path.join(dir, '1.jpg');
      const pngPath = path.join(dir, '2.png');
      const webpPath = path.join(dir, '3.webp');
      const outPath = path.join(dir, 'chapter.pdf');

      await writeFile(jpgPath, createTinyJpeg());
      await writeFile(pngPath, TINY_PNG);
      await writeFile(webpPath, TINY_WEBP);

      await new PDFKitGenerator().generate([jpgPath, pngPath, webpPath], outPath);
      const pdfBytes = await readFile(outPath);
      assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
      assert.equal(pdfBytes.includes(Buffer.from('%%EOF')), true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects cleanly and removes partial output on corrupt input', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mv-pdf-err-'));
    try {
      const badPath = path.join(dir, 'bad.bin');
      const outPath = path.join(dir, 'corrupt.pdf');
      await writeFile(badPath, Buffer.from('garbage'));

      await assert.rejects(() => new PDFKitGenerator().generate([badPath], outPath));
      await assert.rejects(() => access(outPath));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

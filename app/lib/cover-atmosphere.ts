import { getOpticsTier } from './optics';

type Rgb = [number, number, number];

const MAX_CACHE = 64;
const SAMPLE_SIZE = 16;
const colorCache = new Map<string, Rgb>();

let activeUrl: string | null = null;
let requestToken = 0;

function readThemeFallback(): Rgb {
  if (typeof document === 'undefined') return [242, 184, 128];
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--c-primary').trim();
  const parts = raw.split(/\s+/).map(Number);
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return [parts[0], parts[1], parts[2]];
  }
  return [242, 184, 128];
}

function isLightTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return getComputedStyle(document.documentElement).colorScheme === 'light';
}

function writeAtmosphere([r, g, b]: Rgb, opacity: number): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement.style;
  root.setProperty('--atmo-r', String(Math.round(r)));
  root.setProperty('--atmo-g', String(Math.round(g)));
  root.setProperty('--atmo-b', String(Math.round(b)));
  root.setProperty('--atmo-opacity', opacity.toFixed(3));
}

function clampTone([r, g, b]: Rgb): Rgb {
  // Desaturate gently and clamp luminance so the ambient wash feels atmospheric, never neon.
  const mean = (r + g + b) / 3;
  const sat = 0.62;
  let cr = mean + (r - mean) * sat;
  let cg = mean + (g - mean) * sat;
  let cb = mean + (b - mean) * sat;

  const luma = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
  const targetMax = isLightTheme() ? 190 : 175;
  const targetMin = isLightTheme() ? 70 : 52;
  if (luma > targetMax && luma > 0) {
    const scale = targetMax / luma;
    cr *= scale;
    cg *= scale;
    cb *= scale;
  } else if (luma < targetMin) {
    const scale = luma > 1 ? targetMin / luma : 1;
    cr = luma > 1 ? cr * scale : targetMin;
    cg = luma > 1 ? cg * scale : targetMin;
    cb = luma > 1 ? cb * scale : targetMin;
  }

  return [
    Math.max(0, Math.min(255, Math.round(cr))),
    Math.max(0, Math.min(255, Math.round(cg))),
    Math.max(0, Math.min(255, Math.round(cb))),
  ];
}

function cacheSet(url: string, rgb: Rgb): void {
  colorCache.delete(url);
  colorCache.set(url, rgb);
  if (colorCache.size > MAX_CACHE) {
    const oldest = colorCache.keys().next().value;
    if (oldest !== undefined) colorCache.delete(oldest);
  }
}

function sampleImageColor(url: string): Promise<Rgb> {
  const cached = colorCache.get(url);
  if (cached) {
    cacheSet(url, cached);
    return Promise.resolve(cached);
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const finish = (rgb: Rgb) => {
      cacheSet(url, rgb);
      resolve(rgb);
    };

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = SAMPLE_SIZE;
        canvas.height = SAMPLE_SIZE;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          finish(clampTone(readThemeFallback()));
          return;
        }
        ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let wSum = 0;

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const chroma = (max - min) / 255;
          const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          // Favor expressive mid-tones over pure black/white cover margins.
          const midWeight = 1 - Math.abs(luma - 0.48) * 1.4;
          const weight = Math.max(0.08, midWeight) * (0.25 + chroma * 1.75);
          rSum += r * weight;
          gSum += g * weight;
          bSum += b * weight;
          wSum += weight;
        }

        if (wSum <= 0) {
          finish(clampTone(readThemeFallback()));
          return;
        }
        finish(clampTone([rSum / wSum, gSum / wSum, bSum / wSum]));
      } catch {
        // Cross-origin tainted canvas falls back cleanly to the theme accent.
        finish(clampTone(readThemeFallback()));
      }
    };

    img.onerror = () => {
      finish(clampTone(readThemeFallback()));
    };

    img.src = url;
  });
}

export function applyCoverAtmosphere(imageUrl: string | null | undefined): void {
  if (typeof document === 'undefined') return;
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(hover: none) and (pointer: coarse)').matches
  ) {
    return;
  }
  if (!imageUrl || getOpticsTier() === 'minimal') {
    clearCoverAtmosphere();
    return;
  }
  if (activeUrl === imageUrl) return;

  activeUrl = imageUrl;
  const token = ++requestToken;
  const targetOpacity = isLightTheme() ? 0.075 : 0.14;

  void sampleImageColor(imageUrl).then((rgb) => {
    if (token !== requestToken || getOpticsTier() === 'minimal') return;
    writeAtmosphere(rgb, targetOpacity);
  });
}

export function clearCoverAtmosphere(): void {
  if (typeof document === 'undefined') return;
  activeUrl = null;
  requestToken += 1;
  document.documentElement.style.setProperty('--atmo-opacity', '0');
}

export interface AttrReadable {
  readonly length: number;
  attr(name: string): string | undefined;
}

export function normalizeText(value?: string | null): string {
  return value?.replace(/\s+/g, ' ').trim() ?? '';
}

export function normalizeUrl(raw: string | undefined | null, baseUrl: string): string {
  const cleaned = raw?.trim() ?? '';
  if (!cleaned) return '';
  if (/^(data:|blob:|javascript:|mailto:)/i.test(cleaned)) return '';

  try {
    const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    return new URL(cleaned, base).toString();
  } catch {
    // Reject malformed URL fragments instead of producing broken links.
    return '';
  }
}

export function pickBestSrcset(srcset?: string | null): string {
  if (!srcset) return '';
  const candidates = srcset
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const parts = entry.split(/\s+/);
      const url = parts[0] ?? '';
      const descriptor = parts[1] ?? '';
      let score = 0;
      const wMatch = descriptor.match(/^(\d+)w$/i);
      const xMatch = descriptor.match(/^(\d+(?:\.\d+)?)x$/i);
      if (wMatch) score = Number(wMatch[1]);
      else if (xMatch) score = Number(xMatch[1]) * 1000;
      return { url, score };
    })
    .filter((entry) => entry.url.length > 0);

  if (candidates.length === 0) return '';
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].url;
}

export function extractImageSrc($el: AttrReadable, baseUrl: string): string {
  if ($el.length === 0) return '';
  const srcset =
    $el.attr('data-srcset') || $el.attr('data-lazy-srcset') || $el.attr('srcset');
  const raw =
    $el.attr('data-src') ||
    $el.attr('data-lazy-src') ||
    $el.attr('data-original') ||
    $el.attr('data-orig-file') ||
    $el.attr('data-full') ||
    pickBestSrcset(srcset) ||
    $el.attr('src') ||
    '';
  return normalizeUrl(raw, baseUrl);
}

export function parseChapterNumber(text: string, fallbackUrl?: string): string {
  const cleaned = normalizeText(text);

  // Explicit chapter label takes precedence so "Season 2 Chapter 15.5" parses as "15.5".
  const labelMatch = cleaned.match(/(?:chapter|chap|ch\.?)\s*[:#\-–—]*\s*(\d+(?:\.\d+)?)/i);
  if (labelMatch?.[1]) {
    return labelMatch[1];
  }

  if (fallbackUrl) {
    const urlMatch = fallbackUrl.match(/(?:chapter|ch)[-_/.](\d+(?:\.\d+)?)/i);
    if (urlMatch?.[1]) {
      return urlMatch[1];
    }
  }

  const standalone = cleaned.match(/\b(\d+(?:\.\d+)?)\b/);
  return standalone?.[1] ?? '';
}

export function sanitizeTitle(value: string): string {
  const trimmed = normalizeText(value);
  if (!trimmed) return '';

  let next = trimmed.replace(/^read\b[:\s-]*/i, '');
  next = next.replace(/\b(manhwa|manga|webtoon|comic)\b/gi, '');
  next = next.replace(/\bfor free\b/gi, '');
  next = next.replace(/\s{2,}/g, ' ').trim();
  return next || trimmed;
}

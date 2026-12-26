import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8');

const themes = [...css.matchAll(/^\.theme-([a-z]+) \{([^}]*)\}/gm)].map(([, name, body]) => {
  const colors: Record<string, number[]> = {};
  for (const [, token, r, g, b] of body.matchAll(/--c-([a-z-]+):\s*(\d+) (\d+) (\d+)/g)) {
    colors[token] = [Number(r), Number(g), Number(b)];
  }
  return { name, colors };
});

const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((value) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: number[], b: number[]) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

describe('theme readability', () => {
  it('finds every theme', () => {
    expect(themes.length).toBeGreaterThanOrEqual(10);
  });

  // WCAG AA for body text, on both surfaces text is drawn on.
  it.each(themes)('$name keeps all text readable', ({ colors }) => {
    const failures: string[] = [];
    for (const text of ['text-main', 'text-secondary', 'text-muted', 'text-faint']) {
      for (const behind of ['background', 'surface']) {
        const ratio = contrast(colors[text], colors[behind]);
        if (ratio < 4.5) failures.push(`${text} on ${behind}: ${ratio.toFixed(2)}`);
      }
    }
    const button = contrast(colors['on-primary'], colors.primary);
    if (button < 4.5) failures.push(`on-primary on primary: ${button.toFixed(2)}`);
    expect(failures).toEqual([]);
  });
});

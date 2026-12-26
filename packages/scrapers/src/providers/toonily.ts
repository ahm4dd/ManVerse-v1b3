import { ProviderMetadata, Providers } from '@manverse/core';
import { MadaraProvider } from './madara.ts';

const META = ProviderMetadata[Providers.Toonily];

export class ToonilyScraper extends MadaraProvider {
  constructor() {
    super({
      provider: Providers.Toonily,
      baseUrl: META.baseUrl,
      defaultReferer: META.referer,
      seriesUrlIncludes: META.seriesPathHints,
      // Without it Toonily leaves adult series, much of its catalog, out of search.
      cookies: [{ name: 'toonily-mature', value: '1' }],
    });
  }

  /**
   * Toonily's search finds nothing for a title with an apostrophe in it, so drop
   * possessives and other punctuation.
   */
  protected override searchQuery(term: string): string {
    const words = term
      .replace(/['’‘]s(?![\p{L}\p{N}])/giu, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
    return words || term;
  }
}

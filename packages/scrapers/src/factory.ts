import { Providers, type ProviderType } from '@manverse/core';
import { AsuraScansScraper } from './providers/asura.ts';
import { MangaFireScraper } from './providers/mangafire.ts';
import { MangaGGScraper } from './providers/mangagg.ts';
import { ToonilyScraper } from './providers/toonily.ts';
import type { IProviderScraper } from './types.ts';

export class ScraperFactory {
  static createScraper(provider: ProviderType): IProviderScraper {
    switch (provider) {
      case Providers.AsuraScans:
        return new AsuraScansScraper();
      case Providers.MangaGG:
        return new MangaGGScraper();
      case Providers.Toonily:
        return new ToonilyScraper();
      case Providers.MangaFire:
        return new MangaFireScraper();
      default: {
        const exhaustive: never = provider;
        throw new Error(`Unsupported provider: ${String(exhaustive)}`);
      }
    }
  }
}

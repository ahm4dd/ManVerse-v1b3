import { ProviderMetadata, Providers } from '@manverse/core';
import { MadaraProvider } from './madara.ts';

const META = ProviderMetadata[Providers.MangaGG];

export class MangaGGScraper extends MadaraProvider {
  constructor() {
    super({
      provider: Providers.MangaGG,
      baseUrl: META.baseUrl,
      defaultReferer: META.referer,
      seriesUrlIncludes: META.seriesPathHints,
    });
  }
}

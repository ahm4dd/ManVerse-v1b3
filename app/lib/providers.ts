import {
  Providers,
  ProviderList,
  ProviderMetadata,
  StableProviderList,
  ExperimentalProviderList,
  type ProviderType,
} from '@manverse/core/providers';

export type Source = 'AniList' | 'AllProviders' | ProviderType;

export const providerOptions = StableProviderList;
export const experimentalProviderOptions = ExperimentalProviderList;
export const allProviderOptions = ProviderList;

export const providerApiSource = (provider: ProviderType): string =>
  ProviderMetadata[provider]?.apiSource ?? provider.toLowerCase();

export const providerLabel = (provider: ProviderType): string =>
  ProviderMetadata[provider]?.label ?? provider;

export const providerShortLabel = (provider: ProviderType): string =>
  ProviderMetadata[provider]?.shortLabel ?? provider;

export const providerBaseUrl = (provider: ProviderType): string =>
  ProviderMetadata[provider]?.baseUrl ?? '';

export const providerReferer = (provider: ProviderType): string =>
  ProviderMetadata[provider]?.referer ?? ProviderMetadata[provider]?.baseUrl ?? '';

export const isProviderSource = (source?: Source): source is ProviderType =>
  Boolean(source) && source !== 'AniList' && source !== 'AllProviders';

export type { ProviderType };
export { Providers };

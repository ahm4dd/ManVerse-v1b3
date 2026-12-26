import type { ProviderType } from '@manverse/core';

export interface PageRequest {
  url: string;
  method?: 'GET' | 'POST';
  /** `application/x-www-form-urlencoded` body for POST. */
  body?: string;
  headers?: Record<string, string>;
  /** Cookies the site needs before the page is loaded, such as a content preference. */
  cookies?: SiteCookie[];
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SiteCookie {
  name: string;
  value: string;
}

export interface SolvedPage {
  /** Final URL after redirects, so callers can check it is still on an allowed host. */
  url: string;
  /** HTTP status the browser received. */
  status: number;
  /** Empty when the server sent an error with no body. */
  html: string;
}

export interface ResourceRequest {
  url: string;
  /** Page the resource belongs to, sent as its referrer. */
  pageUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SolvedResource {
  url: string;
  status: number;
  contentType: string;
  /** Empty when the status is not 2xx. */
  body: Uint8Array<ArrayBuffer>;
}

/**
 * Optional plug-in that loads pages and images in a real browser when the HTTP
 * client is challenged. Challenge cookies do not carry over to Node, so the
 * content itself comes back from the solver.
 */
export interface PageSolver {
  readonly id: string;
  fetchPage(provider: ProviderType, request: PageRequest): Promise<SolvedPage>;
  fetchResource(provider: ProviderType, request: ResourceRequest): Promise<SolvedResource>;
  close(): Promise<void>;
}

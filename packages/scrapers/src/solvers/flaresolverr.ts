import type { ProviderType } from '@manverse/core';
import { ScraperError } from '../types.ts';
import { createQueue } from './queue.ts';
import type {
  PageRequest,
  PageSolver,
  ResourceRequest,
  SolvedPage,
  SolvedResource,
} from './types.ts';

export const DEFAULT_FLARESOLVERR_URL = 'http://127.0.0.1:8191';
const DEFAULT_SOLVE_TIMEOUT_MS = 60_000;
const SESSION_TTL_MINUTES = 15;

interface FlareSolverrReply {
  status?: string;
  message?: string;
  solution?: {
    url?: string;
    status?: number;
    response?: string;
    headers?: Record<string, string>;
  };
}

/**
 * Client for the FlareSolverr `/v1` API. Any server that speaks the same API,
 * such as a future rewrite, can be used by pointing `FLARESOLVERR_URL` at it.
 */
export class FlareSolverrPageSolver implements PageSolver {
  readonly id = 'flaresolverr';
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly queues = new Map<ProviderType, ReturnType<typeof createQueue>>();
  private readonly sessions = new Set<string>();

  constructor(baseUrl = DEFAULT_FLARESOLVERR_URL, fetchImpl: typeof fetch = fetch) {
    this.endpoint = new URL('/v1', baseUrl).toString();
    this.fetchImpl = fetchImpl;
  }

  fetchPage(provider: ProviderType, request: PageRequest): Promise<SolvedPage> {
    const { url, method = 'GET', body = '', cookies } = request;
    const command =
      method === 'POST'
        ? { cmd: 'request.post', url, postData: body, cookies }
        : { cmd: 'request.get', url, cookies };
    return this.run(provider, request, command, (solution) => {
      const status = solution.status ?? 200;
      const html = solution.response ?? '';
      if (!html && status < 400) {
        throw new ScraperError('UPSTREAM_ERROR', 'FlareSolverr returned an empty page', { provider, url });
      }
      return { url: solution.url ?? url, status, html };
    });
  }

  fetchResource(provider: ProviderType, request: ResourceRequest): Promise<SolvedResource> {
    const { url, pageUrl } = request;
    return this.run(provider, request, { cmd: 'request.resource', url, pageUrl }, (solution) => {
      if (solution.status === undefined) {
        throw new ScraperError('UPSTREAM_ERROR', 'FlareSolverr reported no status for the resource', {
          provider,
          url,
        });
      }
      return {
        url: solution.url ?? url,
        status: solution.status,
        contentType: solution.headers?.['content-type'] ?? '',
        body: new Uint8Array(Buffer.from(solution.response ?? '', 'base64')),
      };
    });
  }

  /** Requests for one provider share a browser session, so they take turns. */
  private run<T>(
    provider: ProviderType,
    request: { url: string; signal?: AbortSignal; timeoutMs?: number },
    command: object,
    read: (solution: NonNullable<FlareSolverrReply['solution']>) => T,
  ): Promise<T> {
    let queue = this.queues.get(provider);
    if (!queue) {
      queue = createQueue();
      this.queues.set(provider, queue);
    }
    return queue(async () => {
      const { url } = request;
      const maxTimeout = request.timeoutMs ?? DEFAULT_SOLVE_TIMEOUT_MS;
      const session = `manverse-${provider.toLowerCase()}`;
      this.sessions.add(session);
      // Not the caller's signal: FlareSolverr keeps working after a disconnect.
      const reply = await this.call(
        { ...command, session, session_ttl_minutes: SESSION_TTL_MINUTES, maxTimeout },
        AbortSignal.timeout(maxTimeout + 10_000),
        { provider, url },
      );
      if (reply.status !== 'ok' || !reply.solution) {
        throw new ScraperError(
          'UPSTREAM_ERROR',
          `FlareSolverr could not load ${url}: ${reply.message ?? 'empty response'}`,
          { provider, url },
        );
      }
      return read(reply.solution);
    }, request.signal);
  }

  private async call(
    payload: object,
    signal: AbortSignal,
    context: { provider?: ProviderType; url?: string } = {},
  ): Promise<FlareSolverrReply> {
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal,
      });
      // Errors come back as HTTP 500 with a JSON body, so parse either way.
      return (await response.json()) as FlareSolverrReply;
    } catch (error) {
      if (signal.aborted) {
        throw new ScraperError('UPSTREAM_TIMEOUT', 'FlareSolverr did not answer in time', {
          ...context,
          cause: error,
        });
      }
      throw new ScraperError('BROWSER_UNAVAILABLE', `FlareSolverr is not reachable at ${this.endpoint}`, {
        ...context,
        cause: error,
      });
    }
  }

  async close(): Promise<void> {
    const sessions = [...this.sessions];
    this.sessions.clear();
    await Promise.all(
      sessions.map((session) =>
        this.call({ cmd: 'sessions.destroy', session }, AbortSignal.timeout(5_000)).catch(() => {
          // Best effort: FlareSolverr also expires idle sessions itself.
        }),
      ),
    );
  }
}

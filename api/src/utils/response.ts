import { randomUUID } from 'node:crypto';
import type { Context, TypedResponse } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { JSONParsed } from 'hono/utils/types';
import type { ApiErrorResponse, ApiSuccess } from '../../../shared/types.ts';
import type { HonoEnv } from '../types/api.ts';

type JsonRespond<T, S extends ContentfulStatusCode> = Response &
  TypedResponse<JSONParsed<T>, S, 'json'>;

function ensureRequestId(c: Context<HonoEnv>): string {
  let requestId = c.get('requestId');
  if (!requestId) {
    requestId = randomUUID();
    c.set('requestId', requestId);
  }

  return requestId;
}

export function jsonSuccess<T>(c: Context<HonoEnv>, data: T): JsonRespond<ApiSuccess<T>, 200>;
export function jsonSuccess<T, S extends ContentfulStatusCode>(
  c: Context<HonoEnv>,
  data: T,
  status: S,
): JsonRespond<ApiSuccess<T>, S>;
export function jsonSuccess<T, S extends ContentfulStatusCode = 200>(
  c: Context<HonoEnv>,
  data: T,
  status?: S,
): JsonRespond<ApiSuccess<T>, S> {
  const payload: ApiSuccess<T> = {
    success: true,
    data,
    meta: {
      timestamp: Date.now(),
      requestId: ensureRequestId(c),
    },
  };

  return c.json(payload, (status ?? 200) as S) as JsonRespond<ApiSuccess<T>, S>;
}

export function jsonError(
  c: Context<HonoEnv>,
  error: ApiErrorResponse['error'],
): JsonRespond<ApiErrorResponse, 500>;
export function jsonError<S extends ContentfulStatusCode>(
  c: Context<HonoEnv>,
  error: ApiErrorResponse['error'],
  status: S,
): JsonRespond<ApiErrorResponse, S>;
export function jsonError<S extends ContentfulStatusCode = 500>(
  c: Context<HonoEnv>,
  error: ApiErrorResponse['error'],
  status?: S,
): JsonRespond<ApiErrorResponse, S> {
  const payload: ApiErrorResponse = {
    success: false,
    error,
    meta: {
      timestamp: Date.now(),
      requestId: ensureRequestId(c),
    },
  };

  return c.json(payload, (status ?? 500) as S) as JsonRespond<ApiErrorResponse, S>;
}

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { requireAdminOrInternalToken } from '../middleware/auth.ts';
import { openApiHook } from '../openapi/hook.ts';
import { createApiSuccessSchema } from '../openapi/schemas.ts';
import {
  scraperLogger,
  type ScraperLogBundle,
  type ScraperLogEvent,
  type ScraperLogHealth,
  type ScraperLoggingStatus,
  type ScraperOperation,
} from '../services/scraper-logger.ts';
import {
  scraperQueue,
  type ScraperQueueLimits,
  type ScraperQueueSnapshot,
  type ScraperQueueStatus,
} from '../services/scraper-queue.ts';
import { ScraperService } from '../services/scraper-service.ts';
import type { HonoEnv } from '../types/api.ts';
import { jsonSuccess } from '../utils/response.ts';
import { providerEnumSchema } from '../utils/validation.ts';

const scraper = new OpenAPIHono<HonoEnv>({ defaultHook: openApiHook });

const operationSchema = z.enum(
  ['search', 'details', 'chapters', 'chapter', 'image'] as [ScraperOperation, ...ScraperOperation[]],
);

const eventSchema: z.ZodType<ScraperLogEvent> = z.object({
  id: z.string(),
  timestamp: z.number(),
  requestId: z.string().optional(),
  provider: providerEnumSchema,
  operation: operationSchema,
  ok: z.boolean(),
  durationMs: z.number(),
  errorCode: z.string().optional(),
  message: z.string().optional(),
});

const healthSchema: z.ZodType<ScraperLogHealth> = z.object({
  updatedAt: z.string(),
  total: z.number(),
  success: z.number(),
  failed: z.number(),
  avgDurationMs: z.number(),
  providers: z.array(
    z.object({
      provider: providerEnumSchema,
      total: z.number(),
      success: z.number(),
      failed: z.number(),
      avgDurationMs: z.number(),
      lastError: z
        .object({
          message: z.string().optional(),
          code: z.string().optional(),
          at: z.string().optional(),
          operation: operationSchema.optional(),
        })
        .optional(),
      actions: z.array(
        z.object({
          operation: operationSchema,
          total: z.number(),
          success: z.number(),
          failed: z.number(),
          avgDurationMs: z.number(),
          lastError: z
            .object({
              message: z.string().optional(),
              code: z.string().optional(),
              at: z.string().optional(),
            })
            .optional(),
        }),
      ),
    }),
  ),
  recentErrors: z.array(eventSchema),
  capabilities: z
    .object({
      browserAvailable: z.boolean(),
      browserName: z.string().nullable(),
      solverMode: z.enum(['flaresolverr', 'ezsolver', 'auto', 'none']),
      flareSolverrReachable: z.boolean(),
      checkedAt: z.string(),
      providers: z.array(
        z.object({
          provider: providerEnumSchema,
          mode: z.enum(['http', 'browser', 'challenge']),
          requiresBrowser: z.boolean(),
          available: z.boolean(),
          reason: z.string().optional(),
        }),
      ),
    })
    .optional(),
});

const statusSchema: z.ZodType<ScraperLoggingStatus> = z.object({
  enabled: z.boolean(),
  logFile: z.string().nullable(),
  sizeBytes: z.number(),
  maxBytes: z.number(),
  maxFiles: z.number(),
});

const bundleSchema: z.ZodType<ScraperLogBundle> = z.object({
  generatedAt: z.string(),
  status: statusSchema,
  health: healthSchema,
  recentEvents: z.array(eventSchema),
  fileTail: z.array(z.string()),
});

const laneStatusSchema = z.object({
  limit: z.number(),
  active: z.number(),
  queued: z.number(),
});

const queueStatusSchema: z.ZodType<ScraperQueueStatus> = z.object({
  updatedAt: z.string(),
  global: laneStatusSchema,
  providers: z.array(
    z.object({
      provider: providerEnumSchema,
      limit: z.number(),
      active: z.number(),
      queued: z.number(),
    }),
  ),
  lanes: z
    .object({
      http: laneStatusSchema,
      browser: laneStatusSchema,
    })
    .optional(),
});

const queueLimitsSchema: z.ZodType<ScraperQueueLimits> = z.object({
  enabled: z.boolean(),
  globalLimit: z.number(),
  providerLimits: z.record(providerEnumSchema, z.number()),
});

const queueSnapshotSchema: z.ZodType<ScraperQueueSnapshot> = z.object({
  limits: queueLimitsSchema,
  defaults: queueLimitsSchema,
  status: queueStatusSchema,
});

const cacheClearOperationSchema = z.enum(['search', 'details', 'chapter']);
const cacheClearResponseSchema = z.object({
  cleared: z.boolean(),
  memory: z.number(),
  disk: z.number(),
});

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['scraper'],
  responses: {
    200: {
      description: 'Scraper health summary',
      content: { 'application/json': { schema: createApiSuccessSchema(healthSchema) } },
    },
  },
});

scraper.openapi(healthRoute, async (c) =>
  jsonSuccess(c, {
    ...scraperLogger.health(),
    capabilities: await ScraperService.getRuntimeCapabilities(),
  }),
);

const eventsRoute = createRoute({
  method: 'get',
  path: '/events',
  tags: ['scraper'],
  middleware: [requireAdminOrInternalToken],
  request: {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
    }),
  },
  responses: {
    200: {
      description: 'Recent scraper log events',
      content: { 'application/json': { schema: createApiSuccessSchema(z.array(eventSchema)) } },
    },
  },
});

scraper.openapi(eventsRoute, (c) => {
  const { limit } = c.req.valid('query');
  return jsonSuccess(c, scraperLogger.list(limit ?? 50));
});

const loggingStatusRoute = createRoute({
  method: 'get',
  path: '/logging/status',
  tags: ['scraper'],
  middleware: [requireAdminOrInternalToken],
  responses: {
    200: {
      description: 'Scraper logging status',
      content: { 'application/json': { schema: createApiSuccessSchema(statusSchema) } },
    },
  },
});

scraper.openapi(loggingStatusRoute, (c) => jsonSuccess(c, scraperLogger.status()));

const loggingToggleRoute = createRoute({
  method: 'post',
  path: '/logging',
  tags: ['scraper'],
  middleware: [requireAdminOrInternalToken],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({ enabled: z.boolean() }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated scraper logging status',
      content: { 'application/json': { schema: createApiSuccessSchema(statusSchema) } },
    },
  },
});

scraper.openapi(loggingToggleRoute, (c) => {
  const { enabled } = c.req.valid('json');
  return jsonSuccess(c, scraperLogger.setLoggingEnabled(enabled));
});

const loggingClearRoute = createRoute({
  method: 'post',
  path: '/logging/clear',
  tags: ['scraper'],
  middleware: [requireAdminOrInternalToken],
  responses: {
    200: {
      description: 'Scraper logging buffer cleared',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(z.object({ cleared: z.boolean() })),
        },
      },
    },
  },
});

scraper.openapi(loggingClearRoute, (c) => {
  scraperLogger.clearBuffer();
  return jsonSuccess(c, { cleared: true });
});

const loggingExportRoute = createRoute({
  method: 'get',
  path: '/logging/export',
  tags: ['scraper'],
  middleware: [requireAdminOrInternalToken],
  responses: {
    200: {
      description: 'Scraper log export bundle',
      content: { 'application/json': { schema: createApiSuccessSchema(bundleSchema) } },
    },
  },
});

scraper.openapi(loggingExportRoute, async (c) =>
  jsonSuccess(c, await scraperLogger.bundleAsync()),
);

const queueStatusRoute = createRoute({
  method: 'get',
  path: '/limits',
  tags: ['scraper'],
  responses: {
    200: {
      description: 'Scraper queue limits and status',
      content: { 'application/json': { schema: createApiSuccessSchema(queueSnapshotSchema) } },
    },
  },
});

scraper.openapi(queueStatusRoute, (c) => jsonSuccess(c, scraperQueue.snapshot()));

const queueUpdateRoute = createRoute({
  method: 'post',
  path: '/limits',
  tags: ['scraper'],
  middleware: [requireAdminOrInternalToken],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            enabled: z.boolean().optional(),
            globalLimit: z.number().int().min(1).max(20).optional(),
            providerLimits: z
              .partialRecord(providerEnumSchema, z.number().int().min(1).max(20))
              .optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated scraper queue limits',
      content: { 'application/json': { schema: createApiSuccessSchema(queueSnapshotSchema) } },
    },
  },
});

scraper.openapi(queueUpdateRoute, (c) => {
  const payload = c.req.valid('json');
  scraperQueue.updateLimits(payload);
  return jsonSuccess(c, scraperQueue.snapshot());
});

const cacheClearRoute = createRoute({
  method: 'post',
  path: '/cache/clear',
  tags: ['scraper'],
  middleware: [requireAdminOrInternalToken],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            provider: providerEnumSchema.optional(),
            operation: cacheClearOperationSchema.optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Scraper cache cleared',
      content: {
        'application/json': { schema: createApiSuccessSchema(cacheClearResponseSchema) },
      },
    },
  },
});

scraper.openapi(cacheClearRoute, (c) => {
  const payload = c.req.valid('json');
  const result = ScraperService.clearCache(payload);
  return jsonSuccess(c, { cleared: true, ...result });
});

export default scraper;

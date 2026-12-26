import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { requireAdminOrInternalToken } from '../middleware/auth.ts';
import { openApiHook } from '../openapi/hook.ts';
import { createApiSuccessSchema } from '../openapi/schemas.ts';
import { NotifierService } from '../services/notifier-service.ts';
import type { HonoEnv } from '../types/api.ts';
import { jsonSuccess } from '../utils/response.ts';

const notifications = new OpenAPIHono<HonoEnv>({ defaultHook: openApiHook });
const notifier = new NotifierService();

const chapterUpdateSchema = z.object({
  anilistId: z.number(),
  provider: z.string(),
  providerId: z.string(),
  providerMangaId: z.number(),
  seriesTitle: z.string().nullable().optional(),
  chapterNumber: z.string(),
  chapterTitle: z.string().nullable().optional(),
  releaseDate: z.string().nullable().optional(),
});

const checkRoute = createRoute({
  method: 'get',
  path: '/chapters',
  tags: ['notifications'],
  middleware: [requireAdminOrInternalToken],
  responses: {
    200: {
      description: 'Latest chapter updates for reading entries',
      content: {
        'application/json': {
          schema: createApiSuccessSchema(z.array(chapterUpdateSchema)),
        },
      },
    },
  },
});

notifications.openapi(checkRoute, async (c) => {
  // Not tied to the request: what a check finds is recorded, so it must run to the end.
  const updates = await notifier.checkReadingUpdates('CURRENT');
  return jsonSuccess(c, updates);
});

export default notifications;

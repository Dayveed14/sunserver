import { z } from 'zod';

const id = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
// GET /api/notifications?after=12&before=0&limit=20&unread=1
export const listQuerySchema = z.object({
  after: id.default(0),
  before: id.default(0),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  unread: z.enum(['0', '1']).default('0'),
});

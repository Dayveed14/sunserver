import { HttpError, asyncHandler } from '../lib/httpError.js';
import { notificationsService as svc } from '../services/index.js';
import { numId } from '../utils/params.js';
import { listQuerySchema } from '../validators/notifications.schemas.js';

// The signed-in person's own alerts. Every call is scoped to req.user.id, whatever the URL says.
export const list = asyncHandler(async (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', 'Please check the request.');
  res.json(await svc.list(req.user.id, parsed.data));
});
export const markRead = asyncHandler(async (req, res) => res.json(await svc.markRead(req.user.id, numId(req.params.id))));
export const markAllRead = asyncHandler(async (req, res) => res.json(await svc.markAllRead(req.user.id)));

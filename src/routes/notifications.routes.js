import { Router } from 'express';
import * as c from '../controllers/notifications.controller.js';
import { authenticate } from '../middleware/auth.js';
import { notificationsLimiter } from '../middleware/rateLimits.js';

// Mounted at /api/notifications: any signed-in account type may read its own alerts.
const router = Router();
router.use(authenticate, notificationsLimiter);

router.get('/', c.list);
router.post('/read-all', c.markAllRead);
router.post('/:id/read', c.markRead);

export default router;

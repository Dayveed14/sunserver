import { Router } from 'express';
import * as c from '../controllers/leases.controller.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { checkoutLimiter, deviceLimiter, orderActionLimiter, payVerifyLimiter } from '../middleware/rateLimits.js';
import { validate } from '../middleware/validate.js';
import { verifySchema } from '../validators/orders.schemas.js';

// Mounted at /api/leases (customers), /api/vendor/lease-plans (vendors) and /api/admin/lease-plans (admins).
export const customerRouter = Router();
customerRouter.use(authenticate, requireRole('individual', 'business'));
customerRouter.get('/', c.mine);
customerRouter.post('/verify', payVerifyLimiter, validate(verifySchema), c.verify);
customerRouter.post('/mock-pay', payVerifyLimiter, validate(verifySchema), c.mockPay);
customerRouter.get('/:ref', orderActionLimiter, c.one);
customerRouter.post('/:ref/installments/:installmentId/pay', checkoutLimiter, c.payNow);

export const vendorRouter = Router();
vendorRouter.use(authenticate, requireRole('vendor'));
vendorRouter.get('/', c.vendorList);

export const adminRouter = Router();
adminRouter.use(authenticate, requireRole('admin'));
adminRouter.get('/', c.adminList);
adminRouter.post('/:ref/restore-power', c.adminRestorePower);
adminRouter.post('/:ref/deposit-refunded', c.adminDepositRefunded);
adminRouter.post('/:ref/recovery-action', c.adminRecoveryAction);

// Mounted at /api/device. No account: the plan's secret key (header X-Device-Key) is the credential.
export const deviceRouter = Router();
deviceRouter.get('/power/:ref', deviceLimiter, c.devicePower);

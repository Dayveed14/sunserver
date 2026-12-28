import express, { Router } from 'express';
import { env } from '../config/env.js';
import { createWebhookHandler } from '../controllers/webhook.controller.js';
import { webhookLimiter } from '../middleware/rateLimits.js';
import { installationsService, ordersService, registrationFeeService, repairsService, subscriptionService } from '../services/index.js';
import { INSTALL_REF_PREFIX } from '../services/installations.service.js';
import { REPAIR_REF_PREFIX } from '../services/repairs.service.js';
import { SUB_REF_PREFIX } from '../services/subscription.service.js';
import { FEE_REF_PREFIX } from '../services/registrationFee.service.js';

// POST /api/webhooks/paystack. Mounted BEFORE express.json() in app.js: the signature is a hash of the raw bytes.
// One Paystack webhook serves both kinds of payment: vendor registration fees (VF-...) and orders.
const router = Router();
router.post('/paystack', webhookLimiter, express.raw({ type: '*/*', limit: '200kb' }),
  createWebhookHandler({
    secretKey: env.paystack.secretKey,
    service: {
      handleWebhook: (event) => {
        // A payment reference is always text. Anything else (a number, an object) is not ours: acknowledge and ignore it, so it can
        // never be matched against a payment.
        if (event?.data?.reference !== undefined && typeof event.data.reference !== 'string') return { ignored: 'bad_reference' };
        const ref = String(event?.data?.reference ?? '');
        if (ref.startsWith(FEE_REF_PREFIX)) return registrationFeeService.handleWebhook(event);
        if (ref.startsWith(SUB_REF_PREFIX)) return subscriptionService.handleWebhook(event);
        if (ref.startsWith(INSTALL_REF_PREFIX)) return installationsService.handleWebhook(event);
        if (ref.startsWith(REPAIR_REF_PREFIX)) return repairsService.handleWebhook(event);
        return ordersService.handleWebhook(event);
      },
    },
  }));

export default router;

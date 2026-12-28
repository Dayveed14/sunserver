import { asyncHandler } from '../lib/httpError.js';
import { destinationOf } from '../utils/destination.js';
import { ordersService as svc } from '../services/index.js';
import { numId, orderRef } from '../utils/params.js';


// ---------- customer: quote, pay, track ----------
export const quote = asyncHandler(async (req, res) => {
  const q = await svc.quote(req.user, { items: req.valid.items, destination: destinationOf(req.user, req.valid.destination) });
  res.json({ quote: svc.publicQuote(q) });
});

export const checkout = asyncHandler(async (req, res) => {
  const out = await svc.checkout(req.user, {
    items: req.valid.items,
    destination: destinationOf(req.user, req.valid.destination, { forPayment: true }),
    idempotencyKey: req.get('idempotency-key'),
    termsVersion: req.valid.termsVersion,
  });
  res.status(out.alreadyPaid ? 200 : 201).json(out);
});

export const retryPayment = asyncHandler(async (req, res) => res.json(await svc.retryPayment(req.user, orderRef(req.params.ref))));

// The browser returns from Paystack. We ask Paystack, not the browser, whether it was paid.
export const verifyPayment = asyncHandler(async (req, res) => res.json(await svc.verifyAndSettle(req.user, req.valid.reference)));
export const mockPay = asyncHandler(async (req, res) => res.json(await svc.mockPay(req.user, req.valid.reference)));

export const myOrders = asyncHandler(async (req, res) => res.json(await svc.myOrders(req.user)));
export const myOrder = asyncHandler(async (req, res) => res.json(await svc.myOrder(req.user, orderRef(req.params.ref))));
export const confirmReceived = asyncHandler(async (req, res) => {
  res.json(await svc.confirmReceived(req.user, orderRef(req.params.ref), numId(req.params.voId)));
});

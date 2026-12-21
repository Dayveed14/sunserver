import { HttpError, asyncHandler } from '../lib/httpError.js';
import { leaseService as svc } from '../services/index.js';
import { numId } from '../utils/params.js';

// ---------- customer: their own plans, pay an instalment by link, confirm a payment ----------
export const mine = asyncHandler(async (req, res) => res.json(await svc.myPlans(req.user)));
export const one = asyncHandler(async (req, res) => res.json(await svc.myPlan(req.user, String(req.params.ref))));
export const payNow = asyncHandler(async (req, res) => res.status(201).json(await svc.payNow(req.user, String(req.params.ref), numId(req.params.installmentId))));
export const verify = asyncHandler(async (req, res) => res.json(await svc.verifyAndSettle(req.user, req.valid.reference)));
export const mockPay = asyncHandler(async (req, res) => res.json(await svc.mockPay(req.user, req.valid.reference)));

// ---------- vendor and admin: read-only lists ----------
export const vendorList = asyncHandler(async (req, res) => res.json(await svc.vendorPlans(req.user.id)));
export const adminList = asyncHandler(async (req, res) => res.json(await svc.adminPlans(req.query.status ? String(req.query.status) : null)));

// ---------- admin: hands-on actions ----------
export const adminRestorePower = asyncHandler(async (req, res) => res.json(await svc.adminRestorePower(String(req.params.ref))));
export const adminDepositRefunded = asyncHandler(async (req, res) => res.json(await svc.adminDepositRefunded(String(req.params.ref))));
export const adminRecoveryAction = asyncHandler(async (req, res) => {
  const action = req.body?.action;
  if (!['collect', 'disconnect'].includes(action)) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose collect or disconnect.');
  res.json(await svc.adminSetRecoveryAction(String(req.params.ref), action));
});

// ---------- the supplier's meter or switch: should this customer have power right now? ----------
export const devicePower = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await svc.deviceStatus(String(req.params.ref), req.get('x-device-key')));
});

import { asyncHandler } from '../lib/httpError.js';
import { catalogService, leaseService, registrationFeeService, subscriptionService } from '../services/index.js';
import { installersModel } from '../models/installers.js';
import { numId } from '../utils/params.js';

// The summary stays open to unpaid vendors: it tells the dashboard whether to show the "pay to start" screen.
export const summary = asyncHandler(async (req, res) => {
  const base = { ...(await catalogService.summary(req.user.id)), registrationFee: await registrationFeeService.status(req.user.id), subscription: await subscriptionService.status(req.user.id) };
  if (req.user.role !== 'solar_company') return res.json(base);
  // A solar company also installs and runs monthly plans: show both on its one dashboard.
  const [jobs, { plans }] = await Promise.all([installersModel.jobCounts(req.user.id), leaseService.vendorPlans(req.user.id)]);
  const live = plans.filter((p) => ['active', 'defaulted'].includes(p.status));
  res.json({
    ...base,
    solarCompany: true,
    installs: jobs,
    plans: { live: live.length, awaitingDelivery: plans.filter((p) => p.status === 'awaiting_delivery').length, overdue: live.filter((p) => p.overdueCount > 0).length, powerOff: live.filter((p) => p.power?.status === 'off').length, recoveryDue: plans.filter((p) => p.status === 'defaulted').length },
  });
});

// ---- Products ----
export const listProducts = asyncHandler(async (req, res) => res.json({ products: await catalogService.listProducts(req.user.id) }));
export const createProduct = asyncHandler(async (req, res) => res.status(201).json({ product: await catalogService.createProduct(req.user.id, req.valid) }));
export const updateProduct = asyncHandler(async (req, res) => res.json({ product: await catalogService.updateProduct(req.user.id, numId(req.params.id), req.valid) }));
export const archiveProduct = asyncHandler(async (req, res) => {
  await catalogService.archiveProduct(req.user.id, numId(req.params.id));
  res.status(204).end();
});

// ---- Deals (combos) ----
export const listDeals = asyncHandler(async (req, res) => res.json({ deals: await catalogService.listDeals(req.user.id) }));
export const createDeal = asyncHandler(async (req, res) => res.status(201).json({ deal: await catalogService.createDeal(req.user.id, req.valid) }));
export const updateDeal = asyncHandler(async (req, res) => res.json({ deal: await catalogService.updateDeal(req.user.id, numId(req.params.id), req.valid) }));
export const setDealStatus = asyncHandler(async (req, res) => {
  res.json({ deal: await catalogService.setDealStatus(req.user.id, numId(req.params.id), req.valid.status) });
});
export const archiveDeal = asyncHandler(async (req, res) => {
  await catalogService.archiveDeal(req.user.id, numId(req.params.id));
  res.status(204).end();
});

// ---- Lease and energy-as-a-service pricing ----
export const leasePreview = (req, res) => res.json(catalogService.leasePreview(req.valid));
export const eaasRules = asyncHandler(async (req, res) => res.json(await catalogService.eaasRules(req.user.id)));
export const eaasPreview = asyncHandler(async (req, res) => res.json(await catalogService.previewEaas(req.user.id, req.valid)));

// ---- Requests from customers ----
export const listRequests = asyncHandler(async (req, res) => res.json({ requests: await catalogService.listRequests(req.user.id) }));
export const acceptRequest = asyncHandler(async (req, res) => {
  await catalogService.acceptRequest(req.user.id, numId(req.params.id));
  res.status(204).end();
});
export const declineRequest = asyncHandler(async (req, res) => {
  await catalogService.declineRequest(req.user.id, numId(req.params.id));
  res.status(204).end();
});
export const setRequestStatus = asyncHandler(async (req, res) => {
  await catalogService.setRequestStatus(req.user.id, numId(req.params.id), req.valid.status);
  res.status(204).end();
});

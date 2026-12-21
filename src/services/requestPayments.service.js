import { HttpError } from '../lib/httpError.js';

const gone = (code, message, status = 409) => new HttpError(status, code, message);

// Turns a vendor-accepted request into a normal order the customer pays for, exactly like the shop checkout:
// the items are priced again from the database, the delivery fee for the customer's address is added, the Terms
// must be accepted, and the same order flow (accept, pickup, delivery, receipt, vendor payout, logistics) follows.
export function createRequestPaymentsService({ requestsModel, ordersService, ordersModel, leaseService = null, rules = null }) {
  // What this request puts in the cart. A deal is one package; a custom system is that vendor's own parts.
  const itemsOf = (request) => {
    if (request.kind === 'deal') return [{ kind: 'deal', id: request.dealId, qty: 1 }];
    return (request.summary?.lines ?? []).map((l) => ({ kind: 'product', id: l.productId, qty: l.qty }));
  };

  async function payable(user, id) {
    const request = await requestsModel.getForCustomer(id, user.id);
    if (!request) throw new HttpError(404, 'NOT_FOUND', 'Request not found.');
    if (request.status === 'paid') throw gone('ALREADY_PAID', 'This request has already been paid for.');
    if (request.status === 'expired') throw gone('LINK_EXPIRED', 'This payment link has expired. Ask the vendor to accept your request again, or send a new request.', 410);
    if (request.status === 'new' || request.status === 'contacted') throw gone('NOT_ACCEPTED', 'The vendor has not accepted this request yet. We will tell you as soon as they do.');
    if (request.status !== 'accepted') throw gone('NOT_PAYABLE', 'This request is no longer open.');
    const items = itemsOf(request);
    if (items.length === 0) throw gone('NOT_PAYABLE', 'This request has nothing to buy.');
    return { request, items };
  }

  // A lease request is priced again from the deal: the deposit, the monthly payment and the number of months.
  // The same goes for energy as a service and rent: monthly contracts collected by the platform.
  const CONTRACTS = ['lease', 'eaas', 'rent'];
  const NAMES = { lease: 'Lease plans', eaas: 'Energy as a service', rent: 'Rent plans' };
  async function leaseOf(request) {
    if (!leaseService) throw gone('NOT_PAYABLE', `${NAMES[request.plan]} are not available.`);
    if (!leaseService.enabled(request.plan)) throw gone('LEASE_OFF', `${NAMES[request.plan]} are switched off right now.`);
    const months = request.summary?.offer?.termMonths;
    if (request.kind !== 'deal' || !request.dealId || (request.plan === 'lease' && !months)) throw gone('NOT_PAYABLE', 'This request is incomplete. Please send a new one.');
    const needs = request.summary?.needs ?? {};
    const { deal, plan } = await leaseService.termsFor(request.dealId, months, request.plan, { segment: needs.segment, kwhPerMonth: needs.kwhPerDay ? needs.kwhPerDay * 30 : null });
    return { deal, plan, request };
  }
  const contractRules = (kind) => (kind === 'lease'
    ? { graceDays: rules?.leaseGraceDays ?? 7, defaultDays: rules?.leaseDefaultDays ?? 30 }
    : { graceDays: rules?.contractRecoveryDays ?? 7, defaultDays: rules?.contractRecoveryDays ?? 7, powerCutDays: rules?.contractPowerCutDays ?? 1 });
  const leaseView = (plan) => ({
    kind: plan.kind, deposit: plan.deposit, upfront: plan.deposit - (plan.heldDeposit ?? 0), heldDeposit: plan.heldDeposit ?? 0,
    monthly: plan.monthly, months: plan.months, totalContract: plan.totalContract, cashPrice: plan.cashPrice,
    firstDueDays: rules?.leaseFirstDueDays ?? 30, lateFeePct: rules?.leaseLateFeePct ?? 0.05, ...contractRules(plan.kind),
  });

  const brief = (r) => ({ id: r.id, vendorName: r.vendorName, kind: r.kind, expiresInMinutes: r.expiresInMinutes, title: r.summary?.deal?.title ?? 'Your custom system' });

  return {
    // The price the customer will actually pay: items at today's prices, plus the service charge and the delivery fee.
    async quote(user, id, destination) {
      const { request, items } = await payable(user, id);
      if (CONTRACTS.includes(request.plan)) {
        const lease = await leaseOf(request);
        return { request: brief(request), quote: await ordersService.leaseQuote(user, { items, destination, plan: lease.plan }), lease: leaseView(lease.plan) };
      }
      const q = await ordersService.quote(user, { items, destination });
      return { request: brief(request), quote: ordersService.publicQuote(q) };
    },

    async pay(user, id, { destination, termsVersion, autoChargeConsent = false }) {
      let { request, items } = await payable(user, id);
      if (CONTRACTS.includes(request.plan) && autoChargeConsent !== true) throw gone('CONSENT_REQUIRED', 'Please agree that your card will be saved and charged each month.', 400);

      // Already started? Carry on with that order rather than making a second one.
      if (request.orderId) {
        const existing = await ordersModel.getById(request.orderId);
        if (existing && existing.status === 'pending_payment') {
          return { order: { ref: existing.publicRef, status: existing.status, total: existing.total }, payment: (await ordersService.retryPayment(user, existing.publicRef)) };
        }
        if (existing && existing.status !== 'cancelled') throw gone('ALREADY_PAID', 'This request has already been paid for.');
        await requestsModel.releaseOrder(id, user.id, request.orderId); // the earlier attempt expired unpaid
        ({ request, items } = await payable(user, id));
      }

      // The key is fixed per request and attempt, so a double click or a retry always lands on the same order.
      const idempotencyKey = `request-${id}-attempt-${request.payAttempt}`;
      const lease = CONTRACTS.includes(request.plan) ? await leaseOf(request) : null;
      const out = await ordersService.checkout(user, { items, destination, idempotencyKey, termsVersion, lease });
      const order = await ordersModel.findByRef(out.order.ref);
      if (order) await requestsModel.attachOrder(id, user.id, order.id);
      return out;
    },
  };
}

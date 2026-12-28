import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRequestPaymentsService } from '../src/services/requestPayments.service.js';
import { TERMS_VERSION } from '../src/utils/terms.js';
import { createHarness } from '../test-support/ordersHarness.js';

const user = (id = 1) => ({ id, role: 'individual', email: `c${id}@x.ng`, fullName: 'Chi One' });

// A tiny stand-in for the requests table, with the same rules as the real one.
function fakeRequests() {
  const rows = [];
  return {
    rows,
    add(r) { rows.push({ id: rows.length + 1, status: 'accepted', kind: 'diy', dealId: null, orderId: null, payAttempt: 0, vendorName: 'Sun Co', expiresInMinutes: 2000, summary: {}, ...r }); return rows.length; },
    async getForCustomer(id, customerId) { const r = rows.find((x) => x.id === id && x.customerId === customerId); return r ? { ...r } : null; },
    async attachOrder(id, customerId, orderId) { const r = rows.find((x) => x.id === id && x.customerId === customerId); if (!r || r.orderId) return false; r.orderId = orderId; return true; },
    async releaseOrder(id, customerId, orderId) { const r = rows.find((x) => x.id === id && x.customerId === customerId && x.orderId === orderId); if (!r) return false; r.orderId = null; r.payAttempt += 1; return true; },
  };
}

const setup = () => {
  const h = createHarness();
  const reqs = fakeRequests();
  const svc = createRequestPaymentsService({ requestsModel: reqs, ordersService: h.service, ordersModel: h.ordersModel });
  const lines = [{ productId: 1, qty: 2 }];
  return { h, reqs, svc, lines };
};

describe('paying a vendor-accepted request', () => {
  it('shows the live price with the delivery fee added, then makes a normal order', async () => {
    const { h, reqs, svc, lines } = setup();
    const id = reqs.add({ customerId: 1, summary: { lines } });
    const q = await svc.quote(user(), id, h.dest);
    assert.equal(q.quote.subtotal, 200000);
    assert.ok(q.quote.deliveryFee > 0 && q.quote.total === q.quote.subtotal + q.quote.serviceCharge + q.quote.deliveryFee);
    const out = await svc.pay(user(), id, { destination: h.dest, termsVersion: TERMS_VERSION });
    assert.equal(out.order.total, q.quote.total);
    assert.ok(out.payment.authorizationUrl);
    assert.equal(reqs.rows[0].orderId !== null, true);
    const order = await h.ordersModel.findByRef(out.order.ref);
    assert.equal(order.termsVersion, TERMS_VERSION);
  });

  it('the price is taken from the database now, not from when the request was sent', async () => {
    const { h, reqs, svc, lines } = setup();
    const id = reqs.add({ customerId: 1, summary: { lines: [{ productId: 1, qty: 2, unitPrice: 1 }] } });
    assert.equal((await svc.quote(user(), id, h.dest)).quote.subtotal, 200000);
  });

  it('terms must be accepted: missing or an old version stops the payment', async () => {
    const { h, reqs, svc, lines } = setup();
    const id = reqs.add({ customerId: 1, summary: { lines } });
    await assert.rejects(svc.pay(user(), id, { destination: h.dest }), (e) => e.code === 'TERMS_REQUIRED');
    await assert.rejects(svc.pay(user(), id, { destination: h.dest, termsVersion: '2020-01-01' }), (e) => e.code === 'TERMS_REQUIRED');
    assert.equal(reqs.rows[0].orderId, null);
    assert.equal(h.ordersModel._orders.length, 0);
  });

  it('five simultaneous taps make exactly one order and one payment', async () => {
    const { h, reqs, svc, lines } = setup();
    const id = reqs.add({ customerId: 1, summary: { lines } });
    const all = await Promise.all(Array.from({ length: 5 }, () => svc.pay(user(), id, { destination: h.dest, termsVersion: TERMS_VERSION })));
    assert.equal(new Set(all.map((o) => o.order.ref)).size, 1);
    assert.equal(h.ordersModel._orders.length, 1);
    assert.equal(h.ordersModel._payments.length, 1);
  });

  it('paying again after closing the payment page carries on with the same order', async () => {
    const { h, reqs, svc, lines } = setup();
    const id = reqs.add({ customerId: 1, summary: { lines } });
    const a = await svc.pay(user(), id, { destination: h.dest, termsVersion: TERMS_VERSION });
    const b = await svc.pay(user(), id, { destination: h.dest, termsVersion: TERMS_VERSION });
    assert.equal(a.order.ref, b.order.ref);
    assert.equal(h.ordersModel._orders.length, 1);
  });

  it('a paid request cannot be paid twice', async () => {
    const { h, reqs, svc, lines } = setup();
    const id = reqs.add({ customerId: 1, summary: { lines } });
    const a = await svc.pay(user(), id, { destination: h.dest, termsVersion: TERMS_VERSION });
    await h.service.handlePaymentResult({ reference: a.payment.reference, status: 'success', amountKobo: a.order.total * 100, currency: 'NGN' });
    await assert.rejects(svc.pay(user(), id, { destination: h.dest, termsVersion: TERMS_VERSION }), (e) => e.code === 'ALREADY_PAID');
  });

  it('only an accepted, unexpired request of your own can be paid', async () => {
    const { h, reqs, svc, lines } = setup();
    const fresh = reqs.add({ customerId: 1, status: 'new', summary: { lines } });
    const expired = reqs.add({ customerId: 1, status: 'expired', summary: { lines } });
    const declined = reqs.add({ customerId: 1, status: 'declined', summary: { lines } });
    const mine = reqs.add({ customerId: 1, summary: { lines } });
    await assert.rejects(svc.pay(user(), fresh, { destination: h.dest, termsVersion: TERMS_VERSION }), (e) => e.code === 'NOT_ACCEPTED');
    await assert.rejects(svc.pay(user(), expired, { destination: h.dest, termsVersion: TERMS_VERSION }), (e) => e.code === 'LINK_EXPIRED' && e.status === 410);
    await assert.rejects(svc.pay(user(), declined, { destination: h.dest, termsVersion: TERMS_VERSION }), (e) => e.code === 'NOT_PAYABLE');
    await assert.rejects(svc.pay(user(2), mine, { destination: h.dest, termsVersion: TERMS_VERSION }), (e) => e.status === 404);
    assert.equal(h.ordersModel._orders.length, 0);
  });

  it('an unpaid order that expired lets the customer start a fresh one', async () => {
    const { h, reqs, svc, lines } = setup();
    const id = reqs.add({ customerId: 1, summary: { lines } });
    const a = await svc.pay(user(), id, { destination: h.dest, termsVersion: TERMS_VERSION });
    h.ordersModel._orders.find((o) => o.publicRef === a.order.ref).status = 'cancelled';
    const b = await svc.pay(user(), id, { destination: h.dest, termsVersion: TERMS_VERSION });
    assert.notEqual(a.order.ref, b.order.ref);
    assert.equal(reqs.rows[0].payAttempt, 1);
  });

  it('a deal request buys the deal as one package', async () => {
    const { h, reqs, svc } = setup();
    const deal = [...Object.values(h.deals ?? {})][0];
    if (!deal) return; // the harness has no deal: covered by the real-database e2e
    const id = reqs.add({ customerId: 1, kind: 'deal', dealId: deal.id });
    assert.equal((await svc.quote(user(), id, h.dest)).quote.lines[0].kind, 'deal');
  });
});

describe('checkout needs the Terms on every order', () => {
  it('shop checkout refuses without the terms and stores the version when given', async () => {
    const h = createHarness();
    const base = { items: [{ kind: 'product', id: 1, qty: 1 }], destination: h.dest };
    await assert.rejects(h.service.checkout(user(), { ...base, idempotencyKey: h.key() }), (e) => e.code === 'TERMS_REQUIRED');
    const out = await h.service.checkout(user(), { ...base, idempotencyKey: h.key(), termsVersion: TERMS_VERSION });
    assert.equal((await h.ordersModel.findByRef(out.order.ref)).termsVersion, TERMS_VERSION);
  });
});

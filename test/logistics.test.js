import { TERMS_VERSION } from '../src/utils/terms.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createHarness } from '../test-support/ordersHarness.js';

const cust = { id: 1, role: 'individual', email: 'c1@x.ng', fullName: 'Chi One' };
const admin = { id: 900, role: 'admin' };

async function orderAt(h, upTo) {
  const co = await h.service.checkout(cust, { items: [{ kind: 'product', id: 1, qty: 1 }], destination: h.dest, idempotencyKey: h.key(), termsVersion: TERMS_VERSION });
  await h.service.handlePaymentResult({ reference: co.payment.reference, status: 'success', amountKobo: co.order.total * 100, currency: 'NGN' });
  const stored = await h.ordersModel.findByRef(co.order.ref);
  const voId = stored.vendorOrders[0].id;
  const fee = stored.deliveryFee;
  const steps = ['accept', 'prepare', 'ready', 'pickup', 'deliver'];
  for (const s of steps.slice(0, steps.indexOf(upTo) + 1)) await h.service.adminAct(admin, voId, s);
  return { co, voId, fee };
}
const ledger = async (h, voId) => (await h.service.adminOrders({})).orders.find((o) => o.id === voId);

describe('what the logistics partner is owed (paid per order)', () => {
  it('nothing is owed until the order is delivered', async () => {
    const h = createHarness();
    const { voId } = await orderAt(h, 'pickup');
    assert.deepEqual((await ledger(h, voId)).logistics, { status: 'none', amount: 0, paidAt: null });
  });

  it('delivery makes exactly the delivery fee owed', async () => {
    const h = createHarness();
    const { fee, voId } = await orderAt(h, 'deliver');
    const l = (await ledger(h, voId)).logistics;
    assert.equal(l.status, 'owed');
    assert.equal(l.amount, fee);
    assert.ok(l.amount > 0);
  });

  it('marking paid works once, records who and when, and a second tap changes nothing', async () => {
    const h = createHarness();
    const { voId, co } = await orderAt(h, 'deliver');
    assert.deepEqual(await h.service.markLogisticsPaid(admin, voId, 'GTB ref 123'), { ok: true });
    const l = (await ledger(h, voId)).logistics;
    assert.equal(l.status, 'paid'); assert.ok(l.paidAt);
    await assert.rejects(h.service.markLogisticsPaid(admin, voId), (e) => e.status === 404);
    const paidEvents = (await h.ordersModel.events((await h.ordersModel.findByRef(co.order.ref)).id)).filter((e) => e.type === 'logistics_paid');
    assert.equal(paidEvents.length, 1);
    assert.equal(paidEvents[0].note, 'GTB ref 123');
    assert.equal(paidEvents[0].actorId, 900);
  });

  it('cannot mark paid before delivery, or twice at the same moment', async () => {
    const h = createHarness();
    const early = await orderAt(h, 'pickup');
    await assert.rejects(h.service.markLogisticsPaid(admin, early.voId), (e) => e.status === 404);
    const { voId } = await orderAt(h, 'deliver');
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => h.service.markLogisticsPaid(admin, voId)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  });

  it('pressing "deliver" twice does not owe the fee twice, and a declined order owes nothing', async () => {
    const h = createHarness();
    const { voId } = await orderAt(h, 'deliver');
    await h.service.adminAct(admin, voId, 'deliver');
    assert.equal((await ledger(h, voId)).logistics.status, 'owed');
    const co = await h.service.checkout(cust, { items: [{ kind: 'product', id: 1, qty: 1 }], destination: h.dest, idempotencyKey: h.key(), termsVersion: TERMS_VERSION });
    await h.service.handlePaymentResult({ reference: co.payment.reference, status: 'success', amountKobo: co.order.total * 100, currency: 'NGN' });
    const rejId = (await h.ordersModel.findByRef(co.order.ref)).vendorOrders[0].id;
    await h.service.adminAct(admin, rejId, 'reject');
    assert.equal((await ledger(h, rejId)).logistics.status, 'none');
  });

  it('the vendor and the customer never see the ledger, and the summary adds up', async () => {
    const h = createHarness();
    const a = await orderAt(h, 'deliver'); const b = await orderAt(h, 'deliver');
    await h.service.markLogisticsPaid(admin, a.voId);
    const stats = await h.service.adminStats();
    assert.equal(stats.logistics_owed, b.fee);
    assert.equal(stats.logistics_owed_orders, 1);
    assert.equal(stats.logistics_paid, a.fee);
    const mine = await h.service.myOrder(cust, b.co.order.ref);
    assert.ok(!JSON.stringify(mine).includes('logistics'));
  });
});

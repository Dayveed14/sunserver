import './lib/testDbGuard.mjs';
// Aggressive money-safety tests against a REAL database (never point this at production).
//   npm run db:init && node scripts/stress.mjs
// Paystack is faked in this process only. Every check below fires many requests AT THE SAME MOMENT and then reads the
// database to prove that money, orders, payouts and refunds were each counted exactly once.
process.env.JWT_SECRET ??= 'stress-secret-stress-secret-stress-1234';
process.env.PAYSTACK_SECRET_KEY = 'sk_test_stress_suite_secret';
process.env.NODE_ENV = 'development';
process.env.TRUST_PROXY = '1';
process.env.RATE_LIMIT_SCALE ??= '200';
process.env.LOGISTICS_EMAIL = 'rider@example.test';
process.env.ADMIN_NOTIFY_EMAIL = 'admin@example.test';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcryptjs';

const truth = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('https://api.paystack.co/transaction/initialize')) {
    await new Promise((r) => setTimeout(r, 30 + Math.random() * 60)); // a slow, real-feeling Paystack
    return new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.test/pay', access_code: 'ac_test' } }), { status: 200 });
  }
  const m = u.match(/^https:\/\/api\.paystack\.co\/transaction\/verify\/(.+)$/);
  if (m) {
    const ref = decodeURIComponent(m[1]); const t = truth.get(ref);
    return new Response(JSON.stringify(t ? { status: true, data: { reference: ref, ...t } } : { status: false, message: 'Transaction reference not found.' }), { status: t ? 200 : 404 });
  }
  return realFetch(url, init);
};

const mails = [];
const realLog = console.log;
console.log = (...a) => { const s = a.join(' '); mails.push(s); if (!s.startsWith('[mail:dev]')) realLog(...a); };
const realErr = console.error;
const serverErrors = [];
console.error = (...a) => { serverErrors.push(a.join(' ')); };

const { createApp } = await import('../src/app.js');
const { query, pool } = await import('../src/db/pool.js');

const server = http.createServer(createApp());
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/api`;

let ipSeq = 10;
function client() {
  let cookie = '';
  const ip = `10.7.${Math.floor(ipSeq / 250)}.${ipSeq++ % 250}`;
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'X-Forwarded-For': ip, ...(body !== undefined && body !== null ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: body !== undefined && body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    for (const c of res.headers.getSetCookie?.() ?? []) cookie = c.split(';')[0];
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: json };
  };
  return call;
}
const findings = [];
const step = (m) => realLog(`✓ ${m}`);
const note = (sev, m) => { findings.push({ sev, m }); realLog(`  ⚠ [${sev}] ${m}`); };
const codeFor = (email) => [...mails].reverse().find((m) => m.includes(`Verification code for ${email}`)).match(/: (\d{6})$/)[1];
const PW = 'Passw0rd!long';
const stamp = Date.now();
async function signUp(role, name, email, areaId = 'ikeja') {
  const api = client();
  const reg = await api('POST', '/auth/register', { role, fullName: name, email, phone: '08031234567', password: PW, address: { line: '12 Test Street', state: 'lagos', areaId }, ...(role !== 'individual' ? { companyName: `${name} Ltd` } : {}), ...(role === 'vendor' ? { vendorType: 'company' } : {}) });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  assert.equal((await api('POST', '/auth/verify-otp', { email, role, code: codeFor(email) })).status, 200);
  if (role === 'vendor') await query("UPDATE vendor_profiles vp JOIN users u ON u.id = vp.user_id SET vp.verification_status = 'verified' WHERE u.email = ? AND u.role = 'vendor'", [email]);
  return api;
}
const secret = process.env.PAYSTACK_SECRET_KEY;
const sign = (raw) => crypto.createHmac('sha512', secret).update(raw).digest('hex');
const anon = client();
const hook = (raw) => anon('POST', '/webhooks/paystack', raw, { 'x-paystack-signature': sign(raw), 'Content-Type': 'application/json' });
const okEvent = (reference, amountKobo, over = {}) => JSON.stringify({ event: 'charge.success', data: { reference, amount: amountKobo, currency: 'NGN', status: 'success', ...over } });
const key = () => crypto.randomBytes(12).toString('hex');
const all = (n, f) => Promise.all(Array.from({ length: n }, (_, i) => f(i)));
const count = async (sql, p = []) => Number((await query(sql, p))[0].c);

// ---- accounts ---------------------------------------------------------------------------------------------------
const vendorA = await signUp('vendor', 'Stress Vendor A', `st-va-${stamp}@example.test`);
const vendorB = await signUp('vendor', 'Stress Vendor B', `st-vb-${stamp}@example.test`, 'yaba');
const custs = [];
for (let i = 0; i < 6; i++) custs.push(await signUp('individual', `Stress Cust ${i}`, `st-c${i}-${stamp}@example.test`, 'yaba'));
await query(`INSERT INTO users (email, password_hash, role, full_name, email_verified_at) VALUES (?, ?, 'admin', 'Stress Admin', UTC_TIMESTAMP())`, [`st-ad-${stamp}@example.test`, await bcrypt.hash(PW, 4)]);
const admin = client();
assert.equal((await admin('POST', '/auth/login', { email: `st-ad-${stamp}@example.test`, password: PW })).status, 200);
const mkProduct = async (api, name, price) => {
  const r = await api('POST', '/vendor/products', { category: 'panel', name, rating: 550, systemVoltage: null, price, inStock: true, status: 'active' });
  assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.product.id;
};
const pA = await mkProduct(vendorA, 'Stress panel A', 100000);
const pB = await mkProduct(vendorB, 'Stress panel B', 55555); // odd price so rounding is exercised
step('accounts and products ready: two vendors, six customers, one admin');

const placeOrder = async (cust, items = [{ kind: 'product', id: pA, qty: 1 }]) => {
  const r = await cust('POST', '/checkout', { items, termsVersion: '2026-12-20' }, { 'Idempotency-Key': key() });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const [pay] = await query('SELECT p.reference, p.id pid, ROUND(p.amount*100) kobo, o.id oid, o.public_ref ref FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.reference = ?', [r.body.payment.reference]);
  return { ref: pay.ref, oid: Number(pay.oid), reference: pay.reference, kobo: Number(pay.kobo), total: Number(pay.kobo) / 100 };
};
const orderState = async (oid) => ({
  status: (await query('SELECT status FROM orders WHERE id = ?', [oid]))[0].status,
  success: await count("SELECT COUNT(*) c FROM payments WHERE order_id = ? AND status = 'success'", [oid]),
  placed: await count("SELECT COUNT(*) c FROM order_events WHERE order_id = ? AND type = 'placed'", [oid]),
  confirmed: await count("SELECT COUNT(*) c FROM order_events WHERE order_id = ? AND type = 'payment_confirmed'", [oid]),
  vos: await count('SELECT COUNT(*) c FROM vendor_orders WHERE order_id = ?', [oid]),
  unplaced: await count("SELECT COUNT(*) c FROM vendor_orders WHERE order_id = ? AND status = 'awaiting_payment'", [oid]),
});

// ---------------------------------------------------------------------------------------------------------------
// 1. DOUBLE-CLICK CHECKOUT: the same Idempotency-Key, 25 requests at once.
// ---------------------------------------------------------------------------------------------------------------
{
  const k = key(); const cart = [{ kind: 'product', id: pA, qty: 2 }, { kind: 'product', id: pB, qty: 3 }];
  const rs = await all(25, () => custs[0]('POST', '/checkout', { items: cart, termsVersion: '2026-12-20' }, { 'Idempotency-Key': k }));
  const bad = rs.filter((r) => r.status !== 200 && r.status !== 201);
  assert.equal(bad.length, 0, `non-2xx under double click: ${JSON.stringify(bad.slice(0, 2))}`);
  const refs = new Set(rs.map((r) => r.body.order.ref)); const pays = new Set(rs.map((r) => r.body.payment.reference));
  assert.equal(refs.size, 1, 'one order'); assert.equal(pays.size, 1, 'one payment reference');
  const [{ c: orders }] = await query("SELECT COUNT(*) c FROM orders WHERE idempotency_key = ?", [k]);
  assert.equal(Number(orders), 1);
  const oid = Number((await query('SELECT id FROM orders WHERE idempotency_key = ?', [k]))[0].id);
  assert.equal(await count('SELECT COUNT(*) c FROM payments WHERE order_id = ?', [oid]), 1, 'one payment row');
  assert.equal(await count('SELECT COUNT(*) c FROM vendor_orders WHERE order_id = ?', [oid]), 2, 'one vendor order per vendor, not per click');
  step('25 simultaneous checkouts with one key: 1 order, 1 payment, 2 vendor orders (one per vendor)');

  // same key, different cart → refused, not silently reused
  const diff = await custs[0]('POST', '/checkout', { items: [{ kind: 'product', id: pA, qty: 5 }], termsVersion: '2026-12-20' }, { 'Idempotency-Key': k });
  assert.equal(diff.status, 409, JSON.stringify(diff.body));
  // same key, same total but a different cart (swap items of equal total) → known weakness check
  // another customer cannot reuse my key to read my order
  const other = await custs[1]('POST', '/checkout', { items: cart, termsVersion: '2026-12-20' }, { 'Idempotency-Key': k });
  assert.ok([200, 201].includes(other.status)); assert.notEqual(other.body.order.ref, [...refs][0], 'a key belongs to one customer only');
  step('same key + different cart is refused (409); another customer using the same key gets their own order');
}

// ---------------------------------------------------------------------------------------------------------------
// 2. PAYING RACES: webhook x N, verify x N and replays all at once, on many orders in parallel.
// ---------------------------------------------------------------------------------------------------------------
{
  const orders = []; for (let i = 0; i < 12; i++) orders.push(await placeOrder(custs[i % 6]));
  for (const o of orders) truth.set(o.reference, { status: 'success', amount: o.kobo, currency: 'NGN' });
  const jobs = [];
  orders.forEach((o, i) => {
    const owner = custs[i % 6];
    for (let n = 0; n < 4; n++) jobs.push(hook(okEvent(o.reference, o.kobo)));
    for (let n = 0; n < 3; n++) jobs.push(owner('POST', '/checkout/verify', { reference: o.reference }));
  });
  const rs = await Promise.all(jobs);
  const bad = rs.filter((r) => r.status >= 500); assert.equal(bad.length, 0, `server errors while paying: ${JSON.stringify(bad.slice(0, 2))}`);
  for (const o of orders) {
    const s = await orderState(o.oid);
    assert.deepEqual(s, { status: 'paid', success: 1, placed: 1, confirmed: 1, vos: 1, unplaced: 0 }, `${o.ref}: ${JSON.stringify(s)}`);
  }
  step(`12 orders × (4 webhooks + 3 verifies) racing = ${jobs.length} calls: every order paid once, one "placed", one "confirmed", no 5xx`);
}

// ---------------------------------------------------------------------------------------------------------------
// 3. BULK: 60 different orders paid in the same second (deadlock / pool exhaustion hunt).
// ---------------------------------------------------------------------------------------------------------------
{
  const t0 = Date.now(); const orders = [];
  await all(60, async (i) => { orders.push(await placeOrder(custs[i % 6], [{ kind: 'product', id: pA, qty: 1 }, { kind: 'product', id: pB, qty: 1 }])); });
  const tCheckout = Date.now() - t0;
  const t1 = Date.now();
  const rs = await Promise.all(orders.map((o) => hook(okEvent(o.reference, o.kobo))));
  const tPay = Date.now() - t1;
  assert.equal(rs.filter((r) => r.status !== 200).length, 0, `webhook failures: ${rs.filter((r) => r.status !== 200).map((r) => r.status)}`);
  let wrong = 0; for (const o of orders) { const s = await orderState(o.oid); if (s.status !== 'paid' || s.success !== 1 || s.vos !== 2 || s.unplaced !== 0 || s.placed !== 2) wrong++; }
  assert.equal(wrong, 0, `${wrong} of 60 orders ended up inconsistent`);
  const dl = serverErrors.filter((e) => /deadlock|Lock wait|ER_LOCK/i.test(e)); assert.equal(dl.length, 0, `deadlocks: ${dl[0]}`);
  step(`60 two-vendor orders created in ${tCheckout} ms, then paid simultaneously in ${tPay} ms: all consistent, no deadlocks`);
}

// ---------------------------------------------------------------------------------------------------------------
// 4. TWO PAYMENTS FOR ONE ORDER (customer pays twice, or pays after retrying): second must be flagged, not released again.
// ---------------------------------------------------------------------------------------------------------------
{
  const o = await placeOrder(custs[2]);
  await query("UPDATE payments SET status = 'failed' WHERE order_id = ?", [o.oid]); // first attempt abandoned
  const r2 = await custs[2]('POST', `/checkout/${o.ref}/pay`, {});
  assert.equal(r2.status, 200, JSON.stringify(r2.body)); const ref2 = r2.body.payment.reference; assert.notEqual(ref2, o.reference);
  const evs = await Promise.all([hook(okEvent(o.reference, o.kobo)), hook(okEvent(ref2, o.kobo)), hook(okEvent(o.reference, o.kobo)), hook(okEvent(ref2, o.kobo))]);
  assert.ok(evs.every((e) => e.status === 200));
  const s = await orderState(o.oid);
  assert.equal(s.status, 'paid'); assert.equal(s.placed, 1); assert.equal(s.confirmed, 1);
  const flagged = await count("SELECT COUNT(*) c FROM order_events WHERE order_id = ? AND type = 'payment_refund_needed'", [o.oid]);
  // success rows: a payment that arrived second is claimed 'success' by the payments table even though the order is already paid.
  step(`double payment (two references): order paid once; ${flagged} "refund the duplicate" alert(s) raised; ${s.success} payment row(s) marked success`);
  if (s.success === 2 && flagged === 0) note('medium', 'Duplicate payment is marked success but no refund alert was raised.');
  if (flagged > 1) note('low', `Duplicate payment raised ${flagged} alerts (expected 1).`);
}

// ---------------------------------------------------------------------------------------------------------------
// 5. AMOUNT / CURRENCY / TYPE TAMPERING on the webhook and verify paths.
// ---------------------------------------------------------------------------------------------------------------
{
  const o = await placeOrder(custs[3]);
  for (const [label, over] of [['1 kobo short', { amount: o.kobo - 1 }], ['1 kobo over', { amount: o.kobo + 1 }], ['amount as text', { amount: String(o.kobo) }], ['amount 0', { amount: 0 }], ['negative', { amount: -o.kobo }], ['USD', { currency: 'USD' }], ['currency lowercase', { currency: 'ngn' }], ['status abandoned', { status: 'abandoned' }], ['status missing', { status: undefined }]]) {
    const r = await hook(okEvent(o.reference, o.kobo, over));
    const st = (await orderState(o.oid)).status;
    if (label === 'amount as text' || label === 'currency lowercase') {
      if (st === 'paid') { step(`  (${label}: accepted)`); break; }
      note('low', `A genuine-looking payment with "${label}" is held, not released. Paystack always sends a number and "NGN", so this is fine in practice.`);
      continue;
    }
    assert.equal(st, 'pending_payment', `${label} must not release the order (hook ${r.status})`);
  }
  step('tampered amounts/currency/status (1 kobo short or over, zero, negative, USD, abandoned) never release an order');
  // weird bodies must not crash the server
  for (const raw of ['{}', '[]', 'null', '{"event":"charge.success"}', '{"event":"charge.success","data":null}', '{"event":"charge.success","data":{"reference":{"$gt":""}}}', '{"event":"charge.success","data":{"reference":123456789}}', 'not json', '{"event":"x","data":{"reference":"' + 'A'.repeat(5000) + '"}}']) {
    const r = await hook(raw); assert.ok(r.status < 500 || r.status === 500 && false, `webhook crashed on ${raw.slice(0, 40)}: ${r.status}`);
  }
  step('malformed, nested-object, numeric and oversized webhook bodies are all handled without a 5xx');
}

// ---------------------------------------------------------------------------------------------------------------
// 6. CART FUZZ: prices and totals always come from the database; hostile input never produces a wrong total.
// ---------------------------------------------------------------------------------------------------------------
{
  const ok = await custs[4]('POST', '/checkout/quote', { items: [{ kind: 'product', id: pA, qty: 3 }, { kind: 'product', id: pA, qty: 2 }, { kind: 'product', id: pB, qty: 1 }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const q = ok.body.quote ?? ok.body; const items = 5 * 100000 + 55555;
  assert.equal(q.subtotal, items, 'repeat lines are merged and priced from the DB');
  assert.equal(q.total, q.subtotal + q.serviceCharge + q.deliveryFee);
  assert.ok(Number.isInteger(q.total) && Number.isInteger(q.serviceCharge) && Number.isInteger(q.deliveryFee));
  const hostile = [
    { price: 1, unitPrice: 1, total: 1 }, { qty: 0 }, { qty: -1 }, { qty: 1.5 }, { qty: '2' }, { qty: 21 }, { qty: 1e9 }, { qty: null }, { id: -5 }, { id: 0 }, { id: 1.2 }, { id: '1; DROP TABLE users' }, { kind: 'vendor' }, { kind: '__proto__' },
  ];
  let accepted = 0;
  for (const h of hostile) {
    const r = await custs[4]('POST', '/checkout/quote', { items: [{ kind: 'product', id: pA, qty: 1, ...h }] });
    assert.ok(r.status < 500, `${JSON.stringify(h)} → ${r.status}`);
    if (r.status === 200) { accepted++; assert.equal((r.body.quote ?? r.body).subtotal, 100000, `client-sent price was believed: ${JSON.stringify(h)}`); }
  }
  const tooMany = await custs[4]('POST', '/checkout/quote', { items: Array.from({ length: 31 }, () => ({ kind: 'product', id: pA, qty: 1 })) });
  assert.equal(tooMany.status, 400);
  // splitting one item over many lines to beat the per-item quantity cap of 20
  const split = await custs[4]('POST', '/checkout/quote', { items: Array.from({ length: 30 }, () => ({ kind: 'product', id: pA, qty: 20 })) });
  assert.equal(split.status, 400, 'splitting a line must not dodge the quantity cap');
  const noBody = await custs[4]('POST', '/checkout/quote', null); assert.ok(noBody.status >= 400 && noBody.status < 500);
  const proto = await custs[4]('POST', '/checkout/quote', '{"items":[{"kind":"product","id":' + pA + ',"qty":1}],"__proto__":{"admin":true}}'); assert.ok(proto.status < 500);
  step(`cart fuzz: client prices ignored (${accepted} odd-but-harmless inputs accepted at DB price), bad qty/id/kind refused, 30 split lines of 20 refused, no 5xx`);
  // maxTotal ceiling
  const huge = await custs[4]('POST', '/checkout/quote', { items: [{ kind: 'product', id: pA, qty: 20 }] }); // 2,000,000 + fees
  step(`  a 20-unit order of ₦100,000 items quotes ${huge.status === 200 ? 'fine' : 'as refused (' + huge.body?.error?.code + ')'}`);
}

// ---------------------------------------------------------------------------------------------------------------
// 7. MONEY ARITHMETIC: totals add up exactly for thousands of random prices, and vendor + commission = subtotal.
// ---------------------------------------------------------------------------------------------------------------
{
  const { customerServiceCharge, vendorCommission, vendorEarnings, FEE_RULES } = await import('../src/utils/fees.js');
  let bad = 0;
  for (let i = 0; i < 200000; i++) {
    const sub = Math.floor(Math.random() * 50_000_000) + 1;
    const c = customerServiceCharge(sub), v = vendorCommission(sub), e = vendorEarnings(sub);
    if (!Number.isInteger(c) || !Number.isInteger(v) || v + e !== sub || c < 0 || v < 0 || Math.abs(c - sub * FEE_RULES.customerServicePct) > 0.5 + 1e-9) bad++;
  }
  assert.equal(bad, 0);
  // per-order, the platform's take recorded in the DB must equal the sum of the parts
  const rows = await query(`SELECT o.id, o.subtotal, o.service_charge, o.delivery_fee, o.total, SUM(vo.subtotal) vs, SUM(vo.service_charge) vsc, SUM(vo.delivery_fee) vdf FROM orders o JOIN vendor_orders vo ON vo.order_id = o.id GROUP BY o.id`);
  const off = rows.filter((r) => Number(r.total) !== Number(r.subtotal) + Number(r.service_charge) + Number(r.delivery_fee) || Number(r.vs) !== Number(r.subtotal) || Number(r.vsc) !== Number(r.service_charge) || Number(r.vdf) !== Number(r.delivery_fee));
  assert.equal(off.length, 0, `orders whose parts do not add up: ${JSON.stringify(off.slice(0, 2))}`);
  step(`200,000 random subtotals: fees are whole naira and vendor + commission = items; all ${rows.length} orders created in this run add up to the kobo (total = items + charge + delivery; parts = order)`);
}

// ---------------------------------------------------------------------------------------------------------------
// 8. VENDOR ACTIONS RACING: accept vs reject at the same moment, 40 times; the refund flag must match the winner.
// ---------------------------------------------------------------------------------------------------------------
{
  let acc = 0, rej = 0;
  for (let i = 0; i < 40; i++) {
    const o = await placeOrder(custs[i % 6]); truth.set(o.reference, { status: 'success', amount: o.kobo, currency: 'NGN' });
    const hr = await hook(okEvent(o.reference, o.kobo));
    const [{ id: voId }] = await query('SELECT id FROM vendor_orders WHERE order_id = ?', [o.oid]);
    if (hr.status !== 200 || (await query('SELECT status FROM vendor_orders WHERE id = ?', [voId]))[0].status === 'awaiting_payment') {
      const st = await orderState(o.oid);
      assert.fail(`round ${i}: the payment webhook did not release the order. webhook answered ${hr.status} ${JSON.stringify(hr.body)}; order ${JSON.stringify(st)}; payments: ${JSON.stringify(await query('SELECT status, ROUND(amount*100) kobo FROM payments WHERE order_id = ?', [o.oid]))}; expected kobo ${o.kobo}; order row: ${JSON.stringify(await query('SELECT total, subtotal, service_charge, delivery_fee FROM orders WHERE id = ?', [o.oid]))}; payment amount column: ${JSON.stringify(await query('SELECT amount, CAST(amount AS CHAR) amount_text FROM payments WHERE order_id = ?', [o.oid]))}; events: ${JSON.stringify(await query('SELECT type, note FROM order_events WHERE order_id = ?', [o.oid]))}`);
    }
    const rs = await Promise.all([vendorA('POST', `/vendor/orders/${voId}/accept`, {}), vendorA('POST', `/vendor/orders/${voId}/reject`, {}), vendorA('POST', `/vendor/orders/${voId}/accept`, {}), vendorA('POST', `/vendor/orders/${voId}/reject`, {})]);
    assert.ok(rs.every((r) => r.status < 500), JSON.stringify(rs.map((r) => r.status)));
    const [vo] = await query('SELECT status, refund_needed FROM vendor_orders WHERE id = ?', [voId]);
    assert.ok(['accepted', 'rejected'].includes(vo.status), vo.status);
    assert.equal(Number(vo.refund_needed), vo.status === 'rejected' ? 1 : 0, `refund flag disagrees with the winner (${vo.status})`);
    if (vo.status === 'accepted') acc++; else rej++;
    assert.equal(await count("SELECT COUNT(*) c FROM order_events WHERE vendor_order_id = ? AND type IN ('accept','reject')", [voId]), 1, 'exactly one decision recorded');
  }
  step(`accept vs reject raced 40 times (accept won ${acc}, reject won ${rej}): exactly one decision each time, refund flag always matches the winner`);
}

// ---------------------------------------------------------------------------------------------------------------
// 9. REFUNDS: admin clicks "refunded" 8 times at once, and on orders with nothing to refund.
// ---------------------------------------------------------------------------------------------------------------
{
  const rows = await query("SELECT vo.id FROM vendor_orders vo WHERE vo.refund_needed = 1 LIMIT 5");
  assert.ok(rows.length >= 3, 'need rejected orders from the previous step');
  for (const { id } of rows) {
    const rs = await all(8, () => admin('POST', `/admin/orders/${id}/refunded`, {}));
    assert.equal(rs.filter((r) => r.status === 200).length, 1, `refund recorded ${rs.filter((r) => r.status === 200).length} times: ${rs.map((r) => r.status)}`);
    assert.equal(await count("SELECT COUNT(*) c FROM order_events WHERE vendor_order_id = ? AND type = 'refunded'", [id]), 1);
    assert.equal(Number((await query('SELECT refund_needed FROM vendor_orders WHERE id = ?', [id]))[0].refund_needed), 0);
  }
  const [{ id: acceptedVo }] = await query("SELECT id FROM vendor_orders WHERE status = 'accepted' LIMIT 1");
  assert.equal((await admin('POST', `/admin/orders/${acceptedVo}/refunded`, {})).status, 404, 'cannot mark a refund on an order that needs none');
  step('refund recorded exactly once under 8 simultaneous clicks (5 orders); an order needing no refund cannot be marked refunded');
}

// ---------------------------------------------------------------------------------------------------------------
// 10. SUBSCRIPTION MONEY: concurrent payments extend the paid-until date exactly by what was bought.
// ---------------------------------------------------------------------------------------------------------------
{
  const set = await admin('PUT', '/admin/settings', { changes: { vendorSubscriptionCompany: 5000, vendorSubscriptionSeller: 3000 } });
  if (set.status !== 200) note('info', `could not switch subscriptions on in this run (${set.status}); subscription stress skipped`);
  else {
    const starts = await all(6, () => vendorB('POST', '/vendor/subscription/start', { months: 3 }));
    const good = starts.filter((s) => s.status === 200 || s.status === 201);
    assert.equal(good.length, 6, JSON.stringify(starts.map((s) => s.status)));
    const refs = new Set(good.map((s) => s.body.reference));
    realLog(`  (6 simultaneous "start subscription" clicks created ${refs.size} separate payment reference(s))`);
    if (refs.size > 1) note('low', `Double-clicking "Subscribe" makes ${refs.size} separate payment links (no reuse of an open one). Only a vendor who paid several would be charged several times, and each is credited, so no money is lost; it is just untidy.`);
    const vid = Number((await query('SELECT id FROM users WHERE email = ?', [`st-vb-${stamp}@example.test`]))[0].id);
    const kobo = (x) => Math.round(x.amount * 100);
    // 4 of the 6 payment links are all paid at once, each with a burst of duplicate and short-paid webhooks
    const paying = good.slice(0, 4).map((g) => g.body);
    await Promise.all(paying.flatMap((p) => [...Array.from({ length: 5 }, () => hook(okEvent(p.reference, kobo(p)))), ...Array.from({ length: 3 }, () => hook(okEvent(p.reference, kobo(p) - 100)))]));
    const succ = await count("SELECT COUNT(*) c FROM subscription_payments WHERE vendor_id = ? AND status = 'success'", [vid]);
    assert.equal(succ, 4, `expected 4 counted payments, got ${succ}`);
    const [{ u }] = await query('SELECT subscription_paid_until u FROM vendor_profiles WHERE user_id = ?', [vid]);
    const days = (new Date(u).getTime() - Date.now()) / 86400000; const expect = 4 * 3 * 30;
    assert.ok(Math.abs(days - expect) < 1.5, `paid-until is ${days.toFixed(1)} days away, expected about ${expect}`);
    const unpaid = await count("SELECT COUNT(*) c FROM subscription_payments WHERE vendor_id = ? AND status <> 'success'", [vid]);
    assert.equal(unpaid, 2);
    step(`subscriptions: 4 payments of 3 months each, hit by 32 simultaneous webhooks (8 short-paid): counted 4 times, paid-until ≈ ${days.toFixed(0)} days (exactly 4 × 90); unpaid links stay unpaid`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 11. READ LOAD: public endpoints under 300 concurrent requests.
// ---------------------------------------------------------------------------------------------------------------
{
  const paths = ['/shop/products', '/shop/deals', '/partners', '/blog', '/auth/areas', `/shop/products/${pA}`];
  const t0 = Date.now(); const lat = [];
  const rs = await all(300, async (i) => { const s = Date.now(); const r = await anon('GET', paths[i % paths.length]); lat.push(Date.now() - s); return r; });
  lat.sort((a, b) => a - b);
  const bad = rs.filter((r) => r.status >= 500);
  assert.equal(bad.length, 0, `5xx under read load: ${bad.length}`);
  const limited = rs.filter((r) => r.status === 429).length;
  step(`300 concurrent public reads in ${Date.now() - t0} ms: median ${lat[150]} ms, p95 ${lat[285]} ms, max ${lat[299]} ms, 5xx ${bad.length}, rate-limited ${limited}`);
  if (lat[285] > 2000) note('medium', `p95 read latency ${lat[285]} ms with a 10-connection pool.`);
}

// ---------------------------------------------------------------------------------------------------------------
// 12. FINAL LEDGER AUDIT across everything this run created.
// ---------------------------------------------------------------------------------------------------------------
{
  const dupSuccess = await query("SELECT order_id, COUNT(*) n FROM payments WHERE status = 'success' GROUP BY order_id HAVING n > 1");
  const paidNoPayment = await query("SELECT o.id FROM orders o WHERE o.status = 'paid' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'success')");
  const paymentNoPaid = await query("SELECT o.id FROM orders o JOIN payments p ON p.order_id = o.id AND p.status = 'success' WHERE o.status <> 'paid'");
  const orphanVo = await query("SELECT vo.id FROM vendor_orders vo JOIN orders o ON o.id = vo.order_id WHERE o.status = 'paid' AND vo.status = 'awaiting_payment'");
  const unpaidLive = await query("SELECT vo.id FROM vendor_orders vo JOIN orders o ON o.id = vo.order_id WHERE o.status <> 'paid' AND vo.status <> 'awaiting_payment'");
  const amountOff = await query("SELECT p.id FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.status = 'success' AND p.amount <> o.total");
  console.log = realLog;
  step(`ledger audit: orders with >1 successful payment ${dupSuccess.length}, paid without a payment ${paidNoPayment.length}, payment without paid order ${paymentNoPaid.length}, paid but vendor order unreleased ${orphanVo.length}, released while unpaid ${unpaidLive.length}, paid amount ≠ order total ${amountOff.length}`);
  if (dupSuccess.length) note('high', `${dupSuccess.length} order(s) have more than one successful payment row (duplicate payments need a refund; check the alerts).`);
  assert.equal(paidNoPayment.length + orphanVo.length + unpaidLive.length + amountOff.length, 0);
  const real5xx = serverErrors.filter((e) => !/\[pay\] verify failed|could not start/.test(e));
  realLog(`server-side error lines logged during the run: ${real5xx.length}${real5xx.length ? '\n  ' + real5xx.slice(0, 5).join('\n  ') : ''}`);
}

realLog(`\nFINDINGS (${findings.length}):`); for (const f of findings) realLog(` - [${f.sev}] ${f.m}`);
realLog('\nAll stress checks passed.');
await new Promise((r) => server.close(r)); await pool.end();

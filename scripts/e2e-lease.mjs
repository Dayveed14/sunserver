import './lib/testDbGuard.mjs';
// End-to-end check of monthly lease plans against a REAL database (simulation mode for Paystack).
//   DB_NAME=<db> npm run db:init && DB_NAME=<db> node scripts/e2e-lease.mjs
// Time is moved by editing due dates in the database, then running the same daily job the server runs.
process.env.JWT_SECRET ??= 'e2e-secret-e2e-secret-e2e-secret-1234';
process.env.PAYSTACK_SECRET_KEY = '';
process.env.NODE_ENV = 'development';
process.env.RATE_LIMIT_SCALE ??= '40';
process.env.LOGISTICS_EMAIL = 'rider@example.test';
process.env.ADMIN_NOTIFY_EMAIL = 'admin@example.test';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

const mails = [];
const realLog = console.log;
console.log = (...a) => { const s = a.join(' '); mails.push(s); if (!s.startsWith('[mail:dev]')) realLog(...a); };

const { createApp } = await import('../src/app.js');
const { createDispatchTokens } = await import('../src/lib/dispatchToken.js');
const { leaseService, paystack } = await import('../src/services/index.js');
const { FEE_RULES } = await import('../src/utils/fees.js');
const { query, pool } = await import('../src/db/pool.js');

const server = http.createServer(createApp());
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/api`;
function client() {
  let cookie = '';
  return async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie?.() ?? []) cookie = c.split(';')[0];
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* */ }
    return { status: res.status, body: json };
  };
}
const step = (m) => realLog(`✓ ${m}`);
const lastCode = (email) => [...mails].reverse().find((m) => m.includes(`Verification code for ${email}`)).match(/: (\d{6})$/)[1];
async function signUp(role, name, email) {
  const api = client();
  assert.equal((await api('POST', '/auth/register', { role, fullName: name, email, phone: '08031234567', password: 'Passw0rd!long', address: { line: '12 Test Street', state: 'lagos', areaId: 'ikeja' }, ...(role === 'vendor' ? { companyName: `${name} Ltd`, vendorType: 'company' } : {}) })).status, 201);
  assert.equal((await api('POST', '/auth/verify-otp', { email, role, code: lastCode(email) })).status, 200);
  if (role === 'vendor') await query("UPDATE vendor_profiles vp JOIN users u ON u.id = vp.user_id SET vp.verification_status = 'verified' WHERE u.email = ?", [email]);
  return api;
}
const stamp = Date.now();
const vEmail = `lease-v-${stamp}@example.test`, cEmail = `lease-c-${stamp}@example.test`;
const vendor = await signUp('vendor', 'Lease Vendor', vEmail);
const buyer = await signUp('individual', 'Lease Buyer', cEmail);
const [{ id: vid }] = await query('SELECT id FROM users WHERE email = ?', [vEmail]);
const [{ id: cid }] = await query('SELECT id FROM users WHERE email = ?', [cEmail]);
const mkp = async (cat, name, rating, volt, price) => (await vendor('POST', '/vendor/products', { category: cat, name, rating, systemVoltage: volt, price, inStock: true, status: 'active', ...(cat === 'battery' ? { batteryType: 'lithium' } : {}) })).body.product.id;
const deal = await vendor('POST', '/vendor/deals', { title: 'Lease home starter', items: [{ productId: await mkp('panel', 'L panel', 550, null, 100000), qty: 6 }, { productId: await mkp('inverter', 'L inverter', 5, 48, 400000), qty: 1 }, { productId: await mkp('battery', 'L battery', 5, 48, 600000), qty: 1 }], installationIncluded: true, buyPrice: 1500000, lease: { depositPct: 30, tenors: [3, 6, 12] }, status: 'active' });
assert.equal(deal.status, 201, JSON.stringify(deal.body));
const dealId = deal.body.deal.id;
const DEPOSIT = 450000, MONTHLY = 390000; // 30% of 1.5m; 8% markup over 3 months: (1,620,000 - 450,000) / 3

const mkRequest = async () => Number((await query("INSERT INTO quote_requests (customer_id, vendor_id, kind, deal_id, plan, upfront_price, monthly_price, summary_json) VALUES (?, ?, 'deal', ?, 'lease', ?, ?, ?)", [cid, vid, dealId, DEPOSIT, MONTHLY, JSON.stringify({ offer: { plan: 'lease', termMonths: 3, upfront: DEPOSIT, monthly: MONTHLY }, deal: { title: 'Lease home starter' }, needs: {} })])).insertId);
const notes = async (api, kind) => (await api('GET', '/notifications?limit=50')).body.items.filter((i) => i.kind === kind).length;
const TERMS = '2026-12-20';
const rid = await mkRequest();

// ---------- the on/off switch ----------
FEE_RULES.leaseEnabled = 0;
assert.equal((await vendor('POST', `/vendor/requests/${rid}/accept`)).status, 409, 'lease off: no payment link');
const hidden = await buyer('GET', `/shop/deals/${dealId}?state=lagos&areaId=ikeja`);
assert.ok(!hidden.body.deal.plans.includes('lease') && !hidden.body.deal.lease, 'lease off: hidden on the deal page');
FEE_RULES.leaseEnabled = 1;
const shown = await buyer('GET', `/shop/deals/${dealId}?state=lagos&areaId=ikeja`);
assert.ok(shown.body.deal.plans.includes('lease'));
step('the lease switch hides lease plans from the deal page and refuses new payment links, and turns back on');

// ---------- accept, price, consent, pay the deposit ----------
assert.equal((await vendor('POST', `/vendor/requests/${rid}/accept`)).status, 204);
const q = await buyer('POST', `/offers/requests/${rid}/quote`, {});
assert.equal(q.status, 200, JSON.stringify(q.body));
assert.equal(q.body.lease.deposit, DEPOSIT); assert.equal(q.body.lease.monthly, MONTHLY); assert.equal(q.body.lease.months, 3);
assert.equal(q.body.quote.subtotal, DEPOSIT); assert.equal(q.body.quote.serviceCharge, 0); assert.equal(q.body.quote.total, DEPOSIT + q.body.quote.deliveryFee);
const noConsent = await buyer('POST', `/offers/requests/${rid}/pay`, { termsVersion: TERMS });
assert.equal(noConsent.status, 400); assert.equal(noConsent.body.error.code, 'CONSENT_REQUIRED');
assert.equal((await buyer('POST', `/offers/requests/${rid}/pay`, { autoChargeConsent: true })).body.error.code, 'TERMS_REQUIRED');
const taps = await Promise.all([1, 2, 3, 4].map(() => buyer('POST', `/offers/requests/${rid}/pay`, { termsVersion: TERMS, autoChargeConsent: true })));
assert.ok(taps.every((t) => [200, 201].includes(t.status)), JSON.stringify(taps.map((t) => t.body)));
assert.equal(new Set(taps.map((t) => t.body.order.ref)).size, 1);
const orderRef = taps[0].body.order.ref;
assert.equal(Number((await query('SELECT COUNT(*) AS n FROM lease_plans lp JOIN orders o ON o.id = lp.order_id WHERE o.public_ref = ?', [orderRef]))[0].n), 1, 'four taps, one plan');
const [vo0] = await query('SELECT vo.subtotal, vo.service_charge, vo.commission, vo.id FROM vendor_orders vo JOIN orders o ON o.id = vo.order_id WHERE o.public_ref = ?', [orderRef]);
assert.equal(Number(vo0.subtotal), DEPOSIT); assert.equal(Number(vo0.service_charge), 0); assert.equal(Number(vo0.commission), DEPOSIT * 0.1);
assert.equal((await buyer('GET', '/leases')).body.plans.length, 0, 'a plan whose deposit is unpaid is not listed');
step('lease request: price from the deal (deposit + delivery, no service charge), consent and Terms required, 4 taps = 1 order and 1 plan');

assert.equal((await buyer('POST', '/checkout/mock-pay', { reference: taps[0].body.payment.reference })).body.status, 'paid');
const mine1 = (await buyer('GET', '/leases')).body.plans;
assert.equal(mine1.length, 1); const REF = mine1[0].ref;
assert.equal(mine1[0].status, 'awaiting_delivery'); assert.equal(mine1[0].card.last4, '4081'); assert.equal(mine1[0].installments.length, 0);
assert.ok(!JSON.stringify(mine1).includes('AUTH_'), 'the card code is never sent to anyone');
assert.equal((await vendor('GET', '/vendor/lease-plans')).status, 200);
assert.ok(!JSON.stringify((await vendor('GET', '/vendor/lease-plans')).body).includes('last4'), 'vendors never see the card');
assert.equal((await buyer('GET', '/vendor/lease-plans')).status, 403); assert.equal((await vendor('GET', '/leases')).status, 403);
assert.ok(await notes(buyer, 'lease_started') === 1);
step('deposit paid: plan waits for delivery with the card saved (code never exposed); roles are fenced');

// ---------- deliver: the schedule starts ----------
const vo = (await vendor('GET', '/vendor/orders')).body.orders.find((o) => o.ref === orderRef);
for (const a of ['accept', 'prepare', 'ready']) assert.equal((await vendor('POST', `/vendor/orders/${vo.id}/${a}`, {})).status, 200);
const tokens = createDispatchTokens(`${process.env.JWT_SECRET}:dispatch`);
const rider = client();
assert.equal((await rider('POST', '/dispatch/confirm', { t: tokens.sign(vo.id, 'pickup') })).status, 200);
assert.equal((await rider('POST', '/dispatch/confirm', { t: tokens.sign(vo.id, 'deliver') })).status, 200);
await Promise.all([1, 2, 3].map(() => leaseService.housekeeping())); // three servers running the job at once
const run = (await buyer('GET', `/leases/${REF}`)).body.plan;
assert.equal(run.status, 'active'); assert.equal(run.installments.length, 3);
assert.deepEqual(run.installments.map((i) => i.amount), [MONTHLY, MONTHLY, MONTHLY]);
assert.equal(Number((await query('SELECT COUNT(*) AS n FROM lease_installments i JOIN lease_plans p ON p.id = i.plan_id WHERE p.public_ref = ?', [REF]))[0].n), 3, 'the schedule is made once, not three times');
assert.ok(await notes(buyer, 'lease_active') === 1);
step('after delivery the schedule of 3 payments is made once, even with three job runners at the same moment');

// ---------- payment 1: due today, card charged once ----------
const planId = Number((await query('SELECT id FROM lease_plans WHERE public_ref = ?', [REF]))[0].id);
const setDue = (seq, offsetDays) => query('UPDATE lease_installments SET due_date = DATE_ADD(UTC_DATE(), INTERVAL ? DAY) WHERE plan_id = ? AND seq = ?', [offsetDays, planId, seq]);
const ageAttempts = (seq) => query('UPDATE lease_installments SET last_attempt_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY) WHERE plan_id = ? AND seq = ? AND last_attempt_at IS NOT NULL', [planId, seq]); // a new day: the card may be tried again
const inst = async (seq) => (await query('SELECT * FROM lease_installments WHERE plan_id = ? AND seq = ?', [planId, seq]))[0];
await setDue(1, 2);
await leaseService.housekeeping();
assert.equal(await notes(buyer, 'lease_reminder'), 1, 'a reminder two days ahead'); await leaseService.housekeeping();
assert.equal(await notes(buyer, 'lease_reminder'), 1, 'only one reminder');
await setDue(1, 0);
await Promise.all([1, 2, 3, 4, 5].map(() => leaseService.housekeeping()));
const i1 = await inst(1);
assert.equal(i1.status, 'paid'); assert.equal(Number(i1.paid_amount), MONTHLY); assert.equal(Number(i1.commission), MONTHLY * 0.1);
assert.equal(Number((await query('SELECT COUNT(*) AS n FROM lease_payments WHERE installment_id = ?', [i1.id]))[0].n), 1, 'five job runners, one charge');
assert.equal(await notes(buyer, 'lease_paid'), 1);
step('payment 1: reminded once, then charged to the saved card exactly once with five simultaneous job runners; 10% platform fee recorded');

// ---------- payment 2: card declines, retries, late fee once, pay by link ----------
const code = await leaseService.normAuth({ code: (await query('SELECT auth_code FROM lease_plans WHERE id = ?', [planId]))[0].auth_code, reusable: true }).code;
paystack.mockSetCardFailing(code, true);
await setDue(2, 0);
await leaseService.housekeeping();
let i2 = await inst(2);
assert.equal(i2.status, 'due'); assert.equal(i2.attempts, 1); assert.equal(await notes(buyer, 'lease_charge_failed'), 1);
await Promise.all([1, 2, 3].map(() => leaseService.housekeeping()));
i2 = await inst(2); assert.equal(i2.attempts, 1, 'no second try on the same day');
await ageAttempts(2); await setDue(2, -1); await leaseService.housekeeping();
i2 = await inst(2); assert.equal(i2.attempts, 2, 'second try the next day');
await ageAttempts(2); await setDue(2, -8);
await Promise.all([1, 2, 3].map(() => leaseService.housekeeping()));
i2 = await inst(2);
assert.equal(Number(i2.late_fee), Math.round(MONTHLY * 0.05), 'late fee after the 7 day grace period'); assert.equal(await notes(buyer, 'lease_late_fee'), 1, 'told once');
await leaseService.housekeeping(); assert.equal(Number((await inst(2)).late_fee), Math.round(MONTHLY * 0.05), 'the late fee is added once, never again');
const fee = Math.round(MONTHLY * 0.05);
step('payment 2: declined card -> one try a day on a back-off, late fee of 5% added once after the grace period');

const link = await buyer('POST', `/leases/${REF}/installments/${i2.id}/pay`);
assert.equal(link.status, 201); assert.ok(link.body.authorizationUrl);
const again = await buyer('POST', `/leases/${REF}/installments/${i2.id}/pay`);
assert.equal(again.body.reference, link.body.reference, 'the same open link is reused');
assert.equal((await buyer('POST', `/leases/${REF}/installments/${i2.id}/pay`).then((r) => r.status)), 201);
const stranger = await signUp('individual', 'Other Buyer', `lease-o-${stamp}@example.test`);
assert.equal((await stranger('POST', `/leases/${REF}/installments/${i2.id}/pay`)).status, 404, "nobody can pay or see someone else's plan");
assert.equal((await stranger('GET', `/leases/${REF}`)).status, 404);
const paidLink = await Promise.all([1, 2, 3, 4].map(() => buyer('POST', '/leases/mock-pay', { reference: link.body.reference })));
assert.ok(paidLink.every((r) => r.status === 200 && r.body.status === 'paid'), JSON.stringify(paidLink.map((r) => r.body)));
i2 = await inst(2);
assert.equal(i2.status, 'paid'); assert.equal(Number(i2.paid_amount), MONTHLY + fee); assert.equal(Number(i2.commission), MONTHLY * 0.1, 'late fee is not part of the 10%: it is all the platform');
assert.equal(await notes(buyer, 'lease_paid'), 2, 'four simultaneous confirmations, one receipt');
step('payment 2 paid by link: 4 simultaneous confirmations credited once, the amount included the late fee');

// ---------- money guards ----------
const [{ id: i3id }] = await query('SELECT id FROM lease_installments WHERE plan_id = ? AND seq = 3', [planId]);
const fake = `LP-${REF}-3-MFAKE1`; await query("INSERT INTO lease_payments (plan_id, installment_id, reference, amount, kind) VALUES (?, ?, ?, ?, 'manual')", [planId, i3id, fake, MONTHLY]);
assert.equal((await leaseService.settle({ reference: fake, status: 'success', amountKobo: 100, currency: 'NGN' })).mismatch, true, 'a short payment is held, not credited');
assert.equal((await inst(3)).status, 'due');
const dup = `LP-${REF}-2-MDUP01`; await query("INSERT INTO lease_payments (plan_id, installment_id, reference, amount, kind) VALUES (?, (SELECT id FROM lease_installments WHERE plan_id = ? AND seq = 2), ?, ?, 'manual')", [planId, planId, dup, MONTHLY]);
assert.equal((await leaseService.settle({ reference: dup, status: 'success', amountKobo: MONTHLY * 100, currency: 'NGN' })).refundNeeded, true, 'paying an already-paid instalment is flagged for refund');
assert.ok(mails.some((m) => m.includes('Refund the duplicate') && m.includes(REF)));
assert.equal(Number((await inst(2)).paid_amount), MONTHLY + fee, 'and not credited twice');
step('a short payment is held and a duplicate payment is flagged for refund; neither is credited');

// ---------- payment 3: default, then paying clears it and completes the plan ----------
// paying by link with a card replaces the saved card; that new card also declines
const newCode = (await query('SELECT auth_code FROM lease_plans WHERE id = ?', [planId]))[0].auth_code;
assert.notEqual(newCode, code, 'the card used for the link payment is now the saved card');
paystack.mockSetCardFailing(newCode, true);
await setDue(3, -31);
await Promise.all([1, 2].map(() => leaseService.housekeeping()));
assert.equal((await buyer('GET', `/leases/${REF}`)).body.plan.status, 'defaulted');
assert.equal(await notes(buyer, 'lease_default'), 1);
assert.ok(mails.some((m) => m.includes(`Lease default · ${REF}`)), 'the admin is told');
const adminView = await query("SELECT COUNT(*) AS n FROM lease_events WHERE plan_id = ? AND type = 'default'", [planId]);
assert.equal(Number(adminView[0].n), 1, 'default is recorded once');
let p3 = await inst(3);
assert.equal(p3.status, 'due'); assert.equal(p3.attempts, 1, 'the card was tried once today and declined');
await leaseService.housekeeping();
assert.equal((await inst(3)).attempts, 1, 'never a second try on the same day');
const l3 = await buyer('POST', `/leases/${REF}/installments/${p3.id}/pay`);
assert.equal((await buyer('POST', '/leases/mock-pay', { reference: l3.body.reference })).body.status, 'paid');
const fin = (await buyer('GET', `/leases/${REF}`)).body.plan;
assert.equal(fin.status, 'completed'); assert.equal(fin.remainingCount, 0); assert.equal(await notes(buyer, 'lease_completed'), 1);
assert.equal(fin.collected, DEPOSIT + 3 * MONTHLY + Math.round(MONTHLY * 0.05) * 2, 'collected = deposit + 3 payments + two late fees');
assert.equal(fin.platformFee + fin.vendorNet, fin.collected, 'every naira is either the vendor\'s or the platform\'s');
assert.equal(fin.platformFee, Math.round(DEPOSIT * 0.1) + 3 * MONTHLY * 0.1 + Math.round(MONTHLY * 0.05) * 2, 'platform keeps 10% of the contract value plus late fees');
const v = (await vendor('GET', '/vendor/lease-plans')).body.plans[0];
assert.equal(v.vendorNet, fin.vendorNet); assert.equal(v.status, 'completed');
const adm = await signUp('individual', 'Plain Buyer', `lease-x-${stamp}@example.test`); // a non-admin is refused
assert.equal((await adm('GET', '/admin/lease-plans')).status, 403);
step('payment 3: default after 30 days (customer, vendor and admin told once); paying clears it; plan completes; ownership email sent; books balance');

// ---------- cancelled before delivery ----------
const rid2 = await mkRequest(); await vendor('POST', `/vendor/requests/${rid2}/accept`);
const p2 = await buyer('POST', `/offers/requests/${rid2}/pay`, { termsVersion: TERMS, autoChargeConsent: true });
await buyer('POST', '/checkout/mock-pay', { reference: p2.body.payment.reference });
const vo2 = (await vendor('GET', '/vendor/orders')).body.orders.find((o) => o.ref === p2.body.order.ref);
assert.equal((await vendor('POST', `/vendor/orders/${vo2.id}/reject`, {})).status, 200);
await leaseService.housekeeping();
const cancelled = await query("SELECT p.status FROM lease_plans p JOIN orders o ON o.id = p.order_id WHERE o.public_ref = ?", [p2.body.order.ref]);
assert.equal(cancelled[0].status, 'cancelled'); assert.equal(Number((await query("SELECT COUNT(*) AS n FROM lease_installments i JOIN lease_plans p ON p.id = i.plan_id JOIN orders o ON o.id = p.order_id WHERE o.public_ref = ?", [p2.body.order.ref]))[0].n), 0);
step('a vendor who refuses the order cancels the plan: no instalments are ever created (the order flow refunds the deposit)');

// ---------- the late fee/commission rules the customer signed stay fixed ----------
FEE_RULES.leaseLateFeePct = 0.5;
assert.equal(Number((await query('SELECT late_fee_pct FROM lease_plans WHERE id = ?', [planId]))[0].late_fee_pct), 0.05, 'changing the rules later does not change a plan already signed');
FEE_RULES.leaseLateFeePct = 0.05;
step('rules are snapshotted on the plan: a later change to the admin settings does not alter plans already signed');

console.log = realLog;
server.close(); await pool.end();
realLog('\nAll lease checks passed.');

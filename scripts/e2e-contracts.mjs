import './lib/testDbGuard.mjs';
// End-to-end check of energy-as-a-service and rent contracts against a REAL database (simulation mode for Paystack).
//   DB_NAME=<db> npm run db:init && DB_NAME=<db> node scripts/e2e-contracts.mjs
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
  assert.equal((await api('POST', '/auth/register', { role, fullName: name, email, phone: '08031234567', password: 'Passw0rd!long', address: { line: '12 Test Street', state: 'lagos', areaId: 'ikeja' }, ...(role === 'vendor' ? { companyName: `${name} Ltd`, vendorType: 'company' } : role === 'solar_company' ? { companyName: `${name} Ltd` } : {}) })).status, 201);
  assert.equal((await api('POST', '/auth/verify-otp', { email, role, code: lastCode(email) })).status, 200);
  if (role === 'vendor' || role === 'solar_company') await query("UPDATE vendor_profiles vp JOIN users u ON u.id = vp.user_id SET vp.verification_status = 'verified' WHERE u.email = ?", [email]);
  if (role === 'solar_company') await query("UPDATE installer_profiles ip JOIN users u ON u.id = ip.user_id SET ip.verification_status = 'verified' WHERE u.email = ?", [email]);
  return api;
}
const stamp = Date.now();
const vEmail = `lease-v-${stamp}@example.test`, cEmail = `lease-c-${stamp}@example.test`;
const vendor = await signUp('solar_company', 'Lease Vendor', vEmail);
const buyer = await signUp('individual', 'Lease Buyer', cEmail);
const [{ id: vid }] = await query('SELECT id FROM users WHERE email = ?', [vEmail]);
const [{ id: cid }] = await query('SELECT id FROM users WHERE email = ?', [cEmail]);
const mkp = async (cat, name, rating, volt, price) => (await vendor('POST', '/vendor/products', { category: cat, name, rating, systemVoltage: volt, price, inStock: true, status: 'active', ...(cat === 'battery' ? { batteryType: 'lithium' } : {}) })).body.product.id;
const { ASSUMPTIONS } = await import('../src/utils/pricing.js');
const TERMS = '2026-12-20';
const notes = async (api, kind) => (await api('GET', '/notifications?limit=50')).body.items.filter((i) => i.kind === kind).length;

// ---------- a deal that offers energy as a service and rent ----------
const deal = await vendor('POST', '/vendor/deals', {
  title: 'Contract starter', items: [{ productId: await mkp('panel', 'C panel', 550, null, 100000), qty: 6 }, { productId: await mkp('inverter', 'C inverter', 5, 48, 400000), qty: 1 }, { productId: await mkp('battery', 'C battery', 5, 48, 600000), qty: 1 }],
  installationIncluded: true, rentMonthly: 100000, eaas: { tenorMonths: 12, annualReturnPct: 24, equipmentCost: 1500000, installationCost: 200000, installationMode: 'upfront' }, status: 'active',
});
assert.equal(deal.status, 201, JSON.stringify(deal.body));
const dealId = deal.body.deal.id;
const mkRequest = async (plan, upfront, monthly, termMonths) => Number((await query("INSERT INTO quote_requests (customer_id, vendor_id, kind, deal_id, plan, upfront_price, monthly_price, summary_json) VALUES (?, ?, 'deal', ?, ?, ?, ?, ?)",
  [cid, vid, dealId, plan, upfront, monthly, JSON.stringify({ offer: { plan, termMonths, upfront, monthly }, deal: { title: 'Contract starter' }, needs: { segment: 'business', kwhPerDay: 100 } })])).insertId);
const planRow = async (ref) => (await query('SELECT * FROM lease_plans WHERE public_ref = ?', [ref]))[0];
const tokens = createDispatchTokens(`${process.env.JWT_SECRET}:dispatch`);
async function payAndDeliver(rid) {
  const taps = await Promise.all([1, 2, 3].map(() => buyer('POST', `/offers/requests/${rid}/pay`, { termsVersion: TERMS, autoChargeConsent: true })));
  assert.ok(taps.every((t) => [200, 201].includes(t.status)), JSON.stringify(taps.map((t) => t.body)));
  const orderRef = taps[0].body.order.ref;
  assert.equal(new Set(taps.map((t) => t.body.order.ref)).size, 1);
  assert.equal((await buyer('POST', '/checkout/mock-pay', { reference: taps[0].body.payment.reference })).body.status, 'paid');
  const vo = (await vendor('GET', '/vendor/orders')).body.orders.find((o) => o.ref === orderRef);
  for (const a of ['accept', 'prepare', 'ready']) assert.equal((await vendor('POST', `/vendor/orders/${vo.id}/${a}`, {})).status, 200);
  const rider = client();
  assert.equal((await rider('POST', '/dispatch/confirm', { t: tokens.sign(vo.id, 'pickup') })).status, 200);
  assert.equal((await rider('POST', '/dispatch/confirm', { t: tokens.sign(vo.id, 'deliver') })).status, 200);
  await Promise.all([1, 2, 3].map(() => leaseService.housekeeping()));
  return orderRef;
}

// ================= ENERGY AS A SERVICE =================
const rid = await mkRequest('eaas', 200000, 0, 12);
FEE_RULES.eaasEnabled = 0;
assert.equal((await vendor('POST', `/vendor/requests/${rid}/accept`)).status, 409, 'switched off: no new payment link');
FEE_RULES.eaasEnabled = 1;
assert.equal((await vendor('POST', `/vendor/requests/${rid}/accept`)).status, 204);
const q = await buyer('POST', `/offers/requests/${rid}/quote`, {});
assert.equal(q.status, 200, JSON.stringify(q.body));
const L = q.body.lease;
assert.equal(L.kind, 'eaas'); assert.equal(L.months, 12); assert.equal(L.upfront, 200000); assert.ok(L.heldDeposit > 0 && L.heldDeposit === Math.round(L.monthly), 'one month held as a refundable deposit');
assert.equal(L.deposit, L.upfront + L.heldDeposit); assert.equal(L.graceDays, 7); assert.equal(L.defaultDays, 7); assert.equal(L.powerCutDays ?? 1, 1);
assert.equal(q.body.quote.subtotal, L.deposit); assert.equal(q.body.quote.serviceCharge, 0);
assert.equal((await buyer('POST', `/offers/requests/${rid}/pay`, { termsVersion: TERMS })).body.error.code, 'CONSENT_REQUIRED');
const orderRef = await payAndDeliver(rid);
const [vo0] = await query('SELECT vo.subtotal, vo.commission FROM vendor_orders vo JOIN orders o ON o.id = vo.order_id WHERE o.public_ref = ?', [orderRef]);
assert.equal(Number(vo0.subtotal), L.deposit);
assert.equal(Number(vo0.commission), Math.round(L.upfront * 0.06) + L.heldDeposit, 'the platform keeps its 6% of the set-up fee and holds the deposit; the vendor gets the rest of the set-up fee');
step('eaas: price from the deal (set-up fee + one month held as refundable deposit), consent and Terms required, switch refuses new links, 3 taps = 1 order');

const mine = (await buyer('GET', '/leases')).body.plans.find((p) => p.kind === 'eaas');
const REF = mine.ref; assert.match(REF, /^ES-/);
assert.equal(mine.status, 'active'); assert.equal(mine.installments.length, 12); assert.equal(mine.power.status, 'on'); assert.equal(mine.recovery.action, 'collect');
assert.ok(!('deviceKey' in mine), 'the customer never sees the device key');
const vlist = (await vendor('GET', '/vendor/lease-plans')).body.plans.find((p) => p.ref === REF);
assert.ok(vlist.deviceKey && vlist.deviceKey.length >= 20, 'the supplier gets the device key');
assert.equal(vlist.depositStatus, 'held');
const planId = Number((await planRow(REF)).id);
const inst = async (seq) => (await query('SELECT * FROM lease_installments WHERE plan_id = ? AND seq = ?', [planId, seq]))[0];
const setDue = (seq, d) => query('UPDATE lease_installments SET due_date = DATE_ADD(UTC_DATE(), INTERVAL ? DAY) WHERE plan_id = ? AND seq = ?', [d, planId, seq]);
const ageAttempts = (seq) => query('UPDATE lease_installments SET last_attempt_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY) WHERE plan_id = ? AND seq = ? AND last_attempt_at IS NOT NULL', [planId, seq]);
const device = (key) => client()('GET', `/device/power/${REF}`, null, key ? { 'x-device-key': key } : {});
assert.equal((await device(vlist.deviceKey)).body.power, 'on');
assert.equal((await device('wrong-key-wrong-key-wrong-key')).status, 404); assert.equal((await device(null)).status, 404);
assert.equal((await client()('GET', '/device/power/LS-NOPE', null, { 'x-device-key': vlist.deviceKey })).status, 404);
step('eaas: 12 payments scheduled once, supplier gets the device key (customer never does), the device endpoint answers only with the right key');

// payment 1 charged to the saved card on the due date
await setDue(1, 0); await leaseService.housekeeping();
assert.equal((await inst(1)).status, 'paid'); assert.equal(Number((await inst(1)).commission), Math.round(Number(mine.monthly) * 0.06), 'the 6% platform fee comes out of each monthly payment');
assert.equal((await device(vlist.deviceKey)).body.power, 'on');

// payment 2 missed: the card declines, and the next day the power goes off
const authCode = (await planRow(REF)).auth_code; paystack.mockSetCardFailing(authCode, true);
await setDue(2, 0); await leaseService.housekeeping();
assert.equal((await device(vlist.deviceKey)).body.power, 'on', 'on the due day itself the power stays on');
await ageAttempts(2); await setDue(2, -1);
await Promise.all([1, 2, 3].map(() => leaseService.housekeeping()));
assert.equal((await device(vlist.deviceKey)).body.power, 'off', 'the day after a missed payment: no payment, no light');
assert.equal(await notes(buyer, 'contract_power_off'), 1, 'the customer is told once'); assert.equal(await notes(vendor, 'contract_power_off'), 1, 'and so is the vendor');
assert.equal((await buyer('GET', `/leases/${REF}`)).body.plan.power.status, 'off');
step('eaas: card declines; power stays on the due day, goes off the day after, everyone told once');

// pay by link: power returns at once
let i2 = await inst(2);
const link = await buyer('POST', `/leases/${REF}/installments/${i2.id}/pay`); assert.equal(link.status, 201);
assert.equal((await buyer('POST', '/leases/mock-pay', { reference: link.body.reference })).body.status, 'paid');
assert.equal((await device(vlist.deviceKey)).body.power, 'on', 'paying restores the power');
assert.equal(await notes(buyer, 'contract_power_on'), 1);
step('eaas: paying by link switches the power back on straight away');

// payment 3 missed for more than 7 days: recovery (collect the equipment), late fee, then pay
const code2 = (await planRow(REF)).auth_code; paystack.mockSetCardFailing(code2, true);
await setDue(3, -8); await Promise.all([1, 2].map(() => leaseService.housekeeping()));
const p3 = await planRow(REF); const i3 = await inst(3);
assert.equal(p3.status, 'defaulted'); assert.ok(p3.recovery_at, 'recovery is flagged'); assert.equal(p3.power_status, 'off');
assert.equal(Number(i3.late_fee), Math.round(Number(mine.monthly) * 0.05), 'the 5% late fee is added once at the same moment');
assert.equal(await notes(vendor, 'contract_recovery'), 1); assert.equal(await notes(buyer, 'contract_recovery'), 1);
assert.ok(mails.some((m) => m.includes('Recovery due') && m.includes(REF)), 'the admin is told too');
assert.ok(mails.some((m) => m.includes('Collect equipment') && m.includes(REF)), 'the vendor is told to collect the equipment');
await leaseService.housekeeping(); assert.equal(await notes(vendor, 'contract_recovery'), 1, 'told once, not every day');
step('eaas: more than 7 days unpaid -> recovery flagged once (collect the equipment), late fee once, vendor, customer and admin told');

assert.equal((await buyer('POST', `/admin/lease-plans/${REF}/recovery-action`, { action: 'disconnect' })).status, 403);
const bcrypt = (await import('bcryptjs')).default;
const aEmail = `lease-a-${stamp}@example.test`;
await query("INSERT INTO users (email, password_hash, role, full_name, email_verified_at) VALUES (?, ?, 'admin', 'Lease Admin', UTC_TIMESTAMP())", [aEmail, await bcrypt.hash('Passw0rd!long', 4)]);
const admin = client();
assert.equal((await admin('POST', '/auth/login', { email: aEmail, password: 'Passw0rd!long' })).status, 200);
{
  assert.equal((await admin('POST', `/admin/lease-plans/${REF}/recovery-action`, { action: 'nope' })).status, 400);
  assert.equal((await admin('POST', `/admin/lease-plans/${REF}/recovery-action`, { action: 'disconnect' })).status, 200);
  assert.equal((await planRow(REF)).recovery_action, 'disconnect');
  assert.equal((await admin('POST', `/admin/lease-plans/${REF}/restore-power`)).status, 200);
  assert.equal((await device(vlist.deviceKey)).body.power, 'on', 'the admin can restore power by hand');
  await ageAttempts(3); await leaseService.housekeeping();
  assert.equal((await device(vlist.deviceKey)).body.power, 'on', 'and it is not cut again straight away');
  step('eaas: the admin can switch the recovery action to disconnect and restore power for 48 hours');
}

// pay everything: reinstated, then complete, deposit becomes refundable
await query('UPDATE lease_plans SET power_override_until = NULL WHERE id = ?', [planId]);
let paidCount = 0;
for (let seq = 3; seq <= 12; seq += 1) {
  const row = await inst(seq);
  const l = await buyer('POST', `/leases/${REF}/installments/${row.id}/pay`); assert.equal(l.status, 201, JSON.stringify(l.body));
  assert.equal((await buyer('POST', '/leases/mock-pay', { reference: l.body.reference })).body.status, 'paid'); paidCount += 1;
  if (seq === 3) { const p = await planRow(REF); assert.equal(p.status, 'active', 'paying the overdue payment brings the plan back to good standing'); assert.equal(p.recovery_at, null); assert.equal(p.power_status, 'on'); }
}
const done = await planRow(REF);
assert.equal(done.status, 'completed'); assert.equal(done.deposit_status, 'refund_due'); assert.equal(done.power_status, 'on');
assert.equal(await notes(buyer, 'contract_deposit_due'), 1);
assert.ok(mails.some((m) => m.includes('Refund deposit') && m.includes(REF)), 'the admin is told to refund the deposit');
const fin = (await buyer('GET', `/leases/${REF}`)).body.plan;
assert.equal(fin.platformFee + fin.vendorNet + fin.heldDeposit, fin.collected, 'platform fee + vendor share + the held deposit = everything collected');
assert.equal(fin.stillToPay, 0);
step('eaas: overdue paid -> back in good standing; every payment made -> completed, deposit marked refundable, books balance (fee + vendor + held deposit = collected)');
{
  assert.equal((await admin('POST', `/admin/lease-plans/${REF}/deposit-refunded`)).status, 200);
  assert.equal((await admin('POST', `/admin/lease-plans/${REF}/deposit-refunded`)).status, 409, 'a deposit can only be refunded once');
  assert.equal((await planRow(REF)).deposit_status, 'refunded'); assert.equal(await notes(buyer, 'contract_deposit_refunded'), 1);
  step('eaas: the admin marks the deposit refunded once; the customer is told');
}

// ================= RENT =================
const R = ASSUMPTIONS.financing.rent;
const rrid = await mkRequest('rent', 0, 100000, R.termMonths);
FEE_RULES.rentEnabled = 0; assert.equal((await vendor('POST', `/vendor/requests/${rrid}/accept`)).status, 409); FEE_RULES.rentEnabled = 1;
assert.equal((await vendor('POST', `/vendor/requests/${rrid}/accept`)).status, 204);
const rq = await buyer('POST', `/offers/requests/${rrid}/quote`, {});
assert.equal(rq.status, 200, JSON.stringify(rq.body));
assert.equal(rq.body.lease.kind, 'rent'); assert.equal(rq.body.lease.months, R.termMonths); assert.equal(rq.body.lease.heldDeposit, Math.round(R.depositMonths * 100000)); assert.equal(rq.body.lease.upfront, 0);
await payAndDeliver(rrid);
const rent = (await buyer('GET', '/leases')).body.plans.find((p) => p.kind === 'rent');
assert.match(rent.ref, /^RT-/); assert.equal(rent.installments.length, R.termMonths); assert.equal(rent.monthly, 100000); assert.equal(rent.heldDeposit, 100000); assert.equal(rent.power.status, 'on');
const rplan = await planRow(rent.ref); assert.equal(Number(rplan.commission_pct), 0.1);
const rId = Number(rplan.id);
await query('UPDATE lease_installments SET due_date = UTC_DATE() WHERE plan_id = ? AND seq = 1', [rId]); await leaseService.housekeeping();
assert.equal(Number((await query('SELECT commission FROM lease_installments WHERE plan_id = ? AND seq = 1', [rId]))[0].commission), 10000, 'rent: 10% platform fee');
paystack.mockSetCardFailing(rplan.auth_code, true);
await query('UPDATE lease_installments SET due_date = DATE_SUB(UTC_DATE(), INTERVAL 1 DAY) WHERE plan_id = ? AND seq = 2', [rId]); await leaseService.housekeeping();
assert.equal((await planRow(rent.ref)).power_status, 'off', 'rent: no payment, no power either');
step('rent: fixed term with one month held as refundable deposit, 10% platform fee per payment, same power control; switch refuses new links');

// vendors (not solar companies) cannot answer rent or Energy-as-a-Service requests, even old ones, and their deals are never offered as those plans
await query("UPDATE users SET role = 'vendor' WHERE id = ?", [vid]);
const stale = await mkRequest('rent', 0, 100000, 6);
const staleTry = await vendor('POST', `/vendor/requests/${stale}/accept`);
assert.equal(staleTry.status, 409, JSON.stringify(staleTry.body)); assert.match(staleTry.body.error.message, /solar companies/);
assert.equal((await vendor('POST', '/vendor/deals', { title: 'Late rent', items: [{ productId: Number((await query('SELECT id FROM products WHERE vendor_id = ? LIMIT 1', [vid]))[0].id), qty: 1 }], rentMonthly: 90000, status: 'draft' })).status, 403);
await query("UPDATE users SET role = 'solar_company' WHERE id = ?", [vid]);
step('a plain vendor cannot accept a rent or Energy-as-a-Service request or publish such a deal');

// lease plans are untouched by power control
const lp = (await buyer('GET', '/leases')).body.plans.filter((p) => p.kind === 'lease'); assert.equal(lp.length, 0);
realLog('\nAll energy-as-a-service and rent checks passed.');
await pool.end(); server.close();

import './lib/testDbGuard.mjs';
// Ownership sweep (IDOR). Takes every real record in a database that already holds a full run of data (run `npm run e2e` first
// on that database, then point a LOCAL API at it), registers a fresh customer, vendor and installer who own nothing, and has each
// of them try every id-based read and action on other people's records. Passes only if (a) nothing answered 2xx and
// (b) a fingerprint of every table that could change is identical before and after.
//   Start the API:  RATE_LIMIT_SCALE=100000 TRUST_PROXY=1 PORT=4200 DB_NAME=<db> node src/server.js > /tmp/idor-api.log
//   Run:            DB_NAME=<db> IDOR_API=http://localhost:4200 IDOR_LOG=/tmp/idor-api.log node scripts/e2e-idor.mjs
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const API = process.env.IDOR_API ?? 'http://localhost:4200';
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(API)) throw new Error('Refusing to test anything but a local server.');
const DB = process.env.DB_NAME; const LOG = process.env.IDOR_LOG ?? '/tmp/idor-api.log';
const sql = (q) => execFileSync('mysql', ['-N', DB, '-e', q]).toString().trim();
const col = (q) => sql(q).split('\n').filter(Boolean);
const stamp = Date.now();

function client() {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(API + '/api' + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie?.() ?? []) cookie = c.split(';')[0];
    await res.arrayBuffer();
    return res.status;
  };
}
const code = async (email) => { for (let i = 0; i < 60; i++) { const m = [...readFileSync(LOG, 'utf8').matchAll(new RegExp(`Verification code for ${email.replace(/[.+]/g, '\\$&')}: (\\d{6})`, 'g'))]; if (m.length) return m.at(-1)[1]; await new Promise((r) => setTimeout(r, 100)); } throw new Error('no code'); };
async function signUp(role, extra = {}) {
  const api = client(); const email = `idor-${role}-${stamp}@example.test`;
  const reg = await fetch(API + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role, fullName: `Intruder ${role}`, email, phone: '08031234567', password: 'Passw0rd!long', address: { line: '1 Nobody Street', state: 'lagos', areaId: 'ikeja' }, ...(role !== 'individual' ? { companyName: 'Intruder Ltd' } : {}), ...(role === 'vendor' ? { vendorType: 'company' } : {}), ...extra }) });
  assert.equal(reg.status, 201, await reg.text());
  assert.equal(await api('POST', '/auth/verify-otp', { email, role, code: await code(email) }), 200);
  if (role === 'vendor') sql(`UPDATE vendor_profiles vp JOIN users u ON u.id=vp.user_id SET vp.verification_status='verified' WHERE u.email='${email}' AND u.role='vendor'`);
  if (role === 'installer') sql(`UPDATE installer_profiles ip JOIN users u ON u.id=ip.user_id SET ip.verification_status='verified' WHERE u.email='${email}' AND u.role='installer'`);
  return api;
}

// What the sweep must not change.
const WATCH = ['orders', 'vendor_orders', 'order_events', 'install_requests', 'install_events', 'repair_requests', 'repair_events', 'repair_variations', 'quote_requests',
  'notifications', 'products', 'deals', 'verification_documents', 'install_photos', 'repair_photos', 'install_reviews', 'repair_reviews', 'lease_plans', 'payments'];
const fingerprint = () => WATCH.map((t) => `${t}:${sql(`SELECT COUNT(*), COALESCE(SUM(CRC32(CONCAT_WS('|', ${t === 'notifications' ? 'id, read_at' : '1'}))), 0) FROM ${t}`)}:${sql(`CHECKSUM TABLE ${t}`).split('\t')[1]}`).join('\n');

const ids = (q) => col(q);
const data = {
  orders: ids('SELECT public_ref FROM orders'), voIds: ids('SELECT id FROM vendor_orders'),
  installs: ids('SELECT public_ref FROM install_requests'), repairs: ids('SELECT public_ref FROM repair_requests'),
  assessments: ids('SELECT id FROM assessments'), requests: ids('SELECT id FROM quote_requests'), notes: ids('SELECT id FROM notifications'),
  docs: ids('SELECT id FROM verification_documents'), instPhotos: ids('SELECT CONCAT(r.public_ref, \'/\', p.id) FROM install_photos p JOIN install_requests r ON r.id=p.request_id'),
  repPhotos: ids('SELECT CONCAT(r.public_ref, \'/\', p.id) FROM repair_photos p JOIN repair_requests r ON r.id=p.request_id'),
  products: ids('SELECT id FROM products'), deals: ids('SELECT id FROM deals'),
};
console.log(Object.entries(data).map(([k, v]) => `${k} ${v.length}`).join(', '));
assert.ok(data.orders.length && data.installs.length && data.repairs.length && data.assessments.length, 'this database needs a full e2e run in it first');

const cust = await signUp('individual'); const vend = await signUp('vendor'); const inst = await signUp('installer');
const before = fingerprint();
let calls = 0; const leaks = [];
const hit = async (who, api, method, path, body) => {
  const s = await api(method, path, body); calls++;
  // Marking someone else's notification read answers 200 on purpose (it is idempotent and says nothing about whether the id exists);
  // what matters is that the row does not change, which the table fingerprint below proves.
  if (s >= 200 && s < 300 && !path.startsWith('/notifications/')) leaks.push(`${who} ${method} ${path} -> ${s}`);
};
const A = ['approve-quote', 'decline-quote', 'cancel', 'confirm', 'pay', 'review', 'problem', 'no-show', 'photos', 'report'];

for (const r of data.orders) { await hit('customer', cust, 'GET', `/orders/${r}`); for (const v of data.voIds.slice(0, 8)) await hit('customer', cust, 'POST', `/orders/${r}/received/${v}`, {}); await hit('customer', cust, 'POST', `/checkout/${r}/pay`, {}); }
for (const r of data.installs) { await hit('customer', cust, 'GET', `/installations/${r}`); for (const a of A) await hit('customer', cust, 'POST', `/installations/${r}/${a}`, {}); await hit('installer', inst, 'GET', `/installer/jobs/${r}`);
  for (const a of ['accept', 'decline', 'on-my-way', 'arrived', 'start', 'complete']) await hit('installer', inst, 'POST', `/installer/jobs/${r}/${a}`, {}); }
for (const r of data.repairs) { await hit('customer', cust, 'GET', `/repairs/${r}`); for (const a of A) await hit('customer', cust, 'POST', `/repairs/${r}/${a}`, {}); await hit('installer', inst, 'GET', `/installer/repairs/${r}`);
  for (const a of ['accept', 'decline', 'on-my-way', 'arrived', 'start', 'awaiting-parts', 'parts-arrived', 'complete', 'report', 'variations']) await hit('installer', inst, 'POST', `/installer/repairs/${r}/${a}`, {}); }
for (const p of data.instPhotos) { const [r, id] = p.split('/'); await hit('customer', cust, 'GET', `/installations/${r}/photos/${id}`); await hit('installer', inst, 'GET', `/installer/jobs/${r}/photos/${id}`); await hit('installer', inst, 'DELETE', `/installer/jobs/${r}/photos/${id}`); }
for (const p of data.repPhotos) { const [r, id] = p.split('/'); await hit('customer', cust, 'GET', `/repairs/${r}/photos/${id}`); await hit('installer', inst, 'GET', `/installer/repairs/${r}/photos/${id}`); await hit('installer', inst, 'DELETE', `/installer/repairs/${r}/photos/${id}`); }
for (const id of data.assessments) { await hit('customer', cust, 'GET', `/analysis/assessments/${id}`); await hit('customer', cust, 'GET', `/offers/assessments/${id}`); await hit('customer', cust, 'POST', `/offers/assessments/${id}/requests`, {}); await hit('customer', cust, 'POST', `/offers/assessments/${id}/diy-quote`, { items: [] }); }
for (const id of data.requests) { for (const a of ['cancel', 'quote', 'pay']) await hit('customer', cust, 'POST', `/offers/requests/${id}/${a}`, {}); for (const a of ['accept', 'decline']) await hit('vendor', vend, 'POST', `/vendor/requests/${id}/${a}`, {}); await hit('vendor', vend, 'PATCH', `/vendor/requests/${id}/status`, { status: 'closed' }); }
for (const id of data.notes) await hit('customer', cust, 'POST', `/notifications/${id}/read`, {});
for (const id of data.docs) { await hit('vendor', vend, 'GET', `/vendor/documents/${id}/file`); await hit('vendor', vend, 'DELETE', `/vendor/documents/${id}`); await hit('installer', inst, 'GET', `/installer/documents/${id}/file`); await hit('installer', inst, 'DELETE', `/installer/documents/${id}`); }
for (const id of data.voIds) for (const a of ['accept', 'prepare', 'ready', 'cancel', 'reject']) await hit('vendor', vend, 'POST', `/vendor/orders/${id}/${a}`, {});
for (const id of data.products) await hit('vendor', vend, 'DELETE', `/vendor/products/${id}`);
for (const id of data.deals) { await hit('vendor', vend, 'DELETE', `/vendor/deals/${id}`); await hit('vendor', vend, 'PATCH', `/vendor/deals/${id}/status`, { status: 'paused' }); }

const after = fingerprint();
console.log(`${calls} cross-account attempts by a customer, a vendor and an installer who own nothing`);
if (leaks.length) { console.log('ANSWERED 2xx (should be refused):\n  ' + leaks.slice(0, 30).join('\n  ')); }
const changed = before.split('\n').filter((l, i) => l !== after.split('\n')[i]);
if (changed.length) console.log('TABLES CHANGED:\n  ' + changed.join('\n  '));
assert.equal(leaks.length, 0, `${leaks.length} cross-account calls succeeded`);
assert.equal(changed.length, 0, 'the sweep must not change anyone else\'s data');
console.log('All ownership checks passed.');

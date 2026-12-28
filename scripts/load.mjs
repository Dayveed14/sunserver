import './lib/testDbGuard.mjs';
// Load test against a LOCAL throwaway API (never the live site). It seeds a vendor with a catalogue, then measures
// marketplace reads, the assessment (estimate) endpoint, checkout quotes, and a burst of simultaneous real checkouts.
// Start the API first:  RATE_LIMIT_SCALE=100000 TRUST_PROXY=1 PORT=4100 DB_NAME=<fresh db> node src/server.js > /tmp/load-api.log
// Then:  LOAD_API=http://localhost:4100 LOAD_LOG=/tmp/load-api.log LOAD_AUTOCANNON=/tmp/lt/node_modules/autocannon node scripts/load.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const API = process.env.LOAD_API ?? 'http://localhost:4100';
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(API)) throw new Error('Refusing to load-test anything but a local server.');
const LOG = process.env.LOAD_LOG ?? '/tmp/load-api.log';
const DB = process.env.DB_NAME;
const autocannon = createRequire(import.meta.url)(process.env.LOAD_AUTOCANNON ?? 'autocannon');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const stamp = Date.now();
const SLO = { readP99: 800, estimateP99: 1500, quoteP99: 1000, checkoutP95: 3000 }; // milliseconds

function client() {
  let cookie = '';
  const call = async (method, path, body, headers = {}, raw) => {
    const res = await fetch(API + '/api' + path, { method, headers: { ...(raw ? { 'Content-Type': raw.type } : body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: raw ? raw.data : body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie?.() ?? []) cookie = c.split(';')[0];
    const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ }
    return { status: res.status, body: j };
  };
  call.cookie = () => cookie;
  return call;
}
const code = async (email) => { for (let i = 0; i < 60; i++) { const m = [...readFileSync(LOG, 'utf8').matchAll(new RegExp(`Verification code for ${email.replace(/[.+]/g, '\\$&')}: (\\d{6})`, 'g'))]; if (m.length) return m.at(-1)[1]; await new Promise((r) => setTimeout(r, 100)); } throw new Error('no code ' + email); };
async function signUp(role, name, email, extra = {}) {
  const api = client();
  const reg = await api('POST', '/auth/register', { role, fullName: name, email, phone: '08031234567', password: 'Passw0rd!long', address: { line: '12 Test Street', state: 'lagos', areaId: 'ikeja' }, ...(role === 'vendor' ? { companyName: `${name} Ltd`, vendorType: 'company' } : {}) });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  assert.equal((await api('POST', '/auth/verify-otp', { email, role, code: await code(email) })).status, 200);
  if (role === 'vendor') execFileSync('mysql', [DB, '-e', `UPDATE vendor_profiles vp JOIN users u ON u.id = vp.user_id SET vp.verification_status='verified' WHERE u.email='${email}' AND u.role='vendor'`]);
  return api;
}

const results = [];
const run = async (name, opts, p99Max, key = 'p99') => {
  const r = await autocannon({ url: API, duration: 8, connections: 40, ...opts, title: name });
  const lat = key === 'p99' ? r.latency.p99 : r.latency.p97_5;
  const bad = r.non2xx + r.errors + r.timeouts;
  const line = `${name.padEnd(34)} ${String(Math.round(r.requests.average)).padStart(5)} req/s  p50 ${r.latency.p50}ms  p99 ${r.latency.p99}ms  max ${r.latency.max}ms  errors ${bad}/${r.requests.total}`;
  console.log(line); results.push({ name, ok: bad === 0 && r.latency.p99 <= p99Max, line });
};

// ---- seed ----
const vend = await signUp('vendor', 'Load Vendor', `load-v-${stamp}@example.test`);
const img = await vend('POST', '/vendor/images', null, {}, { type: 'image/png', data: png });
const ids = [];
for (let i = 0; i < 120; i++) {
  const r = await vend('POST', '/vendor/products', { ...(i % 2 ? { category: 'panel', rating: 550 } : { category: 'meter' }), name: `Load item ${i}`, price: 20000 + i * 500, inStock: true, status: 'active', imageId: img.body.id });
  assert.equal(r.status, 201, JSON.stringify(r.body)); ids.push(r.body.product.id);
}
console.log(`seeded ${ids.length} products`);
const buyers = [];
for (let i = 0; i < 40; i++) buyers.push(await signUp('individual', `Load Buyer ${i}`, `load-b${i}-${stamp}@example.test`));
console.log('seeded 40 buyers');

// ---- marketplace and assessment reads ----
const H = { 'x-forwarded-for': '10.0.0.9' };
await run('GET marketplace list', { requests: [{ method: 'GET', path: '/api/shop/products?state=lagos', headers: H }] }, SLO.readP99);
await run('GET marketplace search', { requests: [{ method: 'GET', path: '/api/shop/products?state=lagos&category=panel&q=load', headers: H }] }, SLO.readP99);
await run('GET product page', { requests: ids.slice(0, 20).map((id) => ({ method: 'GET', path: `/api/shop/products/${id}?state=lagos&areaId=yaba`, headers: H })) }, SLO.readP99);
const cat = (await client()('GET', '/analysis/catalog/home')).body;
const pick = (id, qty, hk) => { const ap = cat.appliances.find((a) => a.id === id); return { applianceId: id, variantId: (ap.variants.find((v) => v.default) ?? ap.variants[0]).id, qty, ...(hk ? { hoursKey: hk } : {}) }; };
const guided = { segment: 'home', disco: 'aedc', supplyBand: 'D', items: [pick('led-bulb', 8, 'h7'), pick('ceiling-fan', 3, 'h10'), pick('fridge', 1), pick('tv', 1, 'h4'), pick('ac', 1, 'h7')], backupKey: 'b6', priorities: ['food', 'lights_fans'], configKey: 'auto', budget: 3000000 };
assert.equal((await client()('POST', '/analysis/estimate', guided)).status, 200, 'estimate body is valid');
await run('POST assessment estimate', { requests: [{ method: 'POST', path: '/api/analysis/estimate', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify(guided) }] }, SLO.estimateP99);
const items = ids.slice(0, 3).map((id) => ({ kind: 'product', id, qty: 1 }));
await run('POST checkout quote (signed in)', { requests: buyers.slice(0, 10).map((b) => ({ method: 'POST', path: '/api/checkout/quote', headers: { cookie: b.cookie(), 'content-type': 'application/json' }, body: JSON.stringify({ items }) })) }, SLO.quoteP99);

// ---- 40 shoppers check out at the same moment, then all pay ----
const t0 = Date.now(); const times = [];
const placed = await Promise.all(buyers.map(async (b, i) => { const s = Date.now(); const r = await b('POST', '/checkout', { items: [{ kind: 'product', id: ids[i % ids.length], qty: 2 }], termsVersion: '2026-12-20' }, { 'Idempotency-Key': `load-${stamp}-${i}`.padEnd(20, 'x') }); times.push(Date.now() - s); return r; }));
const created = placed.filter((r) => r.status === 201 || r.status === 200);
const paid = await Promise.all(created.map((r, i) => buyers[placed.indexOf(r)]('POST', '/checkout/mock-pay', { reference: r.body.payment.reference })));
times.sort((a, b) => a - b); const p95 = times[Math.floor(times.length * 0.95) - 1] ?? times.at(-1);
const orders = Number(execFileSync('mysql', ['-N', DB, '-e', `SELECT COUNT(*) FROM orders o JOIN users u ON u.id=o.customer_id WHERE u.email LIKE 'load-b%-${stamp}@%' AND o.status='paid'`]).toString().trim());
const line = `40 simultaneous checkouts            created ${created.length}/40, paid ${orders}, p95 ${p95}ms, whole burst ${Date.now() - t0}ms (mock-pay ${paid.filter((r) => r.status === 200).length} ok)`;
console.log(line); results.push({ name: 'burst checkout', ok: created.length === 40 && orders === 40 && p95 <= SLO.checkoutP95, line });

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `LOAD TEST: ${failed.length} scenario(s) missed the target (${failed.map((f) => f.name).join(', ')})` : 'All load checks passed.');
process.exit(failed.length ? 1 : 0);

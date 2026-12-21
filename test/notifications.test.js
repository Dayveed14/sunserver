import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDispatchTokens } from '../src/lib/dispatchToken.js';
import { createNotificationsService } from '../src/services/notifications.service.js';
import { createNotifier } from '../src/services/notifier.js';

const T0 = new Date('2026-12-01T10:00:00Z');
const DAY = 86400000;

// An in-memory stand-in for models/notifications.js, with the same rules: every call is limited to one user.
function memoryModel(users) {
  const rows = [];
  let seq = 0;
  let clock = T0;
  const byEmail = new Map(users.map((u) => [u.email, u]));
  const shape = (r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link ?? null, read: r.readAt != null, createdAt: r.createdAt });
  return {
    rows,
    setClock: (d) => { clock = d; },
    async create({ userId, kind, title, body, link }) { rows.push({ id: ++seq, userId, kind, title, body, link, readAt: null, createdAt: clock }); return seq; },
    async createMany(ids, p) { for (const userId of ids) await this.create({ userId, ...p }); return ids.length; },
    async list(userId, { after = 0, before = 0, limit = 20, unreadOnly = false } = {}) {
      return rows.filter((r) => r.userId === userId && r.id > after && (!before || r.id < before) && (!unreadOnly || !r.readAt)).sort((a, b) => b.id - a.id).slice(0, limit).map(shape);
    },
    async unreadCount(userId) { return rows.filter((r) => r.userId === userId && !r.readAt).length; },
    async markRead(userId, id, at) { const r = rows.find((x) => x.id === id && x.userId === userId && !x.readAt); if (r) r.readAt = at; return Boolean(r); },
    async markAllRead(userId, at) { const mine = rows.filter((x) => x.userId === userId && !x.readAt); mine.forEach((r) => { r.readAt = at; }); return mine.length; },
    async userIdByEmail(email) { return byEmail.get(email)?.id ?? null; },
    async adminIds() { return users.filter((u) => u.role === 'admin').map((u) => u.id); },
    async purge({ readBefore, anyBefore }) { const n = rows.length; for (let i = rows.length - 1; i >= 0; i--) { const r = rows[i]; if ((r.readAt && r.createdAt < readBefore) || r.createdAt < anyBefore) rows.splice(i, 1); } return n - rows.length; },
  };
}
const USERS = [
  { id: 1, email: 'cust@x.ng', role: 'individual' }, { id: 2, email: 'vend@x.ng', role: 'vendor' },
  { id: 3, email: 'admin1@x.ng', role: 'admin' }, { id: 4, email: 'admin2@x.ng', role: 'admin' }, { id: 5, email: 'other@x.ng', role: 'individual' },
];
const quietLogger = { error() {} };
function setup() {
  const model = memoryModel(USERS);
  let t = T0;
  const inbox = createNotificationsService({ model, now: () => t, logger: quietLogger });
  return { model, inbox, tick: (ms) => { t = new Date(t.getTime() + ms); model.setClock(t); }, setNow: (d) => { t = d; model.setClock(d); } };
}

describe('the bell: what a signed-in person can see and do', () => {
  it('lists newest first, counts the unread ones, and "after" returns only what is new', async () => {
    const { inbox } = setup();
    for (const n of [1, 2, 3]) await inbox.deliverToUser(1, { kind: 'accepted', title: `T${n}`, body: `b${n}`, link: '/app/orders' });
    const all = await inbox.list(1);
    assert.deepEqual(all.items.map((i) => i.title), ['T3', 'T2', 'T1']);
    assert.equal(all.unread, 3);
    const fresh = await inbox.list(1, { after: all.items[1].id });
    assert.deepEqual(fresh.items.map((i) => i.title), ['T3']);
    const older = await inbox.list(1, { before: all.items[0].id, limit: 1 });
    assert.deepEqual(older.items.map((i) => i.title), ['T2']);
  });

  it('marking read changes only your own alert, and only once', async () => {
    const { inbox } = setup();
    await inbox.deliverToUser(1, { kind: 'k', title: 'mine', body: '' });
    await inbox.deliverToUser(5, { kind: 'k', title: 'theirs', body: '' });
    const mineId = (await inbox.list(1)).items[0].id;
    const theirId = (await inbox.list(5)).items[0].id;
    assert.equal((await inbox.markRead(5, mineId)).changed, false, "someone else cannot mark my alert");
    assert.equal((await inbox.list(1)).unread, 1);
    assert.equal((await inbox.markRead(1, mineId)).changed, true);
    assert.equal((await inbox.markRead(1, mineId)).changed, false, 'second time changes nothing');
    assert.equal((await inbox.list(5)).unread, 1);
    assert.equal((await inbox.list(5)).items[0].id, theirId);
  });

  it('"mark all read" clears only my own alerts, and "unread only" hides the read ones', async () => {
    const { inbox } = setup();
    for (let i = 0; i < 4; i++) await inbox.deliverToUser(1, { kind: 'k', title: `a${i}`, body: '' });
    await inbox.deliverToUser(5, { kind: 'k', title: 'b', body: '' });
    const first = (await inbox.list(1)).items.at(-1).id;
    await inbox.markRead(1, first);
    assert.equal((await inbox.list(1, { unread: '1' })).items.length, 3);
    assert.deepEqual(await inbox.markAllRead(1), { ok: true, changed: 3, unread: 0 });
    assert.equal((await inbox.list(5)).unread, 1);
  });

  it('never keeps a link that leaves the site, and trims overlong text', async () => {
    const { inbox } = setup();
    for (const link of ['https://evil.example/x', '//evil.example', 'javascript:alert(1)', '/ok path', undefined]) await inbox.deliverToUser(1, { kind: 'k', title: 'x', body: 'y', link });
    await inbox.deliverToUser(1, { kind: 'k', title: 'T'.repeat(500), body: 'B'.repeat(900), link: '/app/orders/SL-1?x=1' });
    const items = (await inbox.list(1, { limit: 50 })).items;
    assert.equal(items.filter((i) => i.link).length, 1);
    assert.equal(items[0].link, '/app/orders/SL-1?x=1');
    assert.ok(items[0].title.length <= 160 && items[0].body.length <= 400);
  });

  it('old alerts are removed (read after 30 days, anything after 90) and recent ones stay', async () => {
    const { inbox, model, setNow } = setup();
    setNow(new Date(T0.getTime() - 100 * DAY)); await inbox.deliverToUser(1, { kind: 'k', title: 'ancient unread', body: '' });
    setNow(new Date(T0.getTime() - 40 * DAY)); await inbox.deliverToUser(1, { kind: 'k', title: 'old read', body: '' }); await inbox.markAllRead(1);
    setNow(new Date(T0.getTime() - 40 * DAY)); await inbox.deliverToUser(1, { kind: 'k', title: 'old unread', body: '' });
    setNow(T0); await inbox.deliverToUser(1, { kind: 'k', title: 'new', body: '' });
    await inbox.housekeeping();
    assert.deepEqual(model.rows.map((r) => r.title).sort(), ['new', 'old unread']);
  });

  it('a failure while delivering is swallowed (an alert must never break an order)', async () => {
    const boom = { ...memoryModel(USERS), async create() { throw new Error('db down'); } };
    const inbox = createNotificationsService({ model: boom, logger: quietLogger });
    assert.equal(await inbox.deliverToUser(1, { kind: 'k', title: 't', body: '' }), null);
    assert.equal(await inbox.deliverToEmail('cust@x.ng', { kind: 'k', title: 't', body: '' }), null);
    assert.equal(await inbox.deliverToAdmins({ kind: 'k', title: 't', body: '' }), null);
  });
});

describe('the notifier: every email event also reaches the right bell', () => {
  const tokens = createDispatchTokens('dispatch-secret-dispatch-secret-1234');
  const config = { logisticsEmail: 'rider@logistics.ng', adminEmail: 'admin@x.ng', appUrl: 'http://localhost:5173' };
  const ctx = () => ({
    order: { publicRef: 'SL-ABC123', total: 120000, subtotal: 100000, deliveryFee: 15000, serviceCharge: 5000, shipName: 'Chi', shipPhone: '0801', shipState: 'lagos', shipArea: 'yaba', shipAddress: '5 Buyer St' },
    vo: { id: 77, subtotal: 100000, commission: 8000, promisedBy: null },
    items: [{ name: 'Panel', qty: 2 }],
    customer: { email: 'cust@x.ng', fullName: 'Chi One' },
    vendor: { email: 'vend@x.ng', companyName: 'Sun Co', address: { state: 'lagos', areaId: 'ikeja', line: '1 Shop Rd' } },
  });
  function build({ failMail = false } = {}) {
    const s = setup(); const sent = [];
    const mailer = { async sendNotification(m) { if (failMail) throw new Error('mail down'); sent.push(m); } };
    const notifier = createNotifier({ mailer, config, tokens, inbox: s.inbox, now: () => T0 });
    return { ...s, notifier, sent };
  }

  it('a new paid order: the vendor, the customer and every admin get an alert; the rider (no account) only gets the email', async () => {
    const { notifier, inbox, sent } = build();
    const c = ctx();
    await notifier.notify('payment_confirmed', { order: c.order, parts: [c], customer: c.customer });
    const vendor = (await inbox.list(2)).items;
    assert.equal(vendor.length, 1);
    assert.equal(vendor[0].kind, 'new_order');
    assert.equal(vendor[0].title, 'You have a new paid order');
    assert.equal(vendor[0].link, '/app/orders');
    assert.match(vendor[0].body, /SL-ABC123/);
    const customer = (await inbox.list(1)).items;
    assert.equal(customer.length, 1); assert.equal(customer[0].kind, 'payment_confirmed'); assert.equal(customer[0].link, '/app/orders/SL-ABC123');
    assert.equal((await inbox.list(3)).items.length, 1, 'admin one'); assert.equal((await inbox.list(4)).items.length, 1, 'admin two');
    assert.equal((await inbox.list(5)).items.length, 0, 'an unrelated person gets nothing');
    assert.ok(sent.length >= 3, 'emails still go out');
  });

  it('a vendor who uses the same email as the admin address still gets their own alert, and admins do not get the vendor\'s', async () => {
    const s = setup(); const sent = [];
    const same = { ...config, adminEmail: 'vend@x.ng' };
    const notifier = createNotifier({ mailer: { async sendNotification(m) { sent.push(m); } }, config: same, tokens, inbox: s.inbox, now: () => T0 });
    await notifier.notify('new_order', ctx());
    assert.equal((await s.inbox.list(2)).items.length, 1, 'the vendor (user 2) has the alert');
    assert.equal((await s.inbox.list(3)).items.length, 0, 'admin one gets nothing');
    assert.equal((await s.inbox.list(4)).items.length, 0, 'admin two gets nothing');
  });

  it('the rider email has no account and no alert, and the one-tap dispatch link never appears in anyone\'s bell', async () => {
    const { notifier, inbox, model } = build();
    await notifier.notify('accepted', ctx());
    assert.equal((await inbox.list(1)).items[0].kind, 'accepted');
    assert.ok(model.rows.every((r) => !r.link || !r.link.includes('dispatch')));
    assert.ok(model.rows.every((r) => !JSON.stringify(r).includes('rider@logistics.ng')));
  });

  it('an email that fails to send still leaves the alert', async () => {
    const { notifier, inbox } = build({ failMail: true });
    const c = ctx();
    await notifier.notify('new_order', c);
    assert.equal((await inbox.list(2)).items.length, 1);
  });

  it('an alert system that is down never stops the email or the order', async () => {
    const sent = [];
    const realError = console.error; console.error = () => {};
    const bad = { deliverToEmail: async () => { throw new Error('inbox down'); }, deliverToAdmins: async () => { throw new Error('inbox down'); } };
    const notifier = createNotifier({ mailer: { async sendNotification(m) { sent.push(m); } }, config, tokens, inbox: bad, now: () => T0 });
    await notifier.notify('new_order', ctx());
    console.error = realError;
    assert.equal(sent.length, 1, 'the email still goes out');
  });

  it('works unchanged with no inbox at all (older tests and scripts)', async () => {
    const sent = [];
    const notifier = createNotifier({ mailer: { async sendNotification(m) { sent.push(m); } }, config, tokens, now: () => T0 });
    await notifier.notify('new_order', ctx());
    assert.equal(sent.length, 1);
  });

  it('two events at once keep their own kind (no mix-up between simultaneous events)', async () => {
    const { notifier, inbox } = build();
    const a = ctx(); const b = ctx(); b.customer = { email: 'other@x.ng', fullName: 'Other' };
    await Promise.all([notifier.notify('accepted', a), notifier.notify('delivered', b)]);
    assert.equal((await inbox.list(1)).items[0].kind, 'accepted');
    assert.equal((await inbox.list(5)).items[0].kind, 'delivered');
  });
});

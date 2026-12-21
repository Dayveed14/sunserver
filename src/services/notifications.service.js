const KEEP_READ_DAYS = 30;
const KEEP_ANY_DAYS = 90;
const clip = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ''));

// The in-app side of notifications. Two halves:
//   - what the signed-in person does: see their alerts, count the unread ones, mark them read;
//   - what the platform does: deliver() puts an alert in someone's bell (called by the notifier next to each email).
// A failed delivery never blocks an order or a payment, so deliver() swallows and logs its own errors.
export function createNotificationsService({ model, now = () => new Date(), logger = console }) {
  const daysAgo = (d) => new Date(now().getTime() - d * 86400000);

  async function safely(label, fn) {
    try { return await fn(); } catch (err) { logger.error(`[inbox] ${label} failed: ${err.message}`); return null; }
  }
  const shape = ({ kind, title, body, link }) => ({
    kind: clip(kind, 40) || 'info',
    title: clip(title, 160),
    body: clip(body, 400),
    // Only in-site paths are kept, so an alert can never send someone to another website.
    link: typeof link === 'string' && /^\/(?!\/)[^\s]{0,298}$/.test(link) ? link : null,
  });

  return {
    // ---- the signed-in person ----
    async list(userId, { after = 0, before = 0, limit = 20, unread = '0' } = {}) {
      const [items, unreadCount] = await Promise.all([
        model.list(userId, { after, before, limit, unreadOnly: unread === '1' }),
        model.unreadCount(userId),
      ]);
      return { items, unread: unreadCount };
    },
    async markRead(userId, id) {
      const changed = await model.markRead(userId, id, now());
      return { ok: true, changed, unread: await model.unreadCount(userId) };
    },
    async markAllRead(userId) {
      const count = await model.markAllRead(userId, now());
      return { ok: true, changed: count, unread: 0 };
    },

    // ---- the platform ----
    async deliverToUser(userId, payload) {
      if (!userId) return null;
      return safely('deliverToUser', () => model.create({ userId, ...shape(payload) }));
    },
    async deliverToEmail(email, payload) {
      if (!email) return null;
      return safely('deliverToEmail', async () => {
        const userId = await model.userIdByEmail(email);
        if (!userId) { logger.error(`[inbox] no active account for ${email}: the "${payload.kind}" alert was not added to a bell`); return null; }
        return model.create({ userId, ...shape(payload) });
      });
    },
    async deliverToAdmins(payload) {
      return safely('deliverToAdmins', async () => model.createMany(await model.adminIds(), shape(payload)));
    },

    async housekeeping() {
      return model.purge({ readBefore: daysAgo(KEEP_READ_DAYS), anyBefore: daysAgo(KEEP_ANY_DAYS) });
    },

  };
}

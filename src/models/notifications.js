import { query } from '../db/pool.js';

const toNotification = (r) => ({
  id: Number(r.id), kind: r.kind, title: r.title, body: r.body, link: r.link ?? null,
  read: r.read_at != null, createdAt: r.created_at,
});

// SQL only. Every read and change is limited to one user_id, so nobody can see or mark another person's alerts.
export const notificationsModel = {
  async create({ userId, kind, title, body, link }) {
    const res = await query('INSERT INTO notifications (user_id, kind, title, body, link) VALUES (?, ?, ?, ?, ?)', [userId, kind, title, body, link ?? null]);
    return Number(res.insertId);
  },

  // One alert for each of several people (all the admins).
  async createMany(userIds, { kind, title, body, link }) {
    for (const userId of userIds) await this.create({ userId, kind, title, body, link });
    return userIds.length;
  },

  // Newest first. `after` returns only what is newer than an id the page already has; `before` pages backwards.
  async list(userId, { after = 0, before = 0, limit = 20, unreadOnly = false } = {}) {
    const rows = await query(
      `SELECT id, kind, title, body, link, read_at, created_at FROM notifications
        WHERE user_id = ? AND id > ? AND (? = 0 OR id < ?) AND (? = 0 OR read_at IS NULL)
        ORDER BY id DESC LIMIT ${Math.max(1, Math.min(100, Number(limit) || 20))}`,
      [userId, after, before, before, unreadOnly ? 1 : 0]
    );
    return rows.map(toNotification);
  },

  async unreadCount(userId) {
    const rows = await query('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', [userId]);
    return Number(rows[0].n);
  },

  async markRead(userId, id, at) {
    const res = await query('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL', [at, id, userId]);
    return res.affectedRows > 0;
  },

  async markAllRead(userId, at) {
    const res = await query('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [at, userId]);
    return res.affectedRows;
  },

  // Who an email address belongs to (emails are unique across all account types), and who the admins are.
  async userIdByEmail(email) {
    const rows = await query('SELECT id FROM users WHERE email = ? AND status = ? LIMIT 1', [email, 'active']);
    return rows[0] ? Number(rows[0].id) : null;
  },
  async adminIds() {
    const rows = await query("SELECT id FROM users WHERE role = 'admin' AND status = 'active'");
    return rows.map((r) => Number(r.id));
  },

  // Housekeeping: read alerts after `readBefore`, anything at all after `anyBefore`.
  async purge({ readBefore, anyBefore }) {
    const a = await query('DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at < ?', [readBefore]);
    const b = await query('DELETE FROM notifications WHERE created_at < ?', [anyBefore]);
    return a.affectedRows + b.affectedRows;
  },
};

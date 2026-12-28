import { query } from '../db/pool.js';

const parseJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const num = (v) => (v === null || v === undefined ? null : Number(v));

const toRequest = (r) => ({
  id: Number(r.id),
  customerId: Number(r.customer_id),
  vendorId: Number(r.vendor_id),
  assessmentId: num(r.assessment_id),
  kind: r.kind,
  dealId: num(r.deal_id),
  plan: r.plan,
  upfrontPrice: num(r.upfront_price),
  monthlyPrice: num(r.monthly_price),
  summary: parseJson(r.summary_json),
  message: r.message,
  status: r.is_expired ? 'expired' : r.status === 'accepted' && r.order_status && !['pending_payment', 'cancelled'].includes(r.order_status) ? 'paid' : r.status,
  expiresInMinutes: r.status === 'accepted' && r.minutes_left != null ? Math.max(0, Number(r.minutes_left)) : null,
  orderId: num(r.order_id),
  orderRef: r.order_ref ?? null,
  payAttempt: Number(r.pay_attempt ?? 0),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

// Live facts worked out by the database clock (so no time-zone guessing): is the payment link expired, how long is left.
const LIVE = `o.public_ref AS order_ref, o.status AS order_status,
  (q.status = 'accepted' AND q.expires_at < UTC_TIMESTAMP() AND (o.id IS NULL OR o.status = 'pending_payment')) AS is_expired,
  TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), q.expires_at) AS minutes_left`;

export const requestsModel = {
  // The vendor accepts: the customer may now pay. Only a brand-new request can be accepted, once.
  async acceptForVendor(id, vendorId, hours) {
    const res = await query(
      "UPDATE quote_requests SET status = 'accepted', accepted_at = UTC_TIMESTAMP(), expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR) WHERE id = ? AND vendor_id = ? AND status = 'new' AND plan IN ('buy', 'lease', 'eaas', 'rent')",
      [hours, id, vendorId]
    );
    return res.affectedRows > 0;
  },
  async declineForVendor(id, vendorId) {
    const res = await query("UPDATE quote_requests SET status = 'declined' WHERE id = ? AND vendor_id = ? AND status IN ('new', 'contacted', 'accepted') AND order_id IS NULL", [id, vendorId]);
    return res.affectedRows > 0;
  },
  async getForCustomer(id, customerId) {
    const rows = await query(
      `SELECT q.*, v.company_name AS vendor_name, ${LIVE}
       FROM quote_requests q JOIN vendor_profiles v ON v.user_id = q.vendor_id
       LEFT JOIN orders o ON o.id = q.order_id
       WHERE q.id = ? AND q.customer_id = ? LIMIT 1`, [id, customerId]
    );
    return rows[0] ? { ...toRequest(rows[0]), vendorName: rows[0].vendor_name } : null;
  },
  // Links the order made from this request. Only the first link wins, so two taps can never make two orders.
  async attachOrder(id, customerId, orderId) {
    const res = await query('UPDATE quote_requests SET order_id = ? WHERE id = ? AND customer_id = ? AND order_id IS NULL', [orderId, id, customerId]);
    return res.affectedRows > 0;
  },
  // The earlier order was never paid and has expired: let the customer start a fresh one.
  async releaseOrder(id, customerId, orderId) {
    const res = await query('UPDATE quote_requests SET order_id = NULL, pay_attempt = pay_attempt + 1 WHERE id = ? AND customer_id = ? AND order_id = ?', [id, customerId, orderId]);
    return res.affectedRows > 0;
  },
  async create(r) {
    const res = await query(
      `INSERT INTO quote_requests
        (customer_id, vendor_id, assessment_id, kind, deal_id, plan, upfront_price, monthly_price, summary_json, message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        r.customerId, r.vendorId, r.assessmentId ?? null, r.kind, r.dealId ?? null, r.plan,
        r.upfrontPrice ?? null, r.monthlyPrice ?? null, JSON.stringify(r.summary), r.message ?? null,
      ]
    );
    return res.insertId;
  },

  // A customer shouldn't be able to flood a vendor with the same request.
  async findOpenDuplicate({ customerId, vendorId, assessmentId, kind, dealId, plan }) {
    const rows = await query(
      `SELECT id FROM quote_requests
       WHERE customer_id = ? AND vendor_id = ? AND kind = ? AND plan = ?
         AND (assessment_id <=> ?) AND (deal_id <=> ?) AND status IN ('new', 'contacted', 'accepted') LIMIT 1`,
      [customerId, vendorId, kind, plan, assessmentId ?? null, dealId ?? null]
    );
    return rows[0] ? Number(rows[0].id) : null;
  },

  async listForVendor(vendorId) {
    const rows = await query(
      `SELECT q.*, u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
              u.role AS customer_role, b.company_name AS customer_company, ${LIVE}
       FROM quote_requests q
       JOIN users u ON u.id = q.customer_id
       LEFT JOIN business_profiles b ON b.user_id = u.id
       LEFT JOIN orders o ON o.id = q.order_id
       WHERE q.vendor_id = ? ORDER BY q.id DESC LIMIT 200`,
      [vendorId]
    );
    return rows.map((r) => ({
      ...toRequest(r),
      customer: {
        name: r.customer_name,
        email: r.customer_email,
        phone: r.customer_phone,
        role: r.customer_role,
        company: r.customer_company,
      },
    }));
  },

  async listForCustomer(customerId) {
    const rows = await query(
      `SELECT q.*, v.company_name AS vendor_name, ${LIVE}
       FROM quote_requests q JOIN vendor_profiles v ON v.user_id = q.vendor_id
       LEFT JOIN orders o ON o.id = q.order_id
       WHERE q.customer_id = ? ORDER BY q.id DESC LIMIT 200`,
      [customerId]
    );
    return rows.map((r) => ({ ...toRequest(r), vendorName: r.vendor_name }));
  },

  async setStatusForVendor(id, vendorId, status) {
    const res = await query(
      "UPDATE quote_requests SET status = ? WHERE id = ? AND vendor_id = ? AND status <> 'cancelled'",
      [status, id, vendorId]
    );
    return res.affectedRows > 0;
  },

  async cancelForCustomer(id, customerId) {
    const res = await query(
      "UPDATE quote_requests SET status = 'cancelled' WHERE id = ? AND customer_id = ? AND status IN ('new', 'contacted', 'accepted') AND order_id IS NULL",
      [id, customerId]
    );
    return res.affectedRows > 0;
  },

  // Who is on each side of one request, for the emails and in-app alerts about it.
  async findForNotice(id) {
    const rows = await query(
      `SELECT r.id, r.kind, r.plan, r.status, r.upfront_price, r.customer_id, r.vendor_id,
              c.email AS customer_email, c.full_name AS customer_name, u.email AS vendor_email, vp.company_name
         FROM quote_requests r
         JOIN users c ON c.id = r.customer_id
         JOIN users u ON u.id = r.vendor_id
         LEFT JOIN vendor_profiles vp ON vp.user_id = r.vendor_id
        WHERE r.id = ? LIMIT 1`,
      [id]
    );
    const r = rows[0];
    return r ? {
      id: Number(r.id), kind: r.kind, plan: r.plan, status: r.status, upfront: r.upfront_price == null ? null : Number(r.upfront_price),
      customerId: Number(r.customer_id), vendorId: Number(r.vendor_id),
      customer: { email: r.customer_email, fullName: r.customer_name }, vendor: { email: r.vendor_email, companyName: r.company_name ?? r.vendor_email },
    } : null;
  },

  async countNewForVendor(vendorId) {
    const rows = await query("SELECT COUNT(*) AS n FROM quote_requests WHERE vendor_id = ? AND status = 'new'", [vendorId]);
    return Number(rows[0].n);
  },
};

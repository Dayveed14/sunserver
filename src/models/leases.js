import { query, withTransaction } from '../db/pool.js';

const num = (v) => (v == null ? null : Number(v));
const toPlan = (r) => r && ({
  id: Number(r.id), ref: r.public_ref, orderId: Number(r.order_id), requestId: num(r.request_id), customerId: Number(r.customer_id), vendorId: Number(r.vendor_id),
  dealId: num(r.deal_id), title: r.title, status: r.status, cashPrice: Number(r.cash_price), deposit: Number(r.deposit), monthly: Number(r.monthly), months: Number(r.months),
  totalContract: Number(r.total_contract), graceDays: Number(r.grace_days), lateFeePct: Number(r.late_fee_pct), defaultDays: Number(r.default_days), commissionPct: Number(r.commission_pct),
  hasCard: Boolean(r.auth_code), cardLast4: r.card_last4, cardBrand: r.card_brand, termsVersion: r.terms_version, createdAt: r.created_at, activatedAt: r.activated_at,
  completedAt: r.completed_at, defaultedAt: r.defaulted_at,
  kind: r.kind ?? 'lease', heldDeposit: Number(r.held_deposit ?? 0), depositStatus: r.deposit_status ?? 'none', depositRefundedAt: r.deposit_refunded_at ?? null,
  powerCutDays: Number(r.power_cut_days ?? 0), powerStatus: r.power_status ?? 'on', powerChangedAt: r.power_changed_at ?? null, powerOverride: Boolean(Number(r.override_active ?? 0)),
  recoveryAction: r.recovery_action ?? null, recoveryAt: r.recovery_at ?? null, deviceKey: r.device_key ?? null,
  ...(r.customer_name !== undefined ? { customerName: r.customer_name, customerEmail: r.customer_email, customerPhone: r.customer_phone } : {}),
  ...(r.vendor_name !== undefined ? { vendorName: r.vendor_name ?? r.vendor_email, vendorEmail: r.vendor_email } : {}),
});
const toInst = (r) => r && ({
  id: Number(r.id), planId: Number(r.plan_id), seq: Number(r.seq), dueDate: typeof r.due_date === 'string' ? r.due_date.slice(0, 10) : new Date(r.due_date).toISOString().slice(0, 10),
  amount: Number(r.amount), lateFee: Number(r.late_fee), status: r.status, attempts: Number(r.attempts), lastAttemptAt: r.last_attempt_at, remindedAt: r.reminded_at,
  paidAt: r.paid_at, paidAmount: num(r.paid_amount), commission: Number(r.commission),
});
const toPay = (r) => r && ({ id: Number(r.id), planId: Number(r.plan_id), installmentId: Number(r.installment_id), reference: r.reference, amount: Number(r.amount), kind: r.kind, status: r.status, authorizationUrl: r.authorization_url, createdAt: r.created_at });

const PLAN_SELECT = `SELECT p.*, (p.power_override_until IS NOT NULL AND p.power_override_until > UTC_TIMESTAMP()) AS override_active, c.full_name AS customer_name, c.email AS customer_email, c.phone AS customer_phone, v.company_name AS vendor_name, vu.email AS vendor_email
  FROM lease_plans p JOIN users c ON c.id = p.customer_id JOIN users vu ON vu.id = p.vendor_id LEFT JOIN vendor_profiles v ON v.user_id = p.vendor_id`;

// All SQL for lease plans. Every change of state is a compare-and-set UPDATE (WHERE status = the old status), so two
// servers, two taps or a webhook racing a page refresh can never move a plan or an instalment twice.
export const leasesModel = {
  // One plan per deposit order. A repeat call returns the plan that is already there.
  async ensurePlan(p) {
    await query(
      `INSERT IGNORE INTO lease_plans (public_ref, order_id, request_id, customer_id, vendor_id, deal_id, title, cash_price, deposit, monthly, months, total_contract,
         grace_days, late_fee_pct, default_days, commission_pct, terms_version, consent_at, kind, held_deposit, power_cut_days, recovery_action, device_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?)`,
      [p.ref, p.orderId, p.requestId ?? null, p.customerId, p.vendorId, p.dealId ?? null, p.title, p.cashPrice, p.deposit, p.monthly, p.months, p.totalContract,
        p.graceDays, p.lateFeePct, p.defaultDays, p.commissionPct, p.termsVersion ?? null, p.kind ?? 'lease', p.heldDeposit ?? 0, p.powerCutDays ?? 0, p.recoveryAction ?? null, p.deviceKey ?? null]
    );
    return this.findByOrderId(p.orderId);
  },
  async findByOrderId(orderId) { return toPlan((await query(`${PLAN_SELECT} WHERE p.order_id = ? LIMIT 1`, [orderId]))[0]); },
  async findByRef(ref) { return toPlan((await query(`${PLAN_SELECT} WHERE p.public_ref = ? LIMIT 1`, [ref]))[0]); },
  async findById(id) { return toPlan((await query(`${PLAN_SELECT} WHERE p.id = ? LIMIT 1`, [id]))[0]); },
  async listForCustomer(customerId) { return (await query(`${PLAN_SELECT} WHERE p.customer_id = ? AND p.status <> 'pending' ORDER BY p.id DESC LIMIT 100`, [customerId])).map(toPlan); },
  async listForVendor(vendorId) { return (await query(`${PLAN_SELECT} WHERE p.vendor_id = ? AND p.status <> 'pending' ORDER BY p.id DESC LIMIT 200`, [vendorId])).map(toPlan); },
  async listAll(status = null) {
    const rows = status ? await query(`${PLAN_SELECT} WHERE p.status = ? ORDER BY p.id DESC LIMIT 300`, [status]) : await query(`${PLAN_SELECT} WHERE p.status <> 'pending' ORDER BY p.id DESC LIMIT 300`);
    return rows.map(toPlan);
  },
  async authCode(planId) { return (await query('SELECT auth_code FROM lease_plans WHERE id = ?', [planId]))[0]?.auth_code ?? null; },

  // The deposit order was paid: remember the card and wait for delivery.
  async depositPaid(planId, card) {
    const res = await query(
      "UPDATE lease_plans SET status = 'awaiting_delivery', deposit_status = IF(held_deposit > 0, 'held', 'none'), auth_code = ?, card_last4 = ?, card_brand = ? WHERE id = ? AND status = 'pending'",
      [card?.code ?? null, card?.last4 ?? null, card?.brand ?? null, planId]
    );
    return res.affectedRows > 0;
  },
  async setCard(planId, card) {
    await query('UPDATE lease_plans SET auth_code = ?, card_last4 = ?, card_brand = ? WHERE id = ?', [card.code, card.last4 ?? null, card.brand ?? null, planId]);
  },
  // Plans waiting on something outside this module (the deposit order being paid, or the vendor order being delivered).
  async pendingWithPaidOrder() {
    return (await query(`${PLAN_SELECT} JOIN orders o ON o.id = p.order_id WHERE p.status = 'pending' AND o.status = 'paid' LIMIT 200`)).map(toPlan);
  },
  async awaitingDelivery() {
    const rows = await query(
      `SELECT p.id AS plan_id, vo.status AS vo_status, vo.delivered_at, o.status AS order_status
         FROM lease_plans p JOIN orders o ON o.id = p.order_id JOIN vendor_orders vo ON vo.order_id = o.id
        WHERE p.status IN ('pending', 'awaiting_delivery') LIMIT 300`
    );
    return rows.map((r) => ({ planId: Number(r.plan_id), voStatus: r.vo_status, deliveredAt: r.delivered_at, orderStatus: r.order_status }));
  },
  async activate(planId, schedule) {
    return withTransaction(async (conn) => {
      const [res] = await conn.execute("UPDATE lease_plans SET status = 'active', activated_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'awaiting_delivery'", [planId]);
      if (res.affectedRows === 0) return false;
      for (const s of schedule) await conn.execute('INSERT INTO lease_installments (plan_id, seq, due_date, amount) VALUES (?, ?, ?, ?)', [planId, s.seq, s.dueDate, s.amount]);
      return true;
    });
  },
  async cancel(planId) {
    const res = await query("UPDATE lease_plans SET status = 'cancelled', deposit_status = 'none' WHERE id = ? AND status IN ('pending', 'awaiting_delivery')", [planId]);
    return res.affectedRows > 0;
  },
  async markDefaulted(planId) {
    const res = await query("UPDATE lease_plans SET status = 'defaulted', defaulted_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'active'", [planId]);
    return res.affectedRows > 0;
  },
  async reinstate(planId) {
    const res = await query("UPDATE lease_plans SET status = 'active', defaulted_at = NULL WHERE id = ? AND status = 'defaulted'", [planId]);
    return res.affectedRows > 0;
  },
  async completeIfPaidUp(planId) {
    const res = await query(
      `UPDATE lease_plans SET status = 'completed', completed_at = UTC_TIMESTAMP()
        WHERE id = ? AND status IN ('active', 'defaulted') AND NOT EXISTS (SELECT 1 FROM lease_installments i WHERE i.plan_id = lease_plans.id AND i.status <> 'paid')`,
      [planId]
    );
    return res.affectedRows > 0;
  },

  // ---- energy as a service and rent: power, recovery and the held deposit ----
  async setPower(planId, to, expected) {
    const res = await query('UPDATE lease_plans SET power_status = ?, power_changed_at = UTC_TIMESTAMP() WHERE id = ? AND power_status = ?', [to, planId, expected]);
    return res.affectedRows > 0;
  },
  // The admin restores power by hand: it stays on, and is not cut again automatically, for `hours`.
  async overridePowerOn(planId, hours) {
    await query("UPDATE lease_plans SET power_status = 'on', power_changed_at = UTC_TIMESTAMP(), power_override_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR) WHERE id = ?", [hours, planId]);
  },
  async markRecovery(planId) {
    const res = await query('UPDATE lease_plans SET recovery_at = UTC_TIMESTAMP() WHERE id = ? AND recovery_at IS NULL', [planId]);
    return res.affectedRows > 0;
  },
  async clearRecovery(planId) { await query('UPDATE lease_plans SET recovery_at = NULL WHERE id = ?', [planId]); },
  async setRecoveryAction(planId, action) { await query('UPDATE lease_plans SET recovery_action = ? WHERE id = ? AND kind <> \'lease\'', [action, planId]); },
  // Finished and paid up: the held deposit is now owed back, and the supply is certainly on.
  async releaseDeposit(planId) {
    await query("UPDATE lease_plans SET power_status = 'on' WHERE id = ? AND power_status = 'off'", [planId]);
    const res = await query("UPDATE lease_plans SET deposit_status = 'refund_due' WHERE id = ? AND deposit_status = 'held'", [planId]);
    return res.affectedRows > 0;
  },
  async markDepositRefunded(planId) {
    const res = await query("UPDATE lease_plans SET deposit_status = 'refunded', deposit_refunded_at = UTC_TIMESTAMP() WHERE id = ? AND deposit_status = 'refund_due'", [planId]);
    return res.affectedRows > 0;
  },
  // What a supplier's meter or switch asks: should this customer have power right now?
  async deviceState(ref) {
    const r = (await query('SELECT public_ref, device_key, power_status, status, kind FROM lease_plans WHERE public_ref = ? AND kind <> \'lease\' LIMIT 1', [ref]))[0];
    return r ? { ref: r.public_ref, deviceKey: r.device_key, power: r.power_status, status: r.status } : null;
  },

  async installments(planId) { return (await query('SELECT * FROM lease_installments WHERE plan_id = ? ORDER BY seq', [planId])).map(toInst); },
  async installment(id) { return toInst((await query('SELECT * FROM lease_installments WHERE id = ?', [id]))[0]); },
  // Unpaid instalments of running plans that are due soon or already late: the work list for the daily run.
  async workList(horizonDate) {
    const rows = await query(
      `SELECT i.* FROM lease_installments i JOIN lease_plans p ON p.id = i.plan_id
        WHERE p.status IN ('active', 'defaulted') AND i.status IN ('due', 'charging') AND i.due_date <= ? ORDER BY i.due_date, i.id LIMIT 500`,
      [horizonDate]
    );
    return rows.map(toInst);
  },
  // Only one worker can take an instalment for charging, and only if nobody has tried since we looked.
  async claimCharge(id, expectedAttempts) {
    const res = await query(
      "UPDATE lease_installments SET status = 'charging', attempts = attempts + 1, last_attempt_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'due' AND attempts = ? AND (last_attempt_at IS NULL OR DATE(last_attempt_at) < UTC_DATE())",
      [id, expectedAttempts]
    );
    return res.affectedRows > 0;
  },
  async releaseCharge(id) { await query("UPDATE lease_installments SET status = 'due' WHERE id = ? AND status = 'charging'", [id]); },
  async minutesSinceAttempt(id) { return num((await query('SELECT TIMESTAMPDIFF(MINUTE, last_attempt_at, UTC_TIMESTAMP()) AS m FROM lease_installments WHERE id = ?', [id]))[0]?.m); },
  async markPaid(id, { paidAmount, commission }) {
    const res = await query(
      "UPDATE lease_installments SET status = 'paid', paid_at = UTC_TIMESTAMP(), paid_amount = ?, commission = ? WHERE id = ? AND status IN ('due', 'charging')",
      [paidAmount, commission, id]
    );
    return res.affectedRows > 0;
  },
  async applyLateFee(id, fee) {
    const res = await query("UPDATE lease_installments SET late_fee = ?, late_fee_at = UTC_TIMESTAMP() WHERE id = ? AND status IN ('due', 'charging') AND late_fee = 0", [fee, id]);
    return res.affectedRows > 0;
  },
  async markReminded(id) {
    const res = await query('UPDATE lease_installments SET reminded_at = UTC_TIMESTAMP() WHERE id = ? AND reminded_at IS NULL', [id]);
    return res.affectedRows > 0;
  },

  async addPayment(p) {
    try {
      const res = await query('INSERT INTO lease_payments (plan_id, installment_id, reference, amount, kind, authorization_url) VALUES (?, ?, ?, ?, ?, ?)', [p.planId, p.installmentId, p.reference, p.amount, p.kind, p.authorizationUrl ?? null]);
      return Number(res.insertId);
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return null;
      throw err;
    }
  },
  async findPayment(reference) { return toPay((await query('SELECT * FROM lease_payments WHERE reference = ?', [String(reference)]))[0]); },
  async latestPayment(installmentId) { return toPay((await query("SELECT * FROM lease_payments WHERE installment_id = ? ORDER BY id DESC LIMIT 1", [installmentId]))[0]); },
  async openManualPayment(installmentId) { return toPay((await query("SELECT * FROM lease_payments WHERE installment_id = ? AND kind = 'manual' AND status = 'initiated' AND authorization_url IS NOT NULL ORDER BY id DESC LIMIT 1", [installmentId]))[0]); },
  async setPaymentUrl(id, url) { await query('UPDATE lease_payments SET authorization_url = ? WHERE id = ?', [url, id]); },
  async setPaymentStatus(id, status, note = null) {
    const res = await query("UPDATE lease_payments SET status = ?, paid_at = IF(? = 'success', UTC_TIMESTAMP(), paid_at), note = COALESCE(?, note) WHERE id = ? AND status = 'initiated'", [status, status, note, id]);
    return res.affectedRows > 0;
  },

  async addEvent(planId, type, note = null) { await query('INSERT INTO lease_events (plan_id, type, note) VALUES (?, ?, ?)', [planId, type, note]); },
  async events(planId) { return (await query('SELECT type, note, created_at FROM lease_events WHERE plan_id = ? ORDER BY id', [planId])).map((r) => ({ type: r.type, note: r.note, at: r.created_at })); },
  async today() { return (await query('SELECT DATE_FORMAT(UTC_DATE(), "%Y-%m-%d") AS d'))[0].d; },
};

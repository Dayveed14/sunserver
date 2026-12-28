import crypto from 'node:crypto';
import { HttpError } from '../lib/httpError.js';
import { leaseOptions } from '../utils/lease.js';
import { EAAS_RULES, priceDealEaas } from '../utils/eaas.js';
import { ASSUMPTIONS } from '../utils/pricing.js';
import { attemptDue, addDays, buildSchedule, daysBetween, lateFee, maxAttempts, standing } from '../utils/leaseSchedule.js';

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code = (n) => Array.from(crypto.randomBytes(n), (b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
const bad = (c, m, status = 400, details = null) => new HttpError(status, c, m, details);
const STALE_MINUTES = 10;
const REMIND_DAYS = 3;
const KINDS = ['lease', 'eaas', 'rent'];
const PREFIX = { lease: 'LS', eaas: 'ES', rent: 'RT' };
// Shared sites (a plaza, market or estate) are disconnected if they do not pay; a company's equipment is collected.
const SHARED_SITES = ['plaza', 'market', 'estate', 'building'];
const recoveryActionFor = (segment) => (SHARED_SITES.includes(String(segment ?? '').toLowerCase()) ? 'disconnect' : 'collect');

// Monthly lease plans: the customer pays a deposit (an ordinary order), the platform keeps the card they paid with, and
// charges each monthly instalment to it. Every state change goes through a compare-and-set in the model, so a double tap,
// two servers or a webhook racing a page refresh can never charge, credit, fine or complete anything twice.
export function createLeaseService({ leasesModel, ordersModel, dealsModel, paystack, notifier, rules, config, logger = console }) {
  const SWITCH = { lease: 'leaseEnabled', eaas: 'eaasEnabled', rent: 'rentEnabled' };
  const enabled = (kind = 'lease') => Number(rules[SWITCH[kind]]) === 1;

  const normAuth = (a) => (a?.code ? a : a?.authorization_code ? { code: a.authorization_code, reusable: a.reusable === true, last4: a.last4 ?? null, brand: a.brand ?? a.card_type ?? null } : null);
  const safeNotify = async (type, ctx) => { if (notifier) { try { await notifier.notify(type, ctx); } catch (err) { logger.error(`[lease] ${type} notice failed: ${err.message}`); } } };

  // ---------- what a lease costs, worked out again from the deal when the customer pays ----------

  async function termsFor(dealId, months, kind = 'lease', site = {}) {
    const deal = await dealsModel.findActive(dealId, { requireVerified: config.requireVerified });
    if (!deal) throw bad('NOT_A_MATCH', 'That deal is no longer available.', 409);
    if ((kind === 'eaas' || kind === 'rent') && deal.vendorRole !== 'solar_company') throw bad('NOT_A_MATCH', 'Only solar companies offer rent and Energy as a service.', 409);
    if (kind === 'eaas') {
      // The supplier owns the equipment. Today: the installation fee if it is paid up front, plus a refundable deposit.
      let e = null;
      if (deal.eaasTerms) {
        const p = priceDealEaas(deal, { segment: site.segment ?? 'home', kwhPerMonth: site.kwhPerMonth ?? null });
        e = { upfront: p.installation.payAtInstall, held: p.deposit, monthly: p.monthly, months: p.tenorMonths };
      } else if (deal.eaasMonthly != null && deal.eaasMonths != null) {
        e = { upfront: 0, held: Math.round(EAAS_RULES.depositMonths * deal.eaasMonthly), monthly: deal.eaasMonthly, months: deal.eaasMonths };
      }
      if (!e || e.upfront + e.held <= 0) throw bad('NOT_A_MATCH', 'Energy as a service is not offered on this deal any more.', 409);
      return { deal, plan: { kind, deposit: e.upfront + e.held, heldDeposit: e.held, monthly: e.monthly, months: e.months, cashPrice: deal.buyPrice ?? 0, totalContract: e.upfront + e.held + e.monthly * e.months, commissionPct: EAAS_RULES.platformFeePct, label: 'energy service' } };
    }
    if (kind === 'rent') {
      if (deal.rentMonthly == null) throw bad('NOT_A_MATCH', 'Rent is not offered on this deal any more.', 409);
      const r = ASSUMPTIONS.financing.rent;
      const held = Math.round(r.depositMonths * deal.rentMonthly);
      if (held <= 0) throw bad('NOT_A_MATCH', 'Rent is not offered on this deal any more.', 409);
      return { deal, plan: { kind, deposit: held, heldDeposit: held, monthly: deal.rentMonthly, months: r.termMonths, cashPrice: deal.buyPrice ?? 0, totalContract: held + deal.rentMonthly * r.termMonths, commissionPct: rules.rentCommissionPct, label: 'rental' } };
    }
    let plan = null;
    if (deal.leaseTerms && deal.buyPrice != null) {
      const o = leaseOptions(deal.buyPrice, deal.leaseTerms).find((x) => x.months === months);
      if (o) plan = { deposit: o.deposit, monthly: o.monthly, months: o.months, cashPrice: deal.buyPrice };
    } else if (deal.leaseMonthly != null && deal.leaseMonths === months) {
      plan = { deposit: deal.leaseDeposit ?? 0, monthly: deal.leaseMonthly, months, cashPrice: deal.buyPrice ?? (deal.leaseDeposit ?? 0) + deal.leaseMonthly * months };
    }
    if (!plan || plan.deposit <= 0) throw bad('NOT_A_MATCH', 'That payment plan is not offered on this deal any more.', 409);
    return { deal, plan: { ...plan, kind: 'lease', heldDeposit: 0, totalContract: plan.deposit + plan.monthly * plan.months, commissionPct: rules.leaseCommissionPct, label: 'lease' } };
  }

  // Called by checkout when the deposit order is created. The same order always gives back the same plan.
  async function ensurePlan({ order, request, deal, plan, vendorId, termsVersion }) {
    const kind = plan.kind ?? 'lease';
    const contract = kind !== 'lease'; // supplier-owned equipment: supply control and a short recovery window
    return leasesModel.ensurePlan({
      ref: `${PREFIX[kind]}-${code(8)}`, orderId: order.id, requestId: request?.id ?? null, customerId: order.customerId, vendorId, dealId: deal.id, title: deal.title,
      cashPrice: plan.cashPrice, deposit: plan.deposit, monthly: plan.monthly, months: plan.months, totalContract: plan.totalContract,
      graceDays: contract ? rules.contractRecoveryDays : rules.leaseGraceDays, lateFeePct: rules.leaseLateFeePct,
      defaultDays: contract ? rules.contractRecoveryDays : rules.leaseDefaultDays, commissionPct: plan.commissionPct ?? rules.leaseCommissionPct, termsVersion,
      kind, heldDeposit: plan.heldDeposit ?? 0,
      powerCutDays: contract ? rules.contractPowerCutDays : 0,
      recoveryAction: contract ? recoveryActionFor(request?.summary?.needs?.segment) : null,
      deviceKey: contract ? code(24) : null,
    });
  }

  // ---------- deposit paid: keep the card ----------

  async function afterOrderPaid(orderId) {
    const plan = await leasesModel.findByOrderId(orderId);
    if (!plan || plan.status !== 'pending') return false;
    const pay = await ordersModel.latestPayment(orderId);
    if (!pay || pay.status !== 'success') return false;
    let auth = null;
    try { auth = normAuth((await paystack.verify(pay.reference)).authorization); } catch (err) { logger.error(`[lease] could not read the card for ${plan.ref}: ${err.message}`); return false; }
    const won = await leasesModel.depositPaid(plan.id, auth?.reusable ? auth : null);
    if (!won) return false;
    await leasesModel.addEvent(plan.id, 'deposit_paid', auth?.reusable ? `card ${auth.brand ?? ''} ${auth.last4 ?? ''}`.trim() : 'no reusable card: monthly payments by link');
    await safeNotify('lease_started', { plan: await leasesModel.findById(plan.id) });
    return true;
  }

  // ---------- the daily work ----------

  async function reconcileDeposits() {
    for (const p of await leasesModel.pendingWithPaidOrder()) await afterOrderPaid(p.orderId);
  }

  // Delivered -> the schedule starts. Refused or expired -> the plan is cancelled (the order flow refunds the deposit).
  async function syncDelivery() {
    for (const r of await leasesModel.awaitingDelivery()) {
      if (['delivered', 'completed'].includes(r.voStatus) && r.deliveredAt) {
        const plan = await leasesModel.findById(r.planId);
        if (plan.status !== 'awaiting_delivery') continue;
        const schedule = buildSchedule({ deliveredAt: r.deliveredAt, months: plan.months, monthly: plan.monthly, firstDueDays: rules.leaseFirstDueDays });
        if (await leasesModel.activate(plan.id, schedule)) {
          await leasesModel.addEvent(plan.id, 'activated', `first payment ${schedule[0].dueDate}`);
          await safeNotify('lease_active', { plan: await leasesModel.findById(plan.id), installments: await leasesModel.installments(plan.id) });
        }
      } else if (['rejected', 'cancelled'].includes(r.voStatus) || r.orderStatus === 'cancelled') {
        if (await leasesModel.cancel(r.planId)) await leasesModel.addEvent(r.planId, 'cancelled', `order ${r.voStatus}`);
      }
    }
  }

  async function chargeInstallment(plan, inst) {
    const authCode = await leasesModel.authCode(plan.id);
    if (!authCode || !(await leasesModel.claimCharge(inst.id, inst.attempts))) return;
    const attempt = inst.attempts + 1;
    const amount = inst.amount + inst.lateFee;
    const reference = `LP-${plan.ref}-${inst.seq}-A${attempt}`;
    if ((await leasesModel.addPayment({ planId: plan.id, installmentId: inst.id, reference, amount, kind: 'auto' })) === null) return;
    let r;
    try {
      r = await paystack.chargeAuthorization({ email: plan.customerEmail, amountKobo: amount * 100, reference, authorizationCode: authCode, metadata: { plan: plan.ref, installment: inst.seq } });
    } catch (err) {
      logger.error(`[lease] charge ${reference} did not answer: ${err.message}`); // it may have gone through: the stale check will ask Paystack
      return;
    }
    if (r.status === 'success') return settle({ reference, status: 'success', amountKobo: r.amountKobo ?? amount * 100, currency: r.currency ?? 'NGN' });
    if (r.status === 'failed') return settle({ reference, status: 'failed', note: r.message });
    // anything else (pending, ongoing): stay 'charging'; a webhook or the stale check settles it
  }

  // A charge that was started but never heard back about: ask Paystack what happened.
  async function resolveStale(plan, inst) {
    const mins = await leasesModel.minutesSinceAttempt(inst.id);
    if (mins == null || mins < STALE_MINUTES) return;
    const pay = await leasesModel.latestPayment(inst.id);
    if (!pay || pay.status !== 'initiated') { await leasesModel.releaseCharge(inst.id); return; }
    let v;
    try { v = await paystack.verify(pay.reference); } catch { return; }
    if (v.status === 'success') await settle({ reference: pay.reference, status: 'success', amountKobo: v.amountKobo ?? null, currency: v.currency ?? null });
    else await settle({ reference: pay.reference, status: 'failed', note: `Paystack says ${v.status}` });
  }

  // ---------- supply control and recovery (energy as a service and rent) ----------

  // The supplier's meter or switch asks for the supply state; this is where "no payment, no light" is decided.
  async function cutPower(planId) {
    const plan = await leasesModel.findById(planId);
    if (!plan || plan.powerCutDays <= 0 || plan.powerOverride || !['active', 'defaulted'].includes(plan.status)) return;
    if (plan.powerStatus === 'on' && (await leasesModel.setPower(plan.id, 'off', 'on'))) {
      await leasesModel.addEvent(plan.id, 'power_off', 'payment missed');
      await safeNotify('contract_power_off', { plan: await leasesModel.findById(plan.id) });
    }
  }
  async function restorePowerIfClear(planId) {
    const plan = await leasesModel.findById(planId);
    if (!plan || plan.powerCutDays <= 0 || plan.powerStatus !== 'off') return;
    const today = await leasesModel.today();
    const rows = await leasesModel.installments(plan.id);
    if (rows.some((r) => r.status !== 'paid' && daysBetween(r.dueDate, today) >= plan.powerCutDays)) return;
    if (await leasesModel.setPower(plan.id, 'on', 'off')) {
      await leasesModel.addEvent(plan.id, 'power_on', 'payment received');
      await safeNotify('contract_power_on', { plan: await leasesModel.findById(plan.id) });
    }
  }

  async function runCollections() {
    const today = await leasesModel.today();
    const plans = new Map();
    const planOf = async (id) => { if (!plans.has(id)) plans.set(id, await leasesModel.findById(id)); return plans.get(id); };
    for (let inst of await leasesModel.workList(addDays(today, REMIND_DAYS))) {
      let plan = await planOf(inst.planId);
      const late = daysBetween(inst.dueDate, today);
      if (inst.status === 'charging') { await resolveStale(plan, inst); continue; }
      if (late < 0) { // coming up: one reminder
        if (!inst.remindedAt && (await leasesModel.markReminded(inst.id))) await safeNotify('lease_reminder', { plan, installment: inst });
        continue;
      }
      const st = standing({ dueDate: inst.dueDate, today, graceDays: plan.graceDays, defaultDays: plan.defaultDays });
      if ((st === 'late_fee' || st === 'default') && inst.lateFee === 0) {
        const fee = lateFee(inst.amount, plan.lateFeePct);
        if (fee > 0 && (await leasesModel.applyLateFee(inst.id, fee))) {
          inst = { ...inst, lateFee: fee };
          await leasesModel.addEvent(plan.id, 'late_fee', `payment ${inst.seq}: ${fee}`);
          await safeNotify('lease_late_fee', { plan, installment: inst });
        }
      }
      if (st === 'default' && plan.status === 'active' && (await leasesModel.markDefaulted(plan.id))) {
        await leasesModel.addEvent(plan.id, 'default', `payment ${inst.seq} is ${late} days overdue`);
        plan = await leasesModel.findById(plan.id); plans.set(plan.id, plan);
        if (plan.kind !== 'lease' && (await leasesModel.markRecovery(plan.id))) {
          await leasesModel.addEvent(plan.id, 'recovery_due', plan.recoveryAction === 'disconnect' ? 'disconnect the supply' : 'collect the equipment');
          await safeNotify('contract_recovery', { plan: await leasesModel.findById(plan.id), installment: inst });
        } else {
          await safeNotify('lease_default', { plan, installment: inst });
        }
      }
      if (attemptDue({ attempts: inst.attempts, dueDate: inst.dueDate, today })) await chargeInstallment(plan, inst);
      else if (!plan.hasCard && !inst.remindedAt && late >= 0 && (await leasesModel.markReminded(inst.id))) await safeNotify('lease_reminder', { plan, installment: inst });
      // No payment by the day after the due date: the supply goes off (unless the charge just went through).
      if (plan.powerCutDays > 0 && late >= plan.powerCutDays && (await leasesModel.installment(inst.id)).status !== 'paid') await cutPower(plan.id);
    }
  }

  // ---------- money in ----------

  // Settles one payment reference (a card charge, or a payment link). Safe to call any number of times.
  async function settle({ reference, status, amountKobo = null, currency = null, authorization = null, note = null }) {
    const payment = await leasesModel.findPayment(reference);
    if (!payment) return { settled: false, ignored: 'unknown_reference' };
    if (payment.status === 'success') return { settled: true, replay: true };
    const inst = await leasesModel.installment(payment.installmentId);
    const plan = await leasesModel.findById(payment.planId);

    if (status !== 'success') {
      if (status === 'failed' && (await leasesModel.setPaymentStatus(payment.id, 'failed', note))) {
        await leasesModel.releaseCharge(inst.id);
        await leasesModel.addEvent(plan.id, 'charge_failed', `payment ${inst.seq}: ${note ?? 'declined'}`);
        const fresh = await leasesModel.installment(inst.id);
        await safeNotify('lease_charge_failed', { plan, installment: fresh, willRetry: payment.kind === 'auto' && fresh.attempts < maxAttempts });
      }
      return { settled: false, status };
    }
    if ((amountKobo != null && amountKobo !== payment.amount * 100) || (currency != null && currency !== 'NGN') || payment.amount < inst.amount) {
      await leasesModel.addEvent(plan.id, 'payment_mismatch', `${reference}: paid ${amountKobo} ${currency}`);
      await safeNotify('lease_problem', { plan, reference, reason: `The amount paid does not match what was asked (paid ${amountKobo} ${currency}, expected ${payment.amount * 100} kobo NGN). The payment was NOT credited.` });
      return { settled: false, mismatch: true };
    }
    if (!(await leasesModel.setPaymentStatus(payment.id, 'success'))) return { settled: true, replay: true };
    const commission = Math.round(inst.amount * plan.commissionPct);
    if (!(await leasesModel.markPaid(inst.id, { paidAmount: payment.amount, commission }))) {
      await leasesModel.addEvent(plan.id, 'duplicate_payment', reference);
      await safeNotify('lease_problem', { plan, reference, reason: `A payment of ${payment.amount} arrived for payment ${inst.seq} of ${plan.ref}, which was already paid. Refund the duplicate.` });
      return { settled: false, refundNeeded: true };
    }
    const auth = normAuth(authorization);
    if (payment.kind === 'manual' && auth?.reusable) await leasesModel.setCard(plan.id, auth); // paying by link with a new card replaces the saved one
    await leasesModel.addEvent(plan.id, 'paid', `payment ${inst.seq}: ${payment.amount} (${payment.kind})`);
    const rows = await leasesModel.installments(plan.id);
    const remaining = rows.filter((r) => r.status !== 'paid').length;
    const fresh = await leasesModel.findById(plan.id);
    await safeNotify('lease_paid', { plan: fresh, installment: rows.find((r) => r.id === inst.id), remaining });
    if (await leasesModel.completeIfPaidUp(plan.id)) {
      await leasesModel.addEvent(plan.id, 'completed');
      await safeNotify('lease_completed', { plan: await leasesModel.findById(plan.id) });
      if (plan.kind !== 'lease' && (await leasesModel.releaseDeposit(plan.id))) {
        await leasesModel.addEvent(plan.id, 'deposit_refund_due', `${plan.heldDeposit}`);
        await safeNotify('contract_deposit_due', { plan: await leasesModel.findById(plan.id) });
      }
    } else if (fresh.status === 'defaulted') {
      const today = await leasesModel.today();
      if (!rows.some((r) => r.status !== 'paid' && daysBetween(r.dueDate, today) > plan.defaultDays)) {
        if (await leasesModel.reinstate(plan.id)) { await leasesModel.clearRecovery(plan.id); await leasesModel.addEvent(plan.id, 'reinstated', 'overdue payments cleared'); }
      }
    }
    if (plan.kind !== 'lease') await restorePowerIfClear(plan.id);
    return { settled: true };
  }

  const view = (plan, rows, today) => {
    const unpaid = rows.filter((r) => r.status !== 'paid');
    const paid = rows.filter((r) => r.status === 'paid');
    const collected = plan.deposit + paid.reduce((s, r) => s + (r.paidAmount ?? r.amount), 0);
    // A late fee that was actually paid belongs to the platform, not to the vendor.
    const lateCollected = paid.reduce((s, r) => s + Math.max(0, Math.min(r.lateFee, (r.paidAmount ?? r.amount) - r.amount)), 0);
    const commission = Math.round((plan.deposit - plan.heldDeposit) * plan.commissionPct) + paid.reduce((s, r) => s + r.commission, 0) + lateCollected;
    const lateSum = unpaid.reduce((s, r) => s + r.lateFee, 0);
    const overdue = unpaid.filter((r) => daysBetween(r.dueDate, today) > 0);
    return {
      ref: plan.ref, title: plan.title, status: plan.status, vendorName: plan.vendorName, customerName: plan.customerName, customerEmail: plan.customerEmail, customerPhone: plan.customerPhone,
      cashPrice: plan.cashPrice, deposit: plan.deposit, monthly: plan.monthly, months: plan.months, totalContract: plan.totalContract,
      card: plan.hasCard ? { brand: plan.cardBrand, last4: plan.cardLast4 } : null,
      terms: { graceDays: plan.graceDays, lateFeePct: plan.lateFeePct, defaultDays: plan.defaultDays },
      createdAt: plan.createdAt, activatedAt: plan.activatedAt, completedAt: plan.completedAt, defaultedAt: plan.defaultedAt,
      paidCount: paid.length, remainingCount: unpaid.length, collected, stillToPay: Math.max(0, plan.totalContract - (collected - lateCollected) + lateSum), // a late fee that was paid is not progress on the contract
      // The held deposit is neither the vendor's nor ours: it goes back to the customer when the contract is paid up.
      vendorNet: collected - commission - plan.heldDeposit, platformFee: commission,
      kind: plan.kind, heldDeposit: plan.heldDeposit, depositStatus: plan.depositStatus, upfront: plan.deposit - plan.heldDeposit,
      power: plan.powerCutDays > 0 ? { status: plan.powerStatus, cutDays: plan.powerCutDays, override: plan.powerOverride, changedAt: plan.powerChangedAt } : null,
      recovery: plan.kind !== 'lease' ? { action: plan.recoveryAction, at: plan.recoveryAt } : null,
      deviceKey: plan.deviceKey,
      overdueAmount: overdue.reduce((s, r) => s + r.amount + r.lateFee, 0), overdueCount: overdue.length,
      next: unpaid[0] ? { id: unpaid[0].id, seq: unpaid[0].seq, dueDate: unpaid[0].dueDate, amount: unpaid[0].amount + unpaid[0].lateFee } : null,
      installments: rows.map((r) => ({ id: r.id, seq: r.seq, dueDate: r.dueDate, amount: r.amount, lateFee: r.lateFee, status: r.status === 'charging' ? 'due' : r.status, paidAt: r.paidAt, paidAmount: r.paidAmount, standing: r.status === 'paid' ? 'paid' : standing({ dueDate: r.dueDate, today, graceDays: plan.graceDays, defaultDays: plan.defaultDays }) })),
    };
  };
  const withRows = async (plans) => { const today = await leasesModel.today(); return Promise.all(plans.map(async (p) => view(p, await leasesModel.installments(p.id), today))); };
  const mine = async (user, ref) => {
    const plan = await leasesModel.findByRef(ref);
    if (!plan || plan.customerId !== user.id || plan.status === 'pending') throw new HttpError(404, 'NOT_FOUND', 'Lease plan not found.');
    return plan;
  };

  return {
    enabled,
    termsFor,
    ensurePlan,
    afterOrderPaid,
    isLeaseOrder: async (orderId) => Boolean(await leasesModel.findByOrderId(orderId)),
    settle,
    normAuth,

    async housekeeping() {
      await reconcileDeposits();
      await syncDelivery();
      await runCollections();
    },

    async myPlans(user) { return { plans: (await withRows(await leasesModel.listForCustomer(user.id))).map(({ deviceKey, ...p }) => p) }; },
    async myPlan(user, ref) {
      const plan = await mine(user, ref);
      const [{ deviceKey, ...v }] = await withRows([plan]); // the supplier's device secret is never shown to the customer
      return { plan: v, events: await leasesModel.events(plan.id) };
    },
    async vendorPlans(vendorId) { return { plans: (await withRows(await leasesModel.listForVendor(vendorId))).map(({ card, ...p }) => p) }; },
    async adminPlans(status) { return { plans: await withRows(await leasesModel.listAll(status || null)) }; },

    // ---- the admin's hands-on actions ----
    async adminRestorePower(ref, hours = 48) {
      const plan = await leasesModel.findByRef(ref);
      if (!plan || plan.powerCutDays <= 0) throw new HttpError(404, 'NOT_FOUND', 'Plan not found.');
      await leasesModel.overridePowerOn(plan.id, hours);
      await leasesModel.addEvent(plan.id, 'power_override', `restored by the admin for ${hours} hours`);
      await safeNotify('contract_power_on', { plan: await leasesModel.findById(plan.id) });
      return { ok: true };
    },
    async adminSetRecoveryAction(ref, action) {
      const plan = await leasesModel.findByRef(ref);
      if (!plan || plan.kind === 'lease') throw new HttpError(404, 'NOT_FOUND', 'Plan not found.');
      await leasesModel.setRecoveryAction(plan.id, action);
      await leasesModel.addEvent(plan.id, 'recovery_action', action);
      return { ok: true };
    },
    async adminDepositRefunded(ref) {
      const plan = await leasesModel.findByRef(ref);
      if (!plan) throw new HttpError(404, 'NOT_FOUND', 'Plan not found.');
      if (!(await leasesModel.markDepositRefunded(plan.id))) throw bad('NOT_PAYABLE', 'No deposit is waiting to be refunded on this plan.', 409);
      await leasesModel.addEvent(plan.id, 'deposit_refunded', `${plan.heldDeposit}`);
      await safeNotify('contract_deposit_refunded', { plan: await leasesModel.findById(plan.id) });
      return { ok: true };
    },

    // The supplier's meter or switch asks whether to supply power. Anyone without the plan's secret key is told nothing.
    async deviceStatus(ref, key) {
      const d = await leasesModel.deviceState(String(ref ?? ''));
      const a = Buffer.from(String(key ?? '')); const b = Buffer.from(d?.deviceKey ?? '');
      if (!d || !d.deviceKey || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
      return { ref: d.ref, power: d.power, checkedAt: new Date().toISOString() };
    },

    // "Pay now": a payment link for one instalment (the card payment failed, or the customer wants to use another card).
    async payNow(user, ref, installmentId) {
      const plan = await mine(user, ref);
      if (!['active', 'defaulted'].includes(plan.status)) throw bad('NOT_PAYABLE', 'This plan has nothing to pay right now.', 409);
      const inst = await leasesModel.installment(installmentId);
      if (!inst || inst.planId !== plan.id) throw new HttpError(404, 'NOT_FOUND', 'Payment not found.');
      if (inst.status === 'paid') throw bad('ALREADY_PAID', 'This payment has already been made.', 409);
      if (inst.status === 'charging' && (await leasesModel.minutesSinceAttempt(inst.id)) < STALE_MINUTES) throw bad('IN_PROGRESS', 'We are taking this payment from your card right now. Please check again in a few minutes.', 409);
      const amount = inst.amount + inst.lateFee;
      const open = await leasesModel.openManualPayment(inst.id);
      if (open && open.amount === amount) return { reference: open.reference, authorizationUrl: open.authorizationUrl };
      const reference = `LP-${plan.ref}-${inst.seq}-M${code(6)}`;
      const id = await leasesModel.addPayment({ planId: plan.id, installmentId: inst.id, reference, amount, kind: 'manual' });
      try {
        const init = await paystack.initialize({ email: user.email, amountKobo: amount * 100, reference, callbackUrl: config.leaseCallbackUrl, metadata: { plan: plan.ref, installment: inst.seq }, mockPath: '/leases/mock', cardOnly: true });
        await leasesModel.setPaymentUrl(id, init.authorizationUrl);
        return { reference, authorizationUrl: init.authorizationUrl };
      } catch (err) {
        await leasesModel.setPaymentStatus(id, 'failed', 'could not start');
        logger.error(`[lease] could not start payment: ${err.message}`);
        throw bad('PAYMENT_UNAVAILABLE', 'We could not start the payment. Please try again in a moment.', 502);
      }
    },

    async verifyAndSettle(user, reference) {
      const payment = await leasesModel.findPayment(reference);
      const plan = payment ? await leasesModel.findById(payment.planId) : null;
      if (!plan || plan.customerId !== user.id) throw new HttpError(404, 'NOT_FOUND', 'Payment not found.');
      if (payment.status === 'success') return { status: 'paid', planRef: plan.ref };
      let v;
      try { v = await paystack.verify(reference); } catch { throw bad('PAYMENT_UNAVAILABLE', 'We could not confirm the payment yet. If you were charged, it will update shortly.', 502); }
      const r = await settle({ reference, status: v.status, amountKobo: v.amountKobo ?? null, currency: v.currency ?? null, authorization: v.authorization });
      return { status: r.settled ? 'paid' : v.status === 'failed' ? 'failed' : 'pending', planRef: plan.ref };
    },
    async mockPay(user, reference) {
      if (!paystack.mock) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
      const payment = await leasesModel.findPayment(reference);
      const plan = payment ? await leasesModel.findById(payment.planId) : null;
      if (!plan || plan.customerId !== user.id) throw new HttpError(404, 'NOT_FOUND', 'Payment not found.');
      paystack.markMockPaid(reference);
      return this.verifyAndSettle(user, reference);
    },
    async handleWebhook(event, data) {
      if (event === 'charge.success') return settle({ reference: data.reference, status: data.status === 'success' ? 'success' : data.status, amountKobo: data.amount, currency: data.currency, authorization: data.authorization });
      if (event === 'charge.failed') return settle({ reference: data.reference, status: 'failed', note: data.gateway_response });
      return { ignored: true };
    },
  };
}

import { eaasOffered } from '../config/launch.js';
import { HttpError } from '../lib/httpError.js';
import { allInOneOptions, cheapestSystem, evaluateBudget, EXTRAS_INFO } from '../utils/budget.js';
import { isCore } from '../utils/productCategories.js';
import {
  isSystemDeal,
  EXTRA_CATEGORIES,
  PLANS,
  dealFit,
  dealSpecs,
  diyOptions,
  limits,
  matchDeals,
  planOffer,
  quoteDiy,
  requirementFromResult,
} from '../utils/matching.js';

const bad = (code, message, details) => new HttpError(400, code, message, details);

// A vendor is visible to customers unless rejected (or unless approval is required and they are not verified yet).
const vendorVisible = (requireVerified) => (x) =>
  (requireVerified ? x.vendorVerification === 'verified' : x.vendorVerification !== 'rejected') && x.vendorSubscriptionOk !== false;

// What a customer is allowed to see about a product or deal. No internal fields.
export const publicProduct = (p) => ({
  id: p.id,
  category: p.category,
  name: p.name,
  brand: p.brand,
  rating: p.rating,
  systemVoltage: p.systemVoltage,
  batteryType: p.batteryType,
  includesController: p.includesController,
  price: p.price,
  inStock: p.inStock,
  warrantyYears: p.warrantyYears,
  description: p.description,
  imageUrl: p.imageUrl ?? null,
  gallery: p.gallery ?? [],
  vendor: { id: p.vendorId, name: p.vendorName, verified: p.vendorVerified, state: p.vendorState ?? null },
});

export const publicDeal = (deal) => ({
  id: deal.id,
  title: deal.title,
  description: deal.description,
  imageUrl: deal.imageUrl ?? null,
  gallery: deal.gallery ?? [],
  vendor: { id: deal.vendorId, name: deal.vendorName, verified: deal.vendorVerified, state: deal.vendorState ?? null },
  installationIncluded: deal.installationIncluded,
  warrantyYears: deal.warrantyYears,
  items: deal.items.map((i) => ({
    productId: i.productId, name: i.name, brand: i.brand, category: i.category,
    rating: i.rating, systemVoltage: i.systemVoltage, qty: i.qty,
  })),
  extras: (deal.extras ?? []).map((x) => ({ name: x.name, qty: x.qty })),
  isSystem: isSystemDeal(deal.items),
});

const CORE = ['panel', 'inverter', 'battery'];

// Energy as a service needs a business account, and (for a field audit) enough daily energy use to be worth a vendor's capital.
const eaasOfferedFor = (role, input) => eaasOffered(role) && input?.eaasAllowed !== false;

export function createOffersService({ productsModel, dealsModel, requestsModel, assessmentsModel, config, notifier = null, rules = null }) {
  // The admin can switch lease and rent plans off (Pricing & rules). Tests and old callers pass no rules: everything is on.
  const planOn = (p) => !rules || (p === 'lease' ? Number(rules.leaseEnabled) === 1 : p === 'rent' ? Number(rules.rentEnabled) === 1 : p === 'eaas' ? Number(rules.eaasEnabled) === 1 : true);
  // Tell the vendor (email + bell) that a request arrived. Never lets a notification problem undo the request.
  const tellVendor = async (id, type = 'request_new') => {
    if (!notifier || !requestsModel.findForNotice) return;
    try { const request = await requestsModel.findForNotice(id); if (request) await notifier.notify(type, { request }); } catch (err) { console.error(`[offers] ${type} notice failed: ${err.message}`); }
  };
  const visible = vendorVisible(config.requireVerified);
  const verifiedOpt = { requireVerified: config.requireVerified };

  async function loadAssessment(userId, assessmentId) {
    const row = await assessmentsModel.findForUser(assessmentId, userId);
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'Assessment not found.');
    const result = row.result_json;
    return {
      row,
      result,
      requirement: requirementFromResult(result),
      baseline: {
        monthlyCost: result.current.monthlyCost,
        monthlyMaintenance: result.solar.monthlyMaintenance,
        segment: result.segment,
        kwhPerMonth: result.usage.kwhPerMonth,
      },
    };
  }

  async function quoteDiyFor(userId, assessmentId, items) {
    const { requirement } = await loadAssessment(userId, assessmentId);
    const found = await productsModel.findManyByIds(items.map((i) => i.productId));
    const byId = new Map(found.filter(visible).map((p) => [p.id, p]));
    const quote = quoteDiy(requirement, items, byId);

    const vendors = new Map();
    for (const line of quote.lines) {
      const v = vendors.get(line.vendorId) ?? { vendorId: line.vendorId, vendorName: line.vendorName, subtotal: 0 };
      v.subtotal += line.lineTotal;
      vendors.set(line.vendorId, v);
    }
    return { ...quote, vendors: [...vendors.values()] };
  }

  return {
    async getOffers(userId, assessmentId, plan, role) {
      if (!PLANS.includes(plan)) throw bad('VALIDATION_ERROR', 'Choose buy, lease, rent or energy as a service.');
      if (!planOn(plan)) throw bad('NOT_AVAILABLE', 'That payment plan is not available right now.');
      const { row, result, requirement, baseline } = await loadAssessment(userId, assessmentId);
      const eaasOk = eaasOfferedFor(role, row.input_json);
      if (plan === 'eaas' && !eaasOk) throw bad('NOT_AVAILABLE', eaasOffered(role) ? 'Energy as a service is offered from a larger daily energy use than this site has.' : 'Energy as a service is offered to business accounts only.');
      const deals = (await dealsModel.listActive(verifiedOpt)).filter(visible);
      const budget = Number.isFinite(row.input_json?.budget) && row.input_json.budget > 0 ? row.input_json.budget : null;

      const counts = {};
      for (const p of PLANS) if (planOn(p) && (p !== 'eaas' || eaasOk)) counts[p] = matchDeals(requirement, deals, p, baseline).length;
      const matches = matchDeals(requirement, deals, plan, baseline);

      const out = {
        plan,
        requirement,
        limits: limits(requirement),
        estimate: result.options[plan], // our own indicative figure from the assessment, for comparison
        currentMonthlyCost: baseline.monthlyCost,
        dealCounts: counts,
        deals: matches.map((m) => ({ ...publicDeal(m.deal), specs: m.specs, fit: m.fit, offer: m.offer })),
      };

      // Parts-by-parts is only meaningful when buying outright.
      let system = null;
      let allInOne = null;
      if (plan === 'buy') {
        const all = (await productsModel.listBuyable({ ...verifiedOpt, categories: [...CORE, ...EXTRA_CATEGORIES, 'kit', 'portable_power'] })).filter(visible);
        const products = all.filter((p) => isCore(p.category));
        const opts = diyOptions(requirement, products);
        out.diy = {
          panels: opts.panels.map((o) => ({ ...publicProduct(o.product), qty: o.qty })),
          inverters: opts.inverters.map((o) => ({ ...publicProduct(o.product), qty: o.qty })),
          batteries: opts.batteries.map((o) => ({ ...publicProduct(o.product), qtyByVoltage: o.qtyByVoltage })),
        };
        // The rest of a complete system: wiring, mounting, protection and (for plain inverters) a charge controller.
        out.extras = EXTRA_CATEGORIES.map((category) => ({
          category, ...EXTRAS_INFO[category],
          products: all.filter((p) => p.category === category).sort((a, b) => a.price - b.price).slice(0, 12).map(publicProduct),
        })).filter((g) => g.products.length > 0 || g.category !== 'controller');
        system = cheapestSystem(requirement, all);
        allInOne = allInOneOptions(requirement, all);
        const mapAio = (list) => list.map((o) => ({ ...publicProduct(o.product), coveragePct: o.coverage, fit: o.fit }));
        out.allInOne = { kits: mapAio(allInOne.kits), portable: mapAio(allInOne.portable), peakKva: requirement.inverterKva };
        out.cheapestSystem = system && {
          total: system.total, coreTotal: system.coreTotal, extrasTotal: system.extrasTotal, estimatedExtras: system.estimatedExtras,
          missingExtras: system.missingExtras, lines: system.lines.map((l) => ({ category: l.category, name: l.product.name, qty: l.qty, price: l.product.price })),
          extras: system.extras.map((e) => ({ category: e.category, name: e.product.name, qty: e.qty, price: e.product.price })),
        };
      }
      const otherPlans = [];
      for (const other of PLANS) {
        if (other === plan || !planOn(other) || (other === 'eaas' && !eaasOk)) continue;
        const best = matchDeals(requirement, deals, other, baseline)[0];
        if (best) otherPlans.push({ plan: other, upfront: best.offer.upfront ?? 0, monthly: best.offer.monthly, dealTitle: best.deal.title });
      }
      out.budget = evaluateBudget({ budget, plan, deals: matches, system, allInOne, otherPlans, result });
      return out;
    },

    quoteDiy: quoteDiyFor,

    async createRequests(userId, assessmentId, body, role) {
      const { row, result, requirement, baseline } = await loadAssessment(userId, assessmentId);
      if (!planOn(body.plan)) throw bad('NOT_AVAILABLE', 'That payment plan is not available right now.');
      if (body.plan === 'eaas' && !eaasOfferedFor(role, row.input_json)) throw bad('NOT_AVAILABLE', 'Energy as a service is not offered for this assessment.');
      const needs = {
        segment: result.segment,
        discoName: result.disco.name,
        kwhPerDay: result.usage.kwhPerDay,
        connectedKw: result.usage.connectedKw,
        supplyBand: result.supplyBand,
        requirement,
      };

      if (body.kind === 'deal') {
        const deal = await dealsModel.findActive(body.dealId, verifiedOpt);
        if (!deal || !visible(deal)) throw new HttpError(404, 'NOT_FOUND', 'That deal is no longer available.');
        const specs = dealSpecs(deal.items);
        const offer = planOffer(deal, body.plan, baseline, { months: body.months });
        if (body.plan === 'lease' && body.months && offer && offer.termMonths !== body.months) {
          throw bad('VALIDATION_ERROR', 'That payment plan is not offered on this deal.');
        }
        if (!dealFit(requirement, specs) || !offer) {
          throw bad('NOT_A_MATCH', 'That deal does not fit this assessment or plan any more.');
        }
        const dup = await requestsModel.findOpenDuplicate({
          customerId: userId, vendorId: deal.vendorId, assessmentId, kind: 'deal', dealId: deal.id, plan: body.plan,
        });
        if (dup) throw new HttpError(409, 'ALREADY_REQUESTED', 'You already asked this vendor about this deal.');

        const id = await requestsModel.create({
          customerId: userId,
          vendorId: deal.vendorId,
          assessmentId,
          kind: 'deal',
          dealId: deal.id,
          plan: body.plan,
          upfrontPrice: offer.upfront,
          monthlyPrice: offer.monthly,
          message: body.message,
          summary: { needs, deal: { ...publicDeal(deal), specs }, offer },
        });
        await tellVendor(id);
        return { requests: [{ id, vendorName: deal.vendorName, status: 'new' }] };
      }

      // DIY: price it again on the server, then send each vendor only their own parts.
      const quote = await quoteDiyFor(userId, assessmentId, body.items);
      if (!quote.valid) throw bad('INVALID_SELECTION', quote.errors[0].message, { errors: quote.errors });

      for (const v of quote.vendors) {
        const dup = await requestsModel.findOpenDuplicate({
          customerId: userId, vendorId: v.vendorId, assessmentId, kind: 'diy', dealId: null, plan: 'buy',
        });
        if (dup) throw new HttpError(409, 'ALREADY_REQUESTED', `You already sent ${v.vendorName} a request for this system.`);
      }

      const created = [];
      for (const v of quote.vendors) {
        const lines = quote.lines.filter((l) => l.vendorId === v.vendorId);
        const id = await requestsModel.create({
          customerId: userId,
          vendorId: v.vendorId,
          assessmentId,
          kind: 'diy',
          dealId: null,
          plan: 'buy',
          upfrontPrice: v.subtotal,
          monthlyPrice: null,
          message: body.message,
          summary: {
            needs,
            lines,
            subtotal: v.subtotal,
            wholeSystem: { totals: quote.totals, subtotal: quote.subtotal, otherVendors: quote.vendors.filter((o) => o.vendorId !== v.vendorId).map((o) => o.vendorName) },
          },
        });
        created.push({ id, vendorName: v.vendorName, status: 'new' });
        await tellVendor(id);
      }
      return { requests: created };
    },

    listMine: (userId) => requestsModel.listForCustomer(userId),

    async cancel(userId, id) {
      if (!(await requestsModel.cancelForCustomer(id, userId))) {
        throw new HttpError(404, 'NOT_FOUND', 'Request not found, or it can no longer be cancelled.');
      }
      await tellVendor(id, 'request_cancelled');
    },
  };
}

import { HttpError } from '../lib/httpError.js';
import { CORE_CATEGORIES, isCategory } from '../utils/productCategories.js';
import { SLA_RULES, estimateDelivery } from '../utils/sla.js';
import { DELIVERY_RULES, vehicleFor } from '../utils/delivery.js';
import { findArea, stateName } from '../utils/areas.js';
import { leaseOptions } from '../utils/lease.js';
import { dealSpecs, isSystemDeal, plansOffered } from '../utils/matching.js';
import { publicDeal, publicProduct } from './offers.service.js';


// The public shop. Customers only see vendors in the state they are shopping for: there is no interstate delivery.
export function createShopService({ productsModel, dealsModel, feesService, config, sla = SLA_RULES, deliveryRules = DELIVERY_RULES, now = () => new Date(), rules = null }) {
  const shown = (d) => plansOffered(d).filter((p) => p !== 'eaas' && (!rules || (p === 'lease' ? Number(rules.leaseEnabled) === 1 : p === 'rent' ? Number(rules.rentEnabled) === 1 : true)));
  const opt = { requireVerified: config.requireVerified };

  const needState = (state) => {
    if (state !== 'lagos' && state !== 'abuja') throw new HttpError(400, 'VALIDATION_ERROR', 'Choose Lagos or Abuja to see what is available.');
    return state;
  };

  // What the shopper sees about a vendor: where they are (area only, never the street) and the way there.
  async function withDelivery(vendor, base, dest, loads = []) {
    const vendorArea = findArea(vendor.state, vendor.areaId);
    const out = { ...base, vendor: { ...base.vendor, stateName: stateName(vendor.state), areaName: vendorArea?.name ?? null } };
    if (!dest) return { ...out, delivery: null };
    const target = findArea(dest.state, dest.areaId);
    if (!target) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose an area to see delivery details.');
    if (vendor.state !== dest.state) {
      return { ...out, delivery: { available: false, reason: `${base.vendor.name} is in ${stateName(vendor.state)} and does not deliver to ${stateName(dest.state)}.` } };
    }
    const { fees, unreachable } = await feesService.quote([{ vendorId: vendor.vendorId, state: vendor.state, areaId: vendor.areaId, vehicle: vehicleFor(loads, deliveryRules).vehicle }], dest);
    if (unreachable.length) return { ...out, delivery: { available: false, reason: 'This vendor cannot deliver to that area.' } };
    const f = fees.get(vendor.vendorId);
    const eta = estimateDelivery({ placedAt: now(), distanceKm: f.distanceKm, zone: f.zone, lines: 1 }, sla);
    return {
      ...out,
      delivery: {
        available: true,
        distanceKm: Math.round(f.distanceKm),
        fee: f.fee,
        vehicle: f.vehicle,
        toArea: target.name,
        promisedBy: eta.promisedBy,
        afterHours: eta.afterHours,
      },
    };
  }

  const vendorOf = (x) => ({ vendorId: x.vendorId, state: x.vendorState, areaId: x.vendorArea });
  const hasLocation = (x) => Boolean(x.vendorState && x.vendorArea);

  return {
    async listProducts({ state, category, q }) {
      needState(state);
      // "more" means every product that is not a panel, inverter or battery.
      if (category && category !== 'more' && !isCategory(category)) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Choose a valid product category.');
      }
      const products = await productsModel.listPublic({
        ...opt,
        state,
        category: category && category !== 'more' ? category : undefined,
        excludeCategories: category === 'more' ? CORE_CATEGORIES : undefined,
        search: q ?? '',
        limit: 100,
      });
      return { state, stateName: stateName(state), products: products.filter(hasLocation).map((p) => ({ ...publicProduct(p), vendor: { ...publicProduct(p).vendor, areaName: findArea(p.vendorState, p.vendorArea)?.name ?? null } })) };
    },

    async listDeals({ state }) {
      needState(state);
      const deals = await dealsModel.listActive({ ...opt, state });
      const usable = deals.filter((d) => hasLocation(d) && d.vendorVerification !== 'rejected' && !d.items.some((i) => i.productStatus === 'archived'));
      return {
        state,
        stateName: stateName(state),
        deals: usable.map((d) => ({
          ...publicDeal(d), specs: dealSpecs(d.items), plans: shown(d), buyPrice: d.buyPrice,
          vendor: { ...publicDeal(d).vendor, areaName: findArea(d.vendorState, d.vendorArea)?.name ?? null },
        })),
      };
    },

    // "What can I get for my budget?": deals first, then a few single items, or an honest note when the budget is too small.
    async budgetPicks({ state, budget }) {
      needState(state);
      const amount = Math.round(Number(budget));
      if (!Number.isFinite(amount) || amount < 1000 || amount > 2_000_000_000) throw new HttpError(400, 'VALIDATION_ERROR', 'Enter a budget in naira.');
      const area = (x) => ({ ...x, vendor: { ...x.vendor, areaName: findArea(x.vendorState, x.vendorArea)?.name ?? null } });

      const allDeals = (await dealsModel.listActive({ ...opt, state }))
        .filter((d) => hasLocation(d) && d.buyPrice != null && !d.items.some((i) => i.productStatus === 'archived'));
      const fitting = allDeals.filter((d) => d.buyPrice <= amount).sort((a, b) => b.buyPrice - a.buyPrice).slice(0, 3);
      const deals = fitting.map((d) => area({ ...publicDeal(d), specs: dealSpecs(d.items), buyPrice: d.buyPrice, vendorState: d.vendorState, vendorArea: d.vendorArea }));

      const products = (await productsModel.listPublic({ ...opt, state, limit: 1000 })).filter((p) => hasLocation(p) && p.inStock && p.price > 0);
      // Two or three useful things that fit together inside the budget, one of each kind, most useful first.
      const ORDER = ['kit', 'portable_power', 'inverter', 'battery', 'panel', 'lighting', 'controller', 'generator', 'pump', 'streetlight'];
      const picks = [];
      let left = amount;
      for (const category of ORDER) {
        if (picks.length === 3) break;
        const slotsLeft = 3 - picks.length;
        const cap = Math.min(left, Math.ceil((left / slotsLeft) * 1.5));
        const best = products.filter((p) => p.category === category && p.price <= cap).sort((a, b) => b.price - a.price)[0];
        if (best) { picks.push(best); left -= best.price; }
      }
      const items = picks.map((p) => area({ ...publicProduct(p), vendorState: p.vendorState, vendorArea: p.vendorArea }));

      const cheapestSystem = allDeals.filter((d) => isSystemDeal(d.items)).sort((a, b) => a.buyPrice - b.buyPrice)[0] ?? null;
      const systemFits = deals.some((d) => d.isSystem);
      const cheapestAny = [...allDeals.map((d) => ({ kind: 'deal', name: d.title, price: d.buyPrice })), ...products.map((p) => ({ kind: 'product', name: p.name, price: p.price }))].sort((a, b) => a.price - b.price)[0] ?? null;
      return {
        state, stateName: stateName(state), budget: amount,
        deals, items, itemsTotal: items.reduce((s, i) => s + i.price, 0),
        // The red note: no complete system fits, so say how far off the nearest one is.
        systemTooSmall: !systemFits,
        closestSystem: !systemFits && cheapestSystem ? { title: cheapestSystem.title, price: cheapestSystem.buyPrice, shortfall: cheapestSystem.buyPrice - amount, dealId: cheapestSystem.id } : null,
        nothingFits: deals.length === 0 && items.length === 0,
        closest: deals.length === 0 && items.length === 0 && cheapestAny ? { ...cheapestAny, shortfall: cheapestAny.price - amount } : null,
      };
    },

    async productPage(id, dest) {
      const p = await productsModel.findPublic(id, opt);
      if (!p || !hasLocation(p)) throw new HttpError(404, 'NOT_FOUND', 'Product not found.');
      return withDelivery(vendorOf(p), { product: publicProduct(p), vendor: publicProduct(p).vendor }, dest, [{ category: p.category, qty: 1 }]).then(({ product, vendor, delivery }) => ({ product: { ...product, vendor }, delivery }));
    },

    async dealPage(id, dest) {
      const d = await dealsModel.findActive(id, opt);
      if (!d || !hasLocation(d) || d.items.some((i) => i.productStatus === 'archived')) throw new HttpError(404, 'NOT_FOUND', 'Deal not found.');
      const pub = publicDeal(d);
      const lease = d.buyPrice != null && d.leaseTerms && shown(d).includes('lease') ? leaseOptions(d.buyPrice, d.leaseTerms) : null;
      const r = await withDelivery(vendorOf(d), { deal: pub, vendor: pub.vendor }, dest, d.items.map((i) => ({ category: i.category, qty: i.qty })));
      return { deal: { ...pub, vendor: r.vendor, specs: dealSpecs(d.items), plans: shown(d), buyPrice: d.buyPrice, lease }, delivery: r.delivery };
    },
  };
}

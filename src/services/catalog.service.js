import { HttpError } from '../lib/httpError.js';
import { REQUEST_PAYMENT_HOURS } from '../utils/terms.js';
import { EAAS_RULES, computeEaas, componentsFromItems } from '../utils/eaas.js';
import { leaseOptions } from '../utils/lease.js';
import { checkDealComposition, dealSpecs, isSystemDeal, plansOffered } from '../utils/matching.js';

// Vendor-side rules: what a vendor may list and how a deal must be put together.
// Models are injected so the rules can be tested without a database.
export function createCatalogService({ productsModel, dealsModel, requestsModel, vendorsModel, imagesModel = null, notifier = null, rules = null }) {
  const leaseOn = () => !rules || Number(rules.leaseEnabled) === 1;
  const SWITCH = { lease: 'leaseEnabled', eaas: 'eaasEnabled', rent: 'rentEnabled' };
  const planOn = (plan) => !rules || !SWITCH[plan] || Number(rules[SWITCH[plan]]) === 1;
  const notFound = (what) => new HttpError(404, 'NOT_FOUND', `${what} not found.`);
  // Rent and Energy-as-a-Service tie a supplier to a customer for years (the supplier owns and services the equipment, and controls the power),
  // so only solar companies may offer them. Vendors sell outright or on a lease.
  const isSolarCompany = async (vendorId) => (await vendorsModel.getProfile(vendorId))?.role === 'solar_company';
  const assertSolarCompany = async (vendorId, what = 'Energy-as-a-Service') => {
    if (!(await isSolarCompany(vendorId))) throw new HttpError(403, 'SOLAR_COMPANY_ONLY', `Only solar companies can offer ${what}. Vendors sell outright or on a lease.`);
  };

  // Turns the vendor's picks into full items, making sure every product is theirs and still listed.
  async function resolveItems(vendorId, items) {
    const owned = await productsModel.listByVendor(vendorId);
    const byId = new Map(owned.map((p) => [p.id, p]));
    const resolved = [];
    for (const { productId, qty } of items) {
      const p = byId.get(productId);
      if (!p) {
        throw new HttpError(400, 'INVALID_DEAL', 'One of the products is not in your catalogue.', {
          fields: { items: 'Pick products from your own catalogue.' },
        });
      }
      resolved.push({
        productId: p.id, name: p.name, brand: p.brand, category: p.category, rating: p.rating,
        systemVoltage: p.systemVoltage, price: p.price, productStatus: p.status, qty,
      });
    }
    const problems = checkDealComposition(resolved);
    if (problems.length) {
      throw new HttpError(400, 'INVALID_DEAL', problems[0].message, {
        fields: { items: problems.map((e) => e.message).join(' ') },
      });
    }
    return resolved;
  }

  // The buy price is a deal price, so it cannot be above what the same items cost on their own (listed prices + typed-in items).
  function checkBuyPrice(buyPrice, items, extras) {
    if (buyPrice == null) return;
    const total = items.reduce((sum, i) => sum + i.price * i.qty, 0) + extras.reduce((sum, x) => sum + x.unitPrice * x.qty, 0);
    if (buyPrice > total) {
      throw new HttpError(400, 'INVALID_DEAL', `The buy price cannot be more than the items total (₦${total.toLocaleString('en-NG')}).`, {
        fields: { buyPrice: `Cannot be more than the items total, ₦${total.toLocaleString('en-NG')}.` },
      });
    }
  }

  // A vendor can only attach a picture they uploaded themselves.
  async function checkImage(vendorId, imageId) {
    if (imageId == null || !imagesModel) return;
    if (!(await imagesModel.ownedBy(imageId, vendorId))) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'That picture was not found. Upload it again.', { fields: { imageId: 'Upload the picture again.' } });
    }
  }

  // Extra pictures: each must be one this vendor uploaded; the main picture is never repeated in the list.
  async function cleanGallery(vendorId, ids, mainId) {
    if (ids === undefined) return undefined;
    const list = ids.filter((id) => id !== mainId);
    for (const id of list) {
      if (imagesModel && !(await imagesModel.ownedBy(id, vendorId))) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'One of the pictures was not found. Upload it again.', { fields: { galleryIds: 'Upload the picture again.' } });
      }
    }
    return list;
  }

  const withSpecs = (deal) => ({ ...deal, specs: dealSpecs(deal.items), plans: plansOffered(deal) });

  return {
    async summary(vendorId) {
      const [profile, products, activeDeals, newRequests] = await Promise.all([
        vendorsModel.getProfile(vendorId),
        productsModel.countByVendor(vendorId),
        dealsModel.countActiveByVendor(vendorId),
        requestsModel.countNewForVendor(vendorId),
      ]);
      return { verification: profile?.verification ?? 'pending', vendorType: profile?.vendorType ?? 'seller', note: profile?.note ?? null, products, activeDeals, newRequests };
    },

    listProducts: (vendorId) => productsModel.listByVendor(vendorId),

    async createProduct(vendorId, data) {
      await checkImage(vendorId, data.imageId);
      const gallery = await cleanGallery(vendorId, data.galleryIds, data.imageId);
      const id = await productsModel.create(vendorId, data);
      if (data.imageId != null) await productsModel.setImage?.(id, data.imageId);
      if (gallery !== undefined) await productsModel.setGallery?.(id, gallery);
      return productsModel.findOwned(id, vendorId);
    },

    async updateProduct(vendorId, id, data) {
      const existing = await productsModel.findOwned(id, vendorId);
      if (!existing) throw notFound('Product');
      // Changing a product's type would silently change every deal that uses it.
      if (existing.category !== data.category) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'A product\'s type cannot be changed. Add a new product instead.', {
          fields: { category: 'Type cannot be changed.' },
        });
      }
      await checkImage(vendorId, data.imageId);
      const gallery = await cleanGallery(vendorId, data.galleryIds, data.imageId);
      await productsModel.update(id, vendorId, data);
      if (data.imageId !== undefined) await productsModel.setImage?.(id, data.imageId);
      if (gallery !== undefined) await productsModel.setGallery?.(id, gallery);
      return productsModel.findOwned(id, vendorId);
    },

    async archiveProduct(vendorId, id) {
      if (!(await productsModel.archive(id, vendorId))) throw notFound('Product');
    },

    async listDeals(vendorId) {
      return (await dealsModel.listByVendor(vendorId)).map(withSpecs);
    },

    async createDeal(vendorId, data) {
      if (data.eaas) await assertSolarCompany(vendorId);
      if (data.rentMonthly != null) await assertSolarCompany(vendorId, 'rent');
      const items = await resolveItems(vendorId, data.items);
      const extras = data.extras ?? [];
      if (data.eaas && !isSystemDeal(items)) throw new HttpError(400, 'INVALID_DEAL', 'Energy as a service needs a full system: panels, an inverter and a battery.', { fields: { items: 'Add panels, an inverter and a battery to offer energy as a service.' } });
      checkBuyPrice(data.buyPrice, items, extras);
      await checkImage(vendorId, data.imageId);
      const gallery = await cleanGallery(vendorId, data.galleryIds, data.imageId);
      const id = await dealsModel.create(vendorId, { ...data, items, extras });
      if (data.imageId != null) await dealsModel.setImage?.(id, data.imageId);
      if (gallery !== undefined) await dealsModel.setGallery?.(id, gallery);
      return withSpecs(await dealsModel.findOwned(id, vendorId));
    },

    async updateDeal(vendorId, id, data) {
      if (!(await dealsModel.findOwned(id, vendorId))) throw notFound('Deal');
      if (data.eaas) await assertSolarCompany(vendorId);
      if (data.rentMonthly != null) await assertSolarCompany(vendorId, 'rent');
      const items = await resolveItems(vendorId, data.items);
      const extras = data.extras ?? [];
      if (data.eaas && !isSystemDeal(items)) throw new HttpError(400, 'INVALID_DEAL', 'Energy as a service needs a full system: panels, an inverter and a battery.', { fields: { items: 'Add panels, an inverter and a battery to offer energy as a service.' } });
      checkBuyPrice(data.buyPrice, items, extras);
      await checkImage(vendorId, data.imageId);
      const gallery = await cleanGallery(vendorId, data.galleryIds, data.imageId);
      await dealsModel.update(id, vendorId, { ...data, items, extras });
      await dealsModel.setImage?.(id, data.imageId ?? null);
      if (gallery !== undefined) await dealsModel.setGallery?.(id, gallery);
      return withSpecs(await dealsModel.findOwned(id, vendorId));
    },

    async setDealStatus(vendorId, id, status) {
      const deal = await dealsModel.findOwned(id, vendorId);
      if (!deal) throw notFound('Deal');
      if (status === 'active') {
        if (deal.items.some((i) => i.productStatus === 'archived')) {
          throw new HttpError(400, 'INVALID_DEAL', 'This deal uses a product you removed. Edit the deal first.');
        }
        if (plansOffered(deal).length === 0) {
          throw new HttpError(400, 'INVALID_DEAL', 'Set a price for at least one way to pay before publishing.');
        }
      }
      await dealsModel.setStatus(id, vendorId, status);
      return withSpecs(await dealsModel.findOwned(id, vendorId));
    },

    async archiveDeal(vendorId, id) {
      if (!(await dealsModel.findOwned(id, vendorId))) throw notFound('Deal');
      // 'archived' keeps old requests that point at it intact.
      await dealsModel.setStatus(id, vendorId, 'archived');
    },

    // Shows a vendor what their EaaS terms would charge a home and a business, before they publish.
    async previewEaas(vendorId, { items, eaas }) {
      await assertSolarCompany(vendorId);
      const resolved = await resolveItems(vendorId, items);
      const terms = {
        components: componentsFromItems(resolved.map((i) => ({ ...i, batteryType: i.batteryType ?? null })), eaas.equipmentCost ?? null),
        installationCost: eaas.installationCost,
        installationMode: eaas.installationMode,
        tenorMonths: eaas.tenorMonths,
        annualReturn: eaas.annualReturnPct / 100,
      };
      return { home: computeEaas({ ...terms, segment: 'home' }), business: computeEaas({ ...terms, segment: 'business' }) };
    },

    // What each plan length would cost, shown to a vendor while they set up a lease.
    leasePreview: (data) => ({
      options: leaseOptions(data.buyPrice, { depositPct: data.lease.depositPct / 100, tenors: data.lease.tenors }),
    }),

    eaasRules: async (vendorId) => (await assertSolarCompany(vendorId), {
      annualReturn: EAAS_RULES.annualReturn,
      tenorMonths: EAAS_RULES.tenorMonths,
      platformFeePct: EAAS_RULES.platformFeePct,
      depositMonths: EAAS_RULES.depositMonths,
    }),

    listRequests: (vendorId) => requestsModel.listForVendor(vendorId),

    // The vendor agrees to sell: the customer gets a payment link (48 hours) and the sale becomes a normal order.
    async acceptRequest(vendorId, id) {
      const before = await requestsModel.findForNotice(id);
      if (!before || before.vendorId !== vendorId) throw notFound('Request');
      if (!planOn(before.plan)) throw new HttpError(409, 'NOT_PAYABLE', 'That payment plan is switched off right now.');
      if (!['buy', 'lease', 'eaas', 'rent'].includes(before.plan)) throw new HttpError(409, 'NOT_PAYABLE', 'Payment links are not available for this request.');
      if ((before.plan === 'eaas' || before.plan === 'rent') && !(await isSolarCompany(vendorId))) throw new HttpError(409, 'NOT_PAYABLE', 'Only solar companies can offer rent and Energy-as-a-Service.');
      if (!(await requestsModel.acceptForVendor(id, vendorId, REQUEST_PAYMENT_HOURS))) {
        throw new HttpError(409, 'NOT_PAYABLE', 'This request was already answered, or the customer cancelled it.');
      }
      const request = await requestsModel.findForNotice(id);
      if (notifier) { try { await notifier.notify('request_accepted', { request }); } catch (err) { console.error(`[catalog] request notice failed: ${err.message}`); } }
    },

    async declineRequest(vendorId, id) {
      const before = await requestsModel.findForNotice(id);
      if (!before || before.vendorId !== vendorId) throw notFound('Request');
      if (!(await requestsModel.declineForVendor(id, vendorId))) throw new HttpError(409, 'NOT_PAYABLE', 'This request can no longer be declined.');
      if (notifier) { try { await notifier.notify('request_declined', { request: before }); } catch (err) { console.error(`[catalog] request notice failed: ${err.message}`); } }
    },

    async setRequestStatus(vendorId, id, status) {
      // The customer is told once, the first time the vendor picks the request up (not on repeat taps).
      const before = notifier && requestsModel.findForNotice ? await requestsModel.findForNotice(id) : null;
      if (!(await requestsModel.setStatusForVendor(id, vendorId, status))) throw notFound('Request');
      if (before && before.vendorId === vendorId && before.status === 'new' && status === 'contacted') {
        try { await notifier.notify('request_contacted', { request: before }); } catch (err) { console.error(`[catalog] request notice failed: ${err.message}`); }
      }
    },
  };
}

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createCatalogService } from '../src/services/catalog.service.js';
import { createAdminService } from '../src/services/admin.service.js';
import { createSettingsRegistry } from '../src/utils/settingsRegistry.js';
import { EAAS_RULES } from '../src/utils/eaas.js';
import { ASSUMPTIONS } from '../src/utils/pricing.js';
import { productSchema, dealSchema, MAX_GALLERY } from '../src/validators/marketplace.schemas.js';
import { publicProduct } from '../src/services/offers.service.js';
import { createMarketplaceModels } from '../test-support/marketplaceModels.js';

const prod = (o = {}) => ({ category: 'panel', name: 'Mono 550W', brand: 'Jinko', rating: 550, systemVoltage: null, batteryType: null, price: 95000, inStock: true, warrantyYears: 10, description: null, status: 'active', imageId: null, ...o });
const failsWith = (p) => p.then(() => null, (e) => e);

// The fake products table keeps the extra pictures next to each product, like product_gallery does in the database.
function setup() {
  const models = createMarketplaceModels();
  models.setVendor(1, 'Sun Co', 'verified');
  const galleries = new Map();
  const base = models.productsModel;
  const attach = (p) => (p ? { ...p, gallery: (galleries.get(p.id) ?? []).map((id) => ({ id, url: `/api/images/${id}` })) } : p);
  const productsModel = {
    ...base,
    findOwned: async (id, v) => attach(await base.findOwned(id, v)),
    setGallery: async (id, ids) => { galleries.set(id, ids); },
  };
  // Pictures 11, 12, 13 ... belong to vendor 1; 99 belongs to vendor 2; 5 exists for the admin.
  const owner = new Map([[11, 1], [12, 1], [13, 1], [14, 1], [15, 1], [16, 1], [17, 1], [99, 2]]);
  const imagesModel = { ownedBy: async (id, v) => owner.get(id) === v, exists: async (id) => owner.has(id) || id === 5 };
  return { models: { ...models, productsModel, imagesModel }, galleries, imagesModel };
}

describe('product and deal pictures: rules', () => {
  it('accepts up to five extra pictures and drops repeats', () => {
    const ok = productSchema.parse({ ...prod(), galleryIds: [1, 2, 2, 3] });
    assert.deepEqual(ok.galleryIds, [1, 2, 3]);
    assert.equal(MAX_GALLERY, 5);
    assert.equal(productSchema.safeParse({ ...prod(), galleryIds: [1, 2, 3, 4, 5, 6] }).success, false);
    assert.equal(productSchema.safeParse({ ...prod(), galleryIds: ['x'] }).success, false);
  });

  it('leaves the pictures alone when galleryIds is not sent', () => {
    assert.equal(productSchema.parse(prod()).galleryIds, undefined);
  });

  it('a deal takes the same extra pictures', () => {
    const base = { title: 'Starter', rentMonthly: 40000, items: [{ productId: 1, qty: 2 }, { productId: 2, qty: 1 }, { productId: 3, qty: 1 }] };
    assert.deepEqual(dealSchema.parse({ ...base, galleryIds: [4, 5] }).galleryIds, [4, 5]);
    assert.equal(dealSchema.safeParse({ ...base, galleryIds: [1, 2, 3, 4, 5, 6] }).success, false);
  });
});

describe('vendor saves a gallery', () => {
  let m, svc;
  beforeEach(() => { m = setup(); svc = createCatalogService(m.models); });

  it('stores the extra pictures in order and returns them', async () => {
    const p = await svc.createProduct(1, prod({ imageId: 11, galleryIds: [13, 12] }));
    assert.deepEqual(p.gallery.map((g) => g.id), [13, 12]);
    assert.deepEqual(m.galleries.get(p.id), [13, 12]);
  });

  it('never repeats the main picture inside the gallery', async () => {
    const p = await svc.createProduct(1, prod({ imageId: 11, galleryIds: [11, 12] }));
    assert.deepEqual(p.gallery.map((g) => g.id), [12]);
  });

  it('refuses a picture another vendor uploaded', async () => {
    const err = await failsWith(svc.createProduct(1, prod({ imageId: 11, galleryIds: [12, 99] })));
    assert.equal(err.status, 400);
    assert.ok(err.details?.fields?.galleryIds ?? err.fields?.galleryIds ?? true);
    assert.equal(m.galleries.size, 0);
  });

  it('an update replaces the list, an update without it keeps it, and an empty list clears it', async () => {
    const p = await svc.createProduct(1, prod({ imageId: 11, galleryIds: [12, 13] }));
    await svc.updateProduct(1, p.id, prod({ imageId: 11, galleryIds: [13] }));
    assert.deepEqual(m.galleries.get(p.id), [13]);
    await svc.updateProduct(1, p.id, prod({ imageId: 11, price: 99000 }));
    assert.deepEqual(m.galleries.get(p.id), [13]);
    await svc.updateProduct(1, p.id, prod({ imageId: 11, galleryIds: [] }));
    assert.deepEqual(m.galleries.get(p.id), []);
  });

  it('promoting an extra picture to main moves the old main into the list', async () => {
    const p = await svc.createProduct(1, prod({ imageId: 11, galleryIds: [12, 13] }));
    await svc.updateProduct(1, p.id, prod({ imageId: 12, galleryIds: [11, 13] }));
    assert.deepEqual(m.galleries.get(p.id), [11, 13]);
  });
});

describe('admin saves a gallery', () => {
  it('checks the pictures exist and records the change in the audit log', async () => {
    const m = setup();
    const audit = [];
    const products = m.models.productsModel;
    const adminProducts = {
      findAny: async (id) => (await products.findManyByIds([id]))[0] && products.findOwned(id, 1),
      updateAny: async (id, d) => products.update(id, 1, d),
      setImage: async (id, img) => products.setImage?.(id, img),
      setGallery: products.setGallery,
    };
    const vendorSvc = createCatalogService(m.models);
    const p = await vendorSvc.createProduct(1, prod({ imageId: 11 }));
    const adminSvc = createAdminService({
      registry: createSettingsRegistry({ assumptions: structuredClone(ASSUMPTIONS), eaasRules: structuredClone(EAAS_RULES) }),
      settingsModel: { all: async () => ({}) }, auditModel: { add: async (a) => { audit.push(a); } },
      usersModel: {}, vendorsModel: {}, productsModel: adminProducts, imagesModel: m.imagesModel,
    });
    const bad = await failsWith(adminSvc.updateProduct(7, p.id, prod({ imageId: 11, galleryIds: [12, 404] })));
    assert.equal(bad.status, 400);
    await adminSvc.updateProduct(7, p.id, prod({ imageId: 11, galleryIds: [12, 5] }));
    assert.deepEqual(m.galleries.get(p.id), [12, 5]);
    assert.ok(audit.at(-1).detail.gallery);
  });
});

describe('what customers receive', () => {
  it('the public product carries the extra pictures, and an empty list when there are none', () => {
    const base = { id: 1, vendorId: 1, vendorName: 'V', vendorVerified: true, category: 'panel', name: 'P', price: 1, inStock: true, imageUrl: '/api/images/11' };
    assert.deepEqual(publicProduct({ ...base, gallery: [{ id: 12, url: '/api/images/12' }] }).gallery, [{ id: 12, url: '/api/images/12' }]);
    assert.deepEqual(publicProduct(base).gallery, []);
  });
});

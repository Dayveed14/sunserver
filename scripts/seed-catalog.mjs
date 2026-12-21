// Fills test vendors' shops with products and deals (with pictures) so the site looks alive.
//
//   List the vendors in the database (nothing is changed):
//     node scripts/seed-catalog.mjs
//   Preview what would be added to chosen vendors (nothing is changed):
//     node scripts/seed-catalog.mjs --vendors a@test.com,b@test.com
//   Really add it:
//     node scripts/seed-catalog.mjs --vendors a@test.com,b@test.com --apply
//   Also mark those vendors as verified, with a paid-up subscription, so customers can see them:
//     ... --apply --verify
//
// It only touches the vendors you name. Running it twice adds nothing new (items and deals are matched by name).
// Pictures: scripts/seed-data/images/<slug>.jpg are labelled SAMPLE illustrations. To use a real photo for an item, put a
// JPEG/PNG/WebP named <slug>.<ext> in scripts/seed-data/photos/ (slugs are in catalog.json) and it is used instead.
// Pictures go through the app's own image service: Cloudinary if configured, otherwise the database.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(here, 'seed-data');
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : null; };
const emails = (opt('vendors') ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const APPLY = flag('apply');

const { query, pool } = await import('../src/db/pool.js');
const { env } = await import('../src/config/env.js');
const { catalogService, imageService } = await import('../src/services/index.js');
const { productSchema, dealSchema } = await import('../src/validators/marketplace.schemas.js');
const catalog = JSON.parse(fs.readFileSync(path.join(dataDir, 'catalog.json'), 'utf8'));

const why = (e) => (e.issues ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : `${e.message} ${e.details ? JSON.stringify(e.details) : ''}`);
const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const roundTo = (n, step) => Math.round(n / step) * step;
const find = (dir, slug) => ['jpg', 'jpeg', 'png', 'webp'].map((e) => path.join(dir, `${slug}.${e}`)).find((p) => fs.existsSync(p));
const pictureFor = (slug) => find(path.join(dataDir, 'photos'), slug) ?? find(path.join(dataDir, 'images'), slug);

try {
  const vendors = await query(
    `SELECT u.id, u.email, u.full_name, vp.company_name, vp.vendor_type, vp.verification_status
     FROM users u JOIN vendor_profiles vp ON vp.user_id = u.id WHERE u.role = 'vendor' ORDER BY u.id`);
  if (!emails.length) {
    console.log(`Vendors in ${env.db.database} on ${env.db.host}:\n`);
    for (const v of vendors) console.log(`  ${v.email.padEnd(40)} ${(v.company_name ?? v.full_name).padEnd(30)} ${v.vendor_type.padEnd(8)} ${v.verification_status}`);
    console.log('\nChoose which to fill:  node scripts/seed-catalog.mjs --vendors a@x.com,b@y.com   (add --apply to really do it)');
    process.exit(0);
  }
  const chosen = emails.map((e) => vendors.find((v) => v.email.toLowerCase() === e) ?? (console.error(`Not a vendor in this database: ${e}`), process.exit(1)));
  console.log(`${APPLY ? 'ADDING TO' : 'PREVIEW for'} database ${env.db.database} on ${env.db.host}: ${chosen.length} vendor(s)${flag('verify') ? ', will also be verified' : ''}\n`);
  const bySlug = new Map(catalog.products.map((p) => [p.slug, p]));
  const totals = { products: 0, deals: 0, pictures: 0, skipped: 0, failed: 0 };

  for (const [idx, v] of chosen.entries()) {
    const label = v.company_name ?? v.full_name;
    const isCompany = v.vendor_type === 'company';
    const picked = new Set();
    // Each vendor gets a different run of system deals, and their products to match.
    const rotating = catalog.deals.filter((d) => !d.always);
    const skip = new Set(rotating.filter((_, i) => [0, 3].includes((i + idx) % rotating.length)).map((d) => d.slug));
    const myDeals = catalog.deals.filter((d) => d.always || !skip.has(d.slug)); // the small-home deals for everyone, plus 5 of the 7 others (a different 5 per vendor)
    for (const d of myDeals) for (const [s] of d.parts) picked.add(s);
    for (const p of catalog.products) if (hash(`${v.id}:${p.slug}`) % 100 < 55) picked.add(p.slug); // plus a spread of other items
    const factor = (slug) => 0.94 + (hash(`${v.id}/${slug}`) % 15) / 100; // each vendor prices a little differently
    const step = (price) => (price >= 100000 ? 500 : 100);

    const haveProducts = new Map((await catalogService.listProducts(v.id)).map((p) => [p.name.toLowerCase(), p]));
    const haveDeals = new Set((await catalogService.listDeals(v.id)).map((d) => d.title.toLowerCase()));
    const ids = new Map(); // slug -> product id
    const pics = new Map(); // slug -> image id
    const previewed = new Set();
    const picture = async (slug) => {
      if (pics.has(slug)) return pics.get(slug);
      const file = pictureFor(slug);
      if (!file) return null;
      if (!APPLY) { if (!previewed.has(slug)) { previewed.add(slug); totals.pictures++; } return null; }
      const { id } = await imageService.store(v.id, fs.readFileSync(file));
      totals.pictures++; pics.set(slug, id); return id;
    };
    console.log(`${label} (${v.email}) ${isCompany ? '[company]' : '[seller]'}`);

    for (const slug of picked) {
      const p = bySlug.get(slug);
      const price = roundTo(p.price * factor(slug), step(p.price));
      const existing = haveProducts.get(p.name.toLowerCase());
      if (existing) { ids.set(slug, existing.id); totals.skipped++; continue; }
      try {
        const data = productSchema.parse({
          category: p.category, name: p.name, brand: p.brand, rating: p.rating, systemVoltage: p.systemVoltage, batteryType: p.batteryType,
          price, inStock: true, warrantyYears: p.warrantyYears, description: p.description, status: 'active', imageId: await picture(slug),
        });
        if (APPLY) ids.set(slug, (await catalogService.createProduct(v.id, data)).id);
        else ids.set(slug, -1);
        totals.products++;
      } catch (e) { totals.failed++; console.error(`  ! product ${p.name}: ${why(e)}`); }
    }
    console.log(`  products: ${[...picked].length} chosen`);

    for (const d of myDeals) {
      if (haveDeals.has(d.title.toLowerCase())) { totals.skipped++; continue; }
      try {
        const parts = d.parts.map(([slug, qty]) => ({ slug, qty, p: bySlug.get(slug), id: ids.get(slug) }));
        if (parts.some((x) => !x.id)) throw new Error('a product it needs was not created');
        const itemsTotal = parts.reduce((s, x) => s + roundTo(x.p.price * factor(x.slug), step(x.p.price)) * x.qty, 0) + d.extras.reduce((s, [, q, u]) => s + q * u, 0);
        const buyPrice = Math.floor((itemsTotal * (0.93 + (hash(`${v.id}:${d.slug}`) % 5) / 100)) / 1000) * 1000; // a deal price a few % under buying one by one
        const gallery = [];
        for (const x of parts.slice(0, 3)) { const g = await picture(x.slug); if (g) gallery.push(g); }
        const eaas = d.eaas && isCompany ? { tenorMonths: d.eaas.tenor, annualReturnPct: d.eaas.ret, installationCost: d.eaas.inst, installationMode: 'upfront' } : null;
        const data = dealSchema.parse({
          title: d.title, description: d.description, installationIncluded: true, warrantyYears: d.warrantyYears,
          items: parts.map((x, n) => ({ productId: APPLY ? x.id : n + 1, qty: x.qty })), // (a preview has no real ids yet)
          extras: d.extras.map(([name, qty, unitPrice]) => ({ name, qty, unitPrice })),
          buyPrice,
          lease: d.lease ? { depositPct: 30, tenors: [3, 6, 12] } : null,
          rentMonthly: d.rent ? roundTo(buyPrice * 0.022, 500) : null,
          eaas, status: 'active', imageId: await picture(d.slug),
          galleryIds: gallery.filter((g) => g !== pics.get(d.slug)),
        });
        if (APPLY) await catalogService.createDeal(v.id, data);
        totals.deals++;
        console.log(`  deal: ${d.title}  buy ₦${buyPrice.toLocaleString('en-NG')}${d.lease ? ' · lease' : ''}${d.rent ? ' · rent' : ''}${eaas ? ' · eaas' : ''}`);
      } catch (e) { totals.failed++; console.error(`  ! deal ${d.title}: ${why(e)}`); }
    }

    if (APPLY && flag('verify')) {
      await query(`UPDATE vendor_profiles SET verification_status = 'verified', verified_at = COALESCE(verified_at, UTC_TIMESTAMP()),
                   subscription_paid_until = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 YEAR) WHERE user_id = ?`, [v.id]);
      console.log('  marked verified, subscription paid for a year');
    }
  }
  console.log(`\n${APPLY ? 'Done' : 'Preview only. Nothing was written. Add --apply to do it'}: ${totals.products} products, ${totals.deals} deals, ${totals.pictures} pictures, ${totals.skipped} already there${totals.failed ? `, ${totals.failed} FAILED (see above)` : ''}.`);
  process.exitCode = totals.failed ? 1 : 0;
} finally {
  await pool.end();
}

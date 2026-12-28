// Checks that a database is shaped and configured the way the API needs, without changing anything by default.
//   Read-only checks (safe on any database, including production): server version and mode, transaction isolation, character set,
//   that every table and the columns added in Phases 11-16 exist (so you know the manual SQL was run), and FOR UPDATE syntax.
//   Add --probe to also test locking and duplicate-key behaviour with 30 simultaneous transactions. That creates and drops one
//   small table, so it only runs on a database whose name contains "test".
// Usage (production, read-only):   DB_HOST=... DB_USER=... DB_PASSWORD=... DB_NAME=<prod db> node scripts/tidb-preflight.mjs
//        (a test database on the same cluster): DB_NAME=tv_test node scripts/tidb-preflight.mjs --probe
import { pool, query } from '../src/db/pool.js';

const PROBE = process.argv.includes('--probe');
const TABLES = 'addresses admin_audit articles assessments audit_events audit_photos audit_versions business_profiles category_interest deal_eaas_terms deal_extras deal_gallery deal_images deal_items deal_lease_terms deals email_otps images individual_profiles install_completions install_events install_matches install_offers install_payments install_photos install_requests install_reviews installer_profiles installer_quiz_attempts installer_references lease_events lease_installments lease_payments lease_plans notifications order_events order_items orders password_resets payments pricing_settings product_gallery product_images products quote_requests registration_payments repair_completions repair_events repair_matches repair_payments repair_photos repair_reports repair_requests repair_reviews repair_variations site_audits subscription_payments users vendor_delivery_fees vendor_orders vendor_profiles verification_documents webhook_events '.trim().split(/\s+/);
const COLUMNS = { // table: columns that exist only if the manual SQL for that phase was run
  orders: ['ship_name', 'ship_phone', 'delivery_fee', 'service_charge'], vendor_orders: ['delivery_vehicle'],
  users: ['role'], lease_plans: ['status'], installer_profiles: ['verification_status'], vendor_profiles: ['verification_status'],
};
let bad = 0; const ok = (m) => console.log('  ✓ ' + m); const fail = (m) => { bad++; console.log('  ✗ ' + m); };
const base = 'SELECT DATABASE() AS d, VERSION() AS v, @@sql_mode AS m, @@character_set_database AS cs, @@collation_database AS co';
// the isolation variable is called transaction_isolation on TiDB and MySQL 8, tx_isolation on MariaDB
const db = (await query(base + ', @@transaction_isolation AS iso').catch(() => query(base + ', @@tx_isolation AS iso')))[0];
console.log(`Database ${db.d} on ${db.v}`);
/tidb/i.test(db.v) ? ok('this is TiDB (' + db.v + ')') : console.log('  · not TiDB (' + db.v + '): fine for a local trial, but not a TiDB result');
/NO_BACKSLASH_ESCAPES/.test(db.m) ? fail('sql_mode has NO_BACKSLASH_ESCAPES, which weakens string escaping; remove it') : ok('sql_mode is safe: ' + (db.m || '(empty)'));
ok(`isolation ${db.iso}, charset ${db.cs}/${db.co}`);
/utf8mb4/.test(db.cs) ? ok('utf8mb4 (names, emoji and naira signs store correctly)') : fail('database charset is ' + db.cs + ', expected utf8mb4');
const have = new Set((await query('SHOW TABLES')).map((r) => Object.values(r)[0]));
const missing = TABLES.filter((t) => !have.has(t));
missing.length ? fail('missing tables: ' + missing.join(', ') + ' (run npm run db:init, then the sql/manual files in order)') : ok(`all ${TABLES.length} tables exist`);
for (const [t, cols] of Object.entries(COLUMNS)) {
  if (!have.has(t)) continue;
  const got = new Set((await query(`SHOW COLUMNS FROM ${t}`)).map((r) => r.Field));
  const miss = cols.filter((c) => !got.has(c));
  miss.length ? fail(`${t} is missing ${miss.join(', ')}`) : ok(`${t} has the expected columns`);
}
if (have.has('users')) {
  const role = (await query("SHOW COLUMNS FROM users LIKE 'role'"))[0]?.Type ?? '';
  /solar_company/.test(role) ? ok('users.role includes solar_company (phase16-update.sql was run)') : fail('users.role has no solar_company: run sql/manual/phase16-update.sql');
  const c = await pool.getConnection();
  try { await c.beginTransaction(); await c.query('SELECT id FROM users WHERE id = -1 FOR UPDATE'); await c.rollback(); ok('SELECT ... FOR UPDATE works inside a transaction'); } catch (e) { fail('FOR UPDATE failed: ' + e.message); } finally { c.release(); }
}
if (PROBE) {
  if (!/test/i.test(db.d)) { fail('--probe only runs on a database with "test" in its name'); } else {
    await query('DROP TABLE IF EXISTS tv_preflight_probe');
    await query('CREATE TABLE tv_preflight_probe (id INT PRIMARY KEY, n INT NOT NULL, k VARCHAR(40) NULL, UNIQUE KEY uk (k))');
    await query('INSERT INTO tv_preflight_probe (id, n) VALUES (1, 0)');
    const run = async (i) => { const c = await pool.getConnection(); try { for (let tries = 0; tries < 6; tries++) { try { await c.beginTransaction(); const [[r]] = await c.query('SELECT n FROM tv_preflight_probe WHERE id = 1 FOR UPDATE'); await c.query('UPDATE tv_preflight_probe SET n = ? WHERE id = 1', [r.n + 1]); await c.commit(); return 'ok'; } catch (e) { await c.rollback().catch(() => {}); if (![1213, 9007, 8022, 8028, 1205].includes(e.errno)) return 'error ' + e.errno + ' ' + e.message; } } return 'gave up'; } finally { c.release(); } };
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => run(i)));
    const n = (await query('SELECT n FROM tv_preflight_probe WHERE id = 1'))[0].n;
    n === 30 && res.every((r) => r === 'ok') ? ok('30 simultaneous locked updates counted exactly 30 (no lost updates)') : fail(`lost updates: counter is ${n}, results ${[...new Set(res)].join(' / ')}`);
    const dup = await Promise.all(Array.from({ length: 10 }, (_, i) => query('INSERT INTO tv_preflight_probe (id, n, k) VALUES (?, 0, ?)', [100 + i, 'same-key']).then(() => 'in', (e) => e.errno === 1062 ? 'dup' : 'err ' + e.errno)));
    dup.filter((d) => d === 'in').length === 1 && dup.filter((d) => d === 'dup').length === 9 ? ok('10 simultaneous inserts with the same unique key: exactly 1 wins, 9 get a duplicate-key error (idempotency relies on this)') : fail('unique key behaved unexpectedly: ' + dup.join(','));
    await query('DROP TABLE tv_preflight_probe');
  }
}
await pool.end();
console.log(bad ? `${bad} problem(s) found.` : 'Preflight passed.');
process.exit(bad ? 1 : 0);

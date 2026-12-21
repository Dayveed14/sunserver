-- Phase 13: what the logistics partner is owed, per delivered order. Run ONCE on TiDB before deploying the API
-- (the ADD COLUMN lines fail if a column already exists; locally `npm run db:init` does this for you).
ALTER TABLE vendor_orders ADD COLUMN logistics_status ENUM('none','owed','paid') NOT NULL DEFAULT 'none';
ALTER TABLE vendor_orders ADD COLUMN logistics_amount DECIMAL(14,2) NOT NULL DEFAULT 0;
ALTER TABLE vendor_orders ADD COLUMN logistics_paid_at DATETIME NULL;

-- OPTIONAL, decide first: orders delivered BEFORE today stay 'none' (not counted as owed), because you may already have paid
-- the rider for them. If you have NOT paid for some of them, run this once for the ones you still owe (change the date):
--   UPDATE vendor_orders SET logistics_status = 'owed', logistics_amount = delivery_fee
--    WHERE status IN ('delivered','completed') AND logistics_status = 'none' AND delivery_fee > 0 AND delivered_at >= '2026-12-01';

-- Phase 14: vendor accepts a quote request, customer pays it as an order; Terms acceptance kept on each order.
-- Run ONCE on TiDB before deploying the API (the ADD COLUMN lines fail if a column already exists;
-- locally `npm run db:init` does all of this for you, safely, as often as you like).
ALTER TABLE orders ADD COLUMN terms_version VARCHAR(20) NULL;
ALTER TABLE orders ADD COLUMN terms_accepted_at DATETIME NULL;
ALTER TABLE quote_requests ADD COLUMN accepted_at DATETIME NULL;
ALTER TABLE quote_requests ADD COLUMN expires_at DATETIME NULL;
ALTER TABLE quote_requests ADD COLUMN order_id BIGINT UNSIGNED NULL;
ALTER TABLE quote_requests ADD COLUMN pay_attempt TINYINT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE quote_requests MODIFY status ENUM('new','contacted','won','lost','cancelled','accepted','declined') NOT NULL DEFAULT 'new';

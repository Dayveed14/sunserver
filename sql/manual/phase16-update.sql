-- Phase 16: (1) delivery by bike or car, (2) solar company accounts.
-- Run ONCE on TiDB before deploying the API. (The ADD COLUMN fails if the column already exists, which means it was already run.)
-- Locally `npm run db:init` does the same safely, as often as you like.

-- 1. Which vehicle each vendor's part of an order needs (heavy or bulky = car).
ALTER TABLE vendor_orders ADD COLUMN delivery_vehicle ENUM('bike','car') NOT NULL DEFAULT 'bike';

-- 2. A new account type: a solar company sells and installs from one account.
ALTER TABLE users MODIFY COLUMN role ENUM('individual','business','vendor','admin','installer','field_agent','solar_company') NOT NULL;

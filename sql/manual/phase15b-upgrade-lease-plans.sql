-- TerraVoltix: upgrade an EXISTING lease_plans table (created by the first Phase 15 SQL) for energy as a service and rent.
-- Run this on the live database BEFORE deploying the new API. Safe to run more than once: each column is added only if missing.
-- (If you have never run phase15-update.sql, run that instead; it already includes these columns.)

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN kind ENUM(''lease'',''eaas'',''rent'') NOT NULL DEFAULT ''lease''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'kind');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN held_deposit DECIMAL(14,2) NOT NULL DEFAULT 0', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'held_deposit');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN deposit_status ENUM(''none'',''held'',''refund_due'',''refunded'') NOT NULL DEFAULT ''none''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'deposit_status');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN deposit_refunded_at DATETIME NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'deposit_refunded_at');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN power_cut_days SMALLINT UNSIGNED NOT NULL DEFAULT 0', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'power_cut_days');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN power_status ENUM(''on'',''off'') NOT NULL DEFAULT ''on''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'power_status');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN power_changed_at DATETIME NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'power_changed_at');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN power_override_until DATETIME NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'power_override_until');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN recovery_action ENUM(''collect'',''disconnect'') NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'recovery_action');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN recovery_at DATETIME NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'recovery_at');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE lease_plans ADD COLUMN device_key VARCHAR(40) NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lease_plans' AND COLUMN_NAME = 'device_key');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

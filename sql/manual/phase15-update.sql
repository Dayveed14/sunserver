-- Phase 15: monthly lease, energy-as-a-service and rent plans. Safe to run more than once. Run BEFORE deploying the Phase 15 API.

-- TerraVoltix   Phase 15 schema: monthly lease plans collected by the platform.
-- Safe to re-run: CREATE TABLE IF NOT EXISTS only.


-- One plan per accepted lease, energy-as-a-service (eaas) or rent request. The deposit and delivery are paid as an ordinary order (order_id);
-- the monthly instalments are rows in lease_installments, charged to the card the customer saved with the deposit.
CREATE TABLE IF NOT EXISTS lease_plans (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  public_ref      VARCHAR(24) NOT NULL,
  order_id        BIGINT UNSIGNED NOT NULL,
  request_id      BIGINT UNSIGNED NULL,
  customer_id     BIGINT UNSIGNED NOT NULL,
  vendor_id       BIGINT UNSIGNED NOT NULL,
  deal_id         BIGINT UNSIGNED NULL,
  title           VARCHAR(160) NOT NULL,
  kind            ENUM('lease','eaas','rent') NOT NULL DEFAULT 'lease',
  status          ENUM('pending','awaiting_delivery','active','completed','defaulted','cancelled') NOT NULL DEFAULT 'pending',
  cash_price      DECIMAL(14,2) NOT NULL,
  deposit         DECIMAL(14,2) NOT NULL,          -- everything paid today besides delivery: the up-front part plus any held deposit
  held_deposit    DECIMAL(14,2) NOT NULL DEFAULT 0, -- refundable security deposit kept by the platform (eaas and rent); part of `deposit`
  deposit_status  ENUM('none','held','refund_due','refunded') NOT NULL DEFAULT 'none',
  deposit_refunded_at DATETIME NULL,
  monthly         DECIMAL(14,2) NOT NULL,
  months          SMALLINT UNSIGNED NOT NULL,
  total_contract  DECIMAL(14,2) NOT NULL,          -- deposit + monthly x months
  grace_days      SMALLINT UNSIGNED NOT NULL,      -- the rules as they were when the customer signed
  late_fee_pct    DECIMAL(5,4) NOT NULL,
  default_days    SMALLINT UNSIGNED NOT NULL,
  commission_pct  DECIMAL(5,4) NOT NULL,
  auth_code       VARCHAR(80) NULL,                -- Paystack's reusable card code; never shown to anyone
  card_last4      VARCHAR(4) NULL,
  card_brand      VARCHAR(20) NULL,
  power_cut_days  SMALLINT UNSIGNED NOT NULL DEFAULT 0,   -- 0 = the supplier's equipment is not switched off (lease); otherwise days overdue before power off
  power_status    ENUM('on','off') NOT NULL DEFAULT 'on',
  power_changed_at DATETIME NULL,
  power_override_until DATETIME NULL,                      -- the admin restored power by hand: no automatic cut until then
  recovery_action ENUM('collect','disconnect') NULL,       -- collect the equipment (companies) or disconnect the supply (plazas)
  recovery_at     DATETIME NULL,                           -- when the 7-day mark passed unpaid
  device_key      VARCHAR(40) NULL,                        -- the secret the supplier's meter or switch uses to ask whether to supply power
  terms_version   VARCHAR(20) NULL,
  consent_at      DATETIME NULL,                   -- agreed to monthly automatic charges
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  activated_at    DATETIME NULL,
  completed_at    DATETIME NULL,
  defaulted_at    DATETIME NULL,
  UNIQUE KEY uq_lease_ref (public_ref),
  UNIQUE KEY uq_lease_order (order_id),
  KEY idx_lease_customer (customer_id, id),
  KEY idx_lease_vendor (vendor_id, id),
  KEY idx_lease_status (status, id),
  CONSTRAINT fk_lease_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_lease_customer FOREIGN KEY (customer_id) REFERENCES users(id),
  CONSTRAINT fk_lease_vendor FOREIGN KEY (vendor_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS lease_installments (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  plan_id         BIGINT UNSIGNED NOT NULL,
  seq             SMALLINT UNSIGNED NOT NULL,
  due_date        DATE NOT NULL,
  amount          DECIMAL(14,2) NOT NULL,
  late_fee        DECIMAL(14,2) NOT NULL DEFAULT 0,
  late_fee_at     DATETIME NULL,
  status          ENUM('due','charging','paid') NOT NULL DEFAULT 'due',
  attempts        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  last_attempt_at DATETIME NULL,
  reminded_at     DATETIME NULL,
  paid_at         DATETIME NULL,
  paid_amount     DECIMAL(14,2) NULL,
  commission      DECIMAL(14,2) NOT NULL DEFAULT 0,   -- the platform's share of what was paid (late fee excluded: it is all ours)
  UNIQUE KEY uq_inst_plan_seq (plan_id, seq),
  KEY idx_inst_due (status, due_date),
  CONSTRAINT fk_inst_plan FOREIGN KEY (plan_id) REFERENCES lease_plans(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Every attempt to take money for an instalment, one row per Paystack reference.
CREATE TABLE IF NOT EXISTS lease_payments (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  plan_id         BIGINT UNSIGNED NOT NULL,
  installment_id  BIGINT UNSIGNED NOT NULL,
  reference       VARCHAR(80) NOT NULL,
  amount          DECIMAL(14,2) NOT NULL,
  kind            ENUM('auto','manual') NOT NULL,
  status          ENUM('initiated','success','failed') NOT NULL DEFAULT 'initiated',
  authorization_url VARCHAR(500) NULL,
  note            VARCHAR(200) NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at         DATETIME NULL,
  UNIQUE KEY uq_lease_pay_ref (reference),
  KEY idx_lease_pay_inst (installment_id, status),
  CONSTRAINT fk_lease_pay_plan FOREIGN KEY (plan_id) REFERENCES lease_plans(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- What happened to a plan, for the customer, the vendor and the admin.
CREATE TABLE IF NOT EXISTS lease_events (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  plan_id    BIGINT UNSIGNED NOT NULL,
  type       VARCHAR(40) NOT NULL,
  note       VARCHAR(300) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_lease_events (plan_id, id),
  CONSTRAINT fk_lease_events_plan FOREIGN KEY (plan_id) REFERENCES lease_plans(id) ON DELETE CASCADE
) ENGINE=InnoDB;

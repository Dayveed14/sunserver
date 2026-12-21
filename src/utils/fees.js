// How TerraVoltix earns money.
//  0. A monthly subscription for vendors (sellers and companies). A price of 0 means that type pays nothing.
//  1. A one-time registration fee paid by each vendor (only once registration is switched to paid: see config/launch.js).
//  2. A service charge on every purchase, split between the two sides: the customer pays 10% on top of the items,
//     and 10% is held back from what the vendor receives (20% of the item value in total).
// The customer sees only "Service charge". The vendor sees what they will earn after the platform fee.
export const FEE_RULES = {
  vendorRegistrationFee: 100000, // naira, once per vendor
  vendorSubscriptionSeller: 0, // naira per month for sellers; 0 = no subscription (the admin switches it on in Pricing & rules)
  vendorSubscriptionCompany: 0, // naira per month for companies
  subscriptionGraceDays: 7, // days after the paid-up date before listings are hidden
  // Monthly lease plans (pay small small). Every figure can be changed on the admin Pricing & rules page.
  leaseEnabled: 1, // 1 = customers can ask for lease plans, 0 = hidden everywhere (plans already running carry on)
  rentEnabled: 1, // 1 = rent plans are offered, 0 = hidden
  leaseCommissionPct: 0.1, // held back from the vendor on every lease payment (so on the total contract value)
  leaseFirstDueDays: 30, // the first monthly payment is due this many days after delivery
  leaseGraceDays: 7, // days after a due date before the late fee is added
  leaseLateFeePct: 0.05, // one-time late fee, as a share of the missed instalment
  leaseDefaultDays: 30, // days overdue before the plan is in default

  // Energy as a service and rent: the supplier owns the equipment, the supply is switched off the day after a missed payment,
  // and after `contractRecoveryDays` unpaid the equipment may be collected (companies) or the supply disconnected (plazas).
  eaasEnabled: 1, // 1 = on, 0 = hidden everywhere (contracts already running carry on)
  rentCommissionPct: 0.1, // held back from the vendor on every rent payment
  contractPowerCutDays: 1, // power goes off this many days after a due date that was not paid
  contractRecoveryDays: 7, // days overdue before recovery (also when the one-time late fee is added)
  customerServicePct: 0.1, // added to the customer's items
  vendorCommissionPct: 0.1, // taken from the vendor's items
};

// Whole naira, rounded to the nearest naira so totals always add up.
const naira = (n) => Math.round(n);

export const customerServiceCharge = (itemsTotal, rules = FEE_RULES) => naira(itemsTotal * rules.customerServicePct);
export const vendorCommission = (itemsTotal, rules = FEE_RULES) => naira(itemsTotal * rules.vendorCommissionPct);
export const vendorEarnings = (itemsTotal, rules = FEE_RULES) => itemsTotal - vendorCommission(itemsTotal, rules);

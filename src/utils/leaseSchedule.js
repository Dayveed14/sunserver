// The calendar side of a lease plan. Dates are plain 'YYYY-MM-DD' strings in UTC, so there is no time-zone drift.
export const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const parts = (s) => s.split('-').map(Number);
const utc = (s) => { const [y, m, d] = parts(s); return Date.UTC(y, m - 1, d); };

export const addDays = (s, n) => ymd(utc(s) + n * 86400000);
export const daysBetween = (from, to) => Math.round((utc(to) - utc(from)) / 86400000); // to - from

// The same day each month; a month that is too short uses its last day (31 Jan -> 28 Feb).
export function addMonths(s, n) {
  const [y, m, d] = parts(s);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return ymd(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)));
}

// The instalments of a plan: the first falls `firstDueDays` after delivery, then once a month.
export function buildSchedule({ deliveredAt, months, monthly, firstDueDays }) {
  const first = addDays(ymd(deliveredAt), firstDueDays);
  return Array.from({ length: months }, (_, i) => ({ seq: i + 1, dueDate: addMonths(first, i), amount: monthly }));
}

// One-time late fee on a missed instalment, in whole naira.
export const lateFee = (amount, pct) => Math.round(amount * pct);

// The card is tried on the due date, then again 1, 3, 7 and 14 days later. After that the customer pays by link.
export const RETRY_AFTER_DAYS = [0, 1, 3, 7, 14];
export const maxAttempts = RETRY_AFTER_DAYS.length;
export const attemptDue = ({ attempts, dueDate, today }) => attempts < maxAttempts && daysBetween(dueDate, today) >= RETRY_AFTER_DAYS[attempts];

// Where an unpaid instalment stands today.
export function standing({ dueDate, today, graceDays, defaultDays }) {
  const late = daysBetween(dueDate, today);
  if (late <= 0) return 'upcoming';
  if (late > defaultDays) return 'default';
  if (late > graceDays) return 'late_fee';
  return 'grace';
}

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addDays, addMonths, attemptDue, buildSchedule, daysBetween, lateFee, standing } from '../src/utils/leaseSchedule.js';

describe('lease calendar', () => {
  it('adds months on the same day, using the last day of a short month', () => {
    assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
    assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
    assert.equal(addMonths('2026-03-31', 1), '2026-04-30');
    assert.equal(addMonths('2026-12-15', 2), '2027-02-15');
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(daysBetween('2026-01-10', '2026-02-10'), 31);
  });
  it('builds the schedule: first payment 30 days after delivery, then monthly, every month the same size', () => {
    const s = buildSchedule({ deliveredAt: '2026-12-20T23:30:00Z', months: 4, monthly: 50000, firstDueDays: 30 });
    assert.deepEqual(s.map((x) => x.dueDate), ['2027-01-19', '2027-02-19', '2027-03-19', '2027-04-19']);
    assert.ok(s.every((x) => x.amount === 50000));
    assert.deepEqual(s.map((x) => x.seq), [1, 2, 3, 4]);
  });
  it('a plan delivered on the 31st never skips or doubles a month', () => {
    const s = buildSchedule({ deliveredAt: '2026-12-01T10:00:00Z', months: 3, monthly: 1, firstDueDays: 30 }); // first due 2 Jan
    assert.deepEqual(s.map((x) => x.dueDate), ['2026-12-31', '2027-01-31', '2027-02-28']);
  });
  it('the late fee is a share of the instalment in whole naira', () => {
    assert.equal(lateFee(390000, 0.05), 19500);
    assert.equal(lateFee(333333, 0.05), 16667);
  });
  it('the card is tried on the due date, then 1, 3, 7 and 14 days later, and then no more', () => {
    const t = (attempts, late) => attemptDue({ attempts, dueDate: '2026-01-10', today: new Date(Date.UTC(2026, 0, 10 + late)).toISOString().slice(0, 10) });
    assert.equal(t(0, -1), false); assert.equal(t(0, 0), true);
    assert.equal(t(1, 0), false); assert.equal(t(1, 1), true);
    assert.equal(t(2, 2), false); assert.equal(t(2, 3), true);
    assert.equal(t(3, 6), false); assert.equal(t(3, 7), true);
    assert.equal(t(4, 13), false); assert.equal(t(4, 14), true);
    assert.equal(t(5, 90), false);
  });
  it('standing: upcoming, grace, late fee, default', () => {
    const s = (today) => standing({ dueDate: '2026-01-10', today, graceDays: 7, defaultDays: 30 });
    assert.equal(s('2026-01-09'), 'upcoming'); assert.equal(s('2026-01-10'), 'upcoming');
    assert.equal(s('2026-01-11'), 'grace'); assert.equal(s('2026-01-17'), 'grace');
    assert.equal(s('2026-01-18'), 'late_fee'); assert.equal(s('2026-02-09'), 'late_fee');
    assert.equal(s('2026-02-10'), 'default'); // 31 days overdue: more than 30
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { destinationOf } from '../src/utils/destination.js';
import { destination } from '../src/validators/orders.schemas.js';

const lagosUser = { fullName: 'Chi One', phone: '+2348022222222', address: { state: 'lagos', areaId: 'yaba', line: '1 A St' } };
const abuja = { line: '5 Gana St', state: 'abuja', areaId: 'maitama' };

describe('destination for another person', () => {
  it('another state needs a receiver name and phone to pay, but not to get a quote', () => {
    assert.doesNotThrow(() => destinationOf(lagosUser, abuja));
    assert.throws(() => destinationOf(lagosUser, abuja, { forPayment: true }), (e) => e.status === 400 && e.code === 'VALIDATION_ERROR');
    assert.throws(() => destinationOf(lagosUser, { ...abuja, name: 'Ada' }, { forPayment: true }), (e) => e.status === 400);
    assert.throws(() => destinationOf(lagosUser, { ...abuja, phone: '+2348099999999' }, { forPayment: true }), (e) => e.status === 400);
    const ok = destinationOf(lagosUser, { ...abuja, name: 'Ada', phone: '+2348099999999' }, { forPayment: true });
    assert.equal(ok.name, 'Ada');
    assert.equal(ok.phone, '+2348099999999');
  });
  it('the same state defaults the receiver to the buyer', () => {
    const d = destinationOf(lagosUser, { line: '2 B St', state: 'lagos', areaId: 'ikeja' }, { forPayment: true });
    assert.equal(d.name, 'Chi One');
    assert.equal(d.phone, '+2348022222222');
  });
  it('the phone is accepted as typed locally and stored as +234', () => {
    assert.equal(destination.parse({ ...abuja, phone: '0809 999 9999' }).phone, '+2348099999999');
    assert.throws(() => destination.parse({ ...abuja, phone: '12345' }));
  });
});

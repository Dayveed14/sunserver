import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wholeSeconds } from '../src/db/pool.js';

describe('dates sent to the database', () => {
  it('are cut to whole seconds, so MariaDB, MySQL 8 and TiDB store the same time', () => {
    const [d, n, s, bad] = wholeSeconds([new Date('2026-12-28T10:00:00.999Z'), 5, 'x', new Date('nope')]);
    assert.equal(d.toISOString(), '2026-12-28T10:00:00.000Z');
    assert.equal(n, 5); assert.equal(s, 'x');
    assert.ok(Number.isNaN(bad.getTime()), 'an invalid date is passed through untouched');
  });
  it('leaves a missing parameter list alone', () => assert.equal(wholeSeconds(undefined), undefined));
});

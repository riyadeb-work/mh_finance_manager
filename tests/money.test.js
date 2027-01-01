import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addPaise,
  assertPaise,
  floorDivToWholeRupee,
  floorToWholeRupee,
  formatCompactMoney,
  formatMoney,
  normalizeCurrencyCode,
  parseMoneyInput,
  subPaise,
  sumPaise,
  toPaise,
  toRupees,
} from '../js/core/money.js';

describe('money.js', () => {
  it('converts rupees (numbers and strings) to exact integer paise', () => {
    assert.equal(toPaise(500), 50000);
    assert.equal(toPaise(14620.5), 1462050);
    assert.equal(toPaise('14620.50'), 1462050);
    assert.equal(toPaise('19.99'), 1999);
    assert.equal(toPaise('₹1,23,456.75'), 12345675);
    assert.equal(toPaise('-200.5'), -20050);
    assert.equal(toPaise(-0), 0);
    assert.equal(Object.is(toPaise(-0), 0), true);
  });

  it('rejects invalid rupee inputs and non-integer paise', () => {
    assert.throws(() => toPaise(NaN), RangeError);
    assert.throws(() => toPaise(Infinity), RangeError);
    assert.throws(() => toPaise('abc'), RangeError);
    assert.throws(() => assertPaise(10.5), TypeError);
    assert.equal(parseMoneyInput(''), null);
    assert.equal(parseMoneyInput('12.34.56'), null);
  });

  it('performs exact integer arithmetic and whole-rupee flooring', () => {
    assert.equal(addPaise(1050, 2050, 3000), 6100);
    assert.equal(sumPaise([100, 200, 300]), 600);
    assert.equal(subPaise(50000, 30000), 20000);
    assert.equal(toRupees(37950), 379.5);
    assert.equal(floorToWholeRupee(50689), 50600);
    assert.equal(floorDivToWholeRupee(1470000, 29), 50600);
    assert.equal(floorDivToWholeRupee(1430000, 29), 49300);
    assert.equal(floorDivToWholeRupee(1500000, 31), 48300);
  });

  it('formats Indian digit grouping cleanly', () => {
    assert.equal(formatMoney(1500000), '₹15,000');
    assert.equal(formatMoney(12345600), '₹1,23,456');
    assert.equal(formatMoney(37950), '₹379.50');
    assert.equal(formatMoney(50000, { symbol: false }), '500');
    assert.equal(formatMoney(-20000), '-₹200');
    assert.equal(formatMoney(20000, { showSign: true }), '+₹200');
    assert.equal(formatMoney(50000, { decimals: true }), '₹500.00');
  });

  it('formats compact Indian currency labels for charts', () => {
    assert.equal(formatCompactMoney(1500000), '₹15k');
    assert.equal(formatCompactMoney(15000000), '₹1.5L');
    assert.equal(formatCompactMoney(1250000000), '₹1.3Cr');
    assert.equal(formatCompactMoney(50000), '₹500');
  });

  it('normalizes legacy currency symbols like ₹ to valid ISO codes without throwing', () => {
    assert.equal(normalizeCurrencyCode('₹'), 'INR');
    assert.equal(normalizeCurrencyCode('Rs.'), 'INR');
    assert.equal(normalizeCurrencyCode('usd'), 'USD');
    assert.equal(normalizeCurrencyCode('invalid-code'), 'INR');
    assert.equal(formatMoney(1500000, { currency: '₹' }), '₹15,000');
    assert.equal(formatCompactMoney(1500000, { currency: '₹' }), '₹15k');
  });
});

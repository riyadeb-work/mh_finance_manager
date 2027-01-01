import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  addMonthsClamped,
  compareDates,
  dayOfWeek,
  daysInMonth,
  diffDays,
  formatDate,
  getIndianFinancialYear,
  inclusiveDays,
  isBetween,
  isLeapYear,
  isValidDateStr,
  parseDate,
} from '../js/core/dates.js';

describe('dates.js', () => {
  it('validates leap years and daysInMonth', () => {
    assert.equal(isLeapYear(2024), true);
    assert.equal(isLeapYear(2026), false);
    assert.equal(isLeapYear(2000), true);
    assert.equal(isLeapYear(1900), false);

    assert.equal(daysInMonth(2024, 2), 29);
    assert.equal(daysInMonth(2026, 2), 28);
    assert.equal(daysInMonth(2026, 4), 30);
    assert.equal(daysInMonth(2026, 12), 31);
  });

  it('validates, parses, and formats YYYY-MM-DD strings without new Date(str)', () => {
    assert.equal(isValidDateStr('2026-02-28'), true);
    assert.equal(isValidDateStr('2026-02-29'), false);
    assert.equal(isValidDateStr('2024-02-29'), true);
    assert.equal(isValidDateStr('2026-13-01'), false);
    assert.equal(isValidDateStr('2026-2-1'), false);

    assert.deepEqual(parseDate('2026-12-30'), { year: 2026, month: 12, day: 30 });
    assert.equal(formatDate(2026, 1, 5), '2026-01-05');
    assert.throws(() => parseDate('2026-02-29'), RangeError);
  });

  it('adds and diffs days accurately across month, leap-year, and year boundaries', () => {
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(addDays('2024-02-28', 1), '2024-02-29');
    assert.equal(addDays('2026-02-28', 1), '2026-03-01');
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');

    assert.equal(diffDays('2026-02-15', '2026-03-14'), 27);
    assert.equal(inclusiveDays('2026-02-15', '2026-03-14'), 28);
    assert.equal(inclusiveDays('2024-02-15', '2024-03-14'), 29);
    assert.equal(inclusiveDays('2026-12-15', '2027-01-14'), 31);
  });

  it('clamps addMonthsClamped using anchorDay (31 Jan -> 28 Feb -> 31 Mar)', () => {
    assert.equal(addMonthsClamped('2026-01-31', 1, 31), '2026-02-28');
    assert.equal(addMonthsClamped('2026-02-28', 1, 31), '2026-03-31');
    assert.equal(addMonthsClamped('2024-01-31', 1, 31), '2024-02-29');
    assert.equal(addMonthsClamped('2026-01-31', 3, 31), '2026-04-30');
  });

  it('compares dates, checks ranges, computes weekday, and derives Indian FY', () => {
    assert.equal(compareDates('2026-01-01', '2026-01-02'), -1);
    assert.equal(compareDates('2026-01-02', '2026-01-02'), 0);
    assert.equal(compareDates('2026-01-03', '2026-01-02'), 1);
    assert.equal(isBetween('2026-01-15', '2026-01-01', '2026-01-31'), true);
    assert.equal(dayOfWeek('2026-12-30'), 3); // Wednesday

    assert.deepEqual(getIndianFinancialYear('2026-04-01'), {
      startYear: 2026,
      endYear: 2027,
      startDate: '2026-04-01',
      endDate: '2027-03-31',
      label: 'FY 2026-27',
    });
    assert.deepEqual(getIndianFinancialYear('2027-03-31'), {
      startYear: 2026,
      endYear: 2027,
      startDate: '2026-04-01',
      endDate: '2027-03-31',
      label: 'FY 2026-27',
    });
  });
});

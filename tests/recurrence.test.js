import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCreditCardDates,
  findRentRecordInCycle,
  getNextDueDate,
  isBillOccurrenceAlreadyLogged,
} from '../js/core/recurrence.js';
import { getCycleForDate } from '../js/core/cycle.js';

describe('recurrence.js', () => {
  it('preserves anchorDay and clamps to month end (31 Jan -> 28 Feb -> 31 Mar, leap Feb 29)', () => {
    const feb = getNextDueDate('2026-01-31', 'monthly', 31);
    assert.equal(feb, '2026-02-28');
    const mar = getNextDueDate(feb, 'monthly', 31);
    assert.equal(mar, '2026-03-31');

    const leapFeb = getNextDueDate('2024-01-31', 'monthly', 31);
    assert.equal(leapFeb, '2024-02-29');

    assert.equal(getNextDueDate('2026-04-01', 'weekly', 1), '2026-04-08');
    assert.equal(getNextDueDate('2026-01-31', 'quarterly', 31), '2026-04-30');
    assert.equal(getNextDueDate('2024-02-29', 'yearly', 29), '2025-02-28');
    assert.equal(getNextDueDate('2026-04-01', 'once', 1), null);
  });

  it('computes credit card next statement and due dates from real month lengths', () => {
    const res = computeCreditCardDates(31, 10, '2026-02-15');
    assert.equal(res.nextStatementDate, '2026-02-28');
    assert.equal(res.nextDueDate, '2026-03-10');
  });

  it('prevents logging the same planned bill occurrence twice and detects repeat rent in cycle', () => {
    const records = [
      { id: 'r1', type: 'expense', plannedId: 'bill-1', plannedOccurrenceKey: 'bill-1@2026-04-05', date: '2026-04-06', categoryId: 'cat-bills', tags: [] },
      { id: 'r2', type: 'expense', date: '2026-04-02', categoryId: 'cat-rent', tags: ['rent'] },
    ];
    assert.equal(isBillOccurrenceAlreadyLogged('bill-1', '2026-04-05', records), true);
    assert.equal(isBillOccurrenceAlreadyLogged('bill-1', '2026-05-05', records), false);

    const apr = getCycleForDate('2026-04-10', 1);
    assert.equal(findRentRecordInCycle(apr, records, 'cat-rent')?.id, 'r2');
  });
});

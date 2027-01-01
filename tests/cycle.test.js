import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getCycleByOffset,
  getCycleDayPosition,
  getCycleForDate,
  getCycleTemporalState,
  getNextCycle,
  getPreviousCycle,
  getRecentCycles,
} from '../js/core/cycle.js';

describe('cycle.js', () => {
  it('computes real-length cycles for cycleStartDay = 1 (28, 29, 30, 31 days)', () => {
    const feb2026 = getCycleForDate('2026-02-10', 1);
    assert.equal(feb2026.startDate, '2026-02-01');
    assert.equal(feb2026.endDate, '2026-02-28');
    assert.equal(feb2026.days, 28);

    const feb2024 = getCycleForDate('2024-02-10', 1);
    assert.equal(feb2024.startDate, '2024-02-01');
    assert.equal(feb2024.endDate, '2024-02-29');
    assert.equal(feb2024.days, 29);

    const apr2026 = getCycleForDate('2026-04-15', 1);
    assert.equal(apr2026.startDate, '2026-04-01');
    assert.equal(apr2026.endDate, '2026-04-30');
    assert.equal(apr2026.days, 30);

    const mar2026 = getCycleForDate('2026-03-15', 1);
    assert.equal(mar2026.startDate, '2026-03-01');
    assert.equal(mar2026.endDate, '2026-03-31');
    assert.equal(mar2026.days, 31);
  });

  it('handles cycleStartDay = 15 across non-leap and leap February', () => {
    const c2026 = getCycleForDate('2026-02-20', 15);
    assert.equal(c2026.startDate, '2026-02-15');
    assert.equal(c2026.endDate, '2026-03-14');
    assert.equal(c2026.days, 28);

    // Date in March before the 15th still belongs to the Feb 15 cycle
    const c2026Mar = getCycleForDate('2026-03-14', 15);
    assert.equal(c2026Mar.startDate, '2026-02-15');
    assert.equal(c2026Mar.endDate, '2026-03-14');
    assert.equal(getCycleDayPosition(c2026Mar, '2026-03-14'), 28);

    const c2024 = getCycleForDate('2024-02-20', 15);
    assert.equal(c2024.startDate, '2024-02-15');
    assert.equal(c2024.endDate, '2024-03-14');
    assert.equal(c2024.days, 29);
  });

  it('handles cycleStartDay = 15 across a year boundary', () => {
    const dec = getCycleForDate('2026-12-20', 15);
    assert.equal(dec.startDate, '2026-12-15');
    assert.equal(dec.endDate, '2027-01-14');
    assert.equal(dec.days, 31);

    const jan = getCycleForDate('2027-01-05', 15);
    assert.equal(jan.startDate, '2026-12-15');
    assert.equal(jan.endDate, '2027-01-14');
    assert.equal(getCycleDayPosition(jan, '2027-01-05'), 22);

    const next = getNextCycle(dec);
    assert.equal(next.startDate, '2027-01-15');
    assert.equal(next.endDate, '2027-02-14');

    const prev = getPreviousCycle(next);
    assert.equal(prev.startDate, '2026-12-15');
    assert.equal(prev.endDate, '2027-01-14');
  });

  it('navigates recent cycles and temporal states accurately', () => {
    const recent = getRecentCycles('2026-04-15', 1, 3, false);
    assert.deepEqual(
      recent.map((c) => c.id),
      ['2026-01-01', '2026-02-01', '2026-03-01']
    );

    const apr = getCycleForDate('2026-04-15', 1);
    assert.equal(getCycleTemporalState(apr, '2026-03-31'), 'future');
    assert.equal(getCycleTemporalState(apr, '2026-04-15'), 'current');
    assert.equal(getCycleTemporalState(apr, '2026-05-01'), 'past');
    assert.equal(getCycleByOffset(apr, -2).id, '2026-02-01');
  });

  it('rejects cycleStartDay outside 1..28', () => {
    assert.throws(() => getCycleForDate('2026-04-01', 0), RangeError);
    assert.throws(() => getCycleForDate('2026-04-01', 29), RangeError);
  });
});

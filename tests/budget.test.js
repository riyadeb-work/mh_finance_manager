import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUDGET_STATUS,
  applyBudgetVersionEdit,
  evaluateAllBudgets,
  evaluateBudget,
  previewRecordImpact,
  suggestBudgetLimit,
  validateCategoryAssignment,
} from '../js/core/budget.js';
import { getCycleForDate } from '../js/core/cycle.js';
import { toPaise } from '../js/core/money.js';

function makeBudget(overrides = {}, versionOverrides = {}) {
  return {
    id: overrides.id ?? 'b-food',
    name: overrides.name ?? 'Food',
    icon: overrides.icon ?? 'restaurant',
    color: overrides.color ?? '#2e7d32',
    order: overrides.order ?? 0,
    archivedFrom: overrides.archivedFrom ?? null,
    deletedAt: overrides.deletedAt ?? null,
    versions: overrides.versions ?? [
      {
        effectiveFrom: '2026-01-01',
        startDate: null,
        categoryIds: ['cat-food'],
        mode: 'monthly',
        amount: toPaise(15000),
        pacing: 'daily',
        rollover: 'spread',
        carryOver: false,
        ...versionOverrides,
      },
    ],
  };
}

function makeRec({ id = 'r1', type = 'expense', amount, categoryId = 'cat-food', date, deletedAt = null }) {
  return { id, type, amount: toPaise(amount), categoryId, date, deletedAt };
}

// April 2026 has 30 days (2026-04-01 .. 2026-04-30)
const CYCLE_30 = getCycleForDate('2026-04-01', 1);
// March 2026 has 31 days (2026-03-01 .. 2026-03-31)
const CYCLE_31 = getCycleForDate('2026-03-01', 1);

describe('budget.js — Section 3 required unit tests', () => {
  it('500/day in cycles of 28, 29, 30, 31 days gives limits 14000, 14500, 15000, 15500', () => {
    const budget = makeBudget({}, {
      effectiveFrom: '2024-01-01',
      mode: 'daily',
      amount: toPaise(500),
    });

    const c28 = getCycleForDate('2026-02-01', 1); // 28 days
    const c29 = getCycleForDate('2024-02-01', 1); // 29 days
    const c30 = getCycleForDate('2026-04-01', 1); // 30 days
    const c31 = getCycleForDate('2026-03-01', 1); // 31 days

    assert.equal(evaluateBudget(budget, c28, [], '2026-02-01').limit, toPaise(14000));
    assert.equal(evaluateBudget(budget, c29, [], '2024-02-01').limit, toPaise(14500));
    assert.equal(evaluateBudget(budget, c30, [], '2026-04-01').limit, toPaise(15000));
    assert.equal(evaluateBudget(budget, c31, [], '2026-03-01').limit, toPaise(15500));
  });

  it('day 1, nothing spent: allowance 500', () => {
    const budget = makeBudget();
    const res = evaluateBudget(budget, CYCLE_30, [], '2026-04-01');
    assert.equal(res.allowance, toPaise(500));
    assert.equal(res.leftToday, toPaise(500));
    assert.equal(res.status, BUDGET_STATUS.ON_TRACK);
  });

  it('day 1 spent 300: left today 200; day 2 allowance 506 (day 1 allowance stays 500)', () => {
    const budget = makeBudget();
    const records = [makeRec({ amount: 300, date: '2026-04-01' })];

    const day1 = evaluateBudget(budget, CYCLE_30, records, '2026-04-01');
    assert.equal(day1.allowance, toPaise(500));
    assert.equal(day1.spentToday, toPaise(300));
    assert.equal(day1.leftToday, toPaise(200));
    assert.equal(day1.tomorrowAllowance, toPaise(506));
    assert.equal(day1.status, BUDGET_STATUS.ON_TRACK);

    const day2 = evaluateBudget(budget, CYCLE_30, records, '2026-04-02');
    assert.equal(day2.allowance, toPaise(506));
    assert.equal(day2.leftToday, toPaise(506));
  });

  it('day 1 spent 700: left today -200; day 2 allowance 493', () => {
    const budget = makeBudget();
    const records = [makeRec({ amount: 700, date: '2026-04-01' })];

    const day1 = evaluateBudget(budget, CYCLE_30, records, '2026-04-01');
    assert.equal(day1.allowance, toPaise(500));
    assert.equal(day1.leftToday, toPaise(-200));
    assert.equal(day1.tomorrowAllowance, toPaise(493));
    assert.equal(day1.status, BUDGET_STATUS.OVER_TODAY);

    const day2 = evaluateBudget(budget, CYCLE_30, records, '2026-04-02');
    assert.equal(day2.allowance, toPaise(493));
  });

  it('monthly 15000, 31 days, day 1: allowance 483', () => {
    const budget = makeBudget();
    const res = evaluateBudget(budget, CYCLE_31, [], '2026-03-01');
    assert.equal(res.limit, toPaise(15000));
    assert.equal(res.allowance, toPaise(483));
  });

  it('day 11, spentBefore 6200: allowance 440', () => {
    const budget = makeBudget();
    const records = [makeRec({ amount: 6200, date: '2026-04-05' })];
    const res = evaluateBudget(budget, CYCLE_30, records, '2026-04-11');
    assert.equal(res.i, 11);
    assert.equal(res.daysLeft, 20);
    assert.equal(res.allowance, toPaise(440));
  });

  it('day 11, spentBefore 5000, future 2000: allowance 400', () => {
    const budget = makeBudget();
    const records = [
      makeRec({ id: 'r1', amount: 5000, date: '2026-04-05' }),
      makeRec({ id: 'r2', amount: 2000, date: '2026-04-20' }),
    ];
    const res = evaluateBudget(budget, CYCLE_30, records, '2026-04-11');
    assert.equal(res.spentBefore, toPaise(5000));
    assert.equal(res.future, toPaise(2000));
    assert.equal(res.pool, toPaise(8000));
    assert.equal(res.allowance, toPaise(400));
  });

  it('day 30, spentBefore 14620.50: allowance 379.50 (exact on last day)', () => {
    const budget = makeBudget();
    const records = [makeRec({ amount: 14620.5, date: '2026-04-25' })];
    const res = evaluateBudget(budget, CYCLE_30, records, '2026-04-30');
    assert.equal(res.daysLeft, 1);
    assert.equal(res.allowance, toPaise(379.5));
    assert.equal(res.leftToday, toPaise(379.5));
  });

  it('day 20, spentBefore 15400: allowance 0, over cycle by 400', () => {
    const budget = makeBudget();
    const records = [makeRec({ amount: 15400, date: '2026-04-10' })];
    const res = evaluateBudget(budget, CYCLE_30, records, '2026-04-20');
    assert.equal(res.allowance, 0);
    assert.equal(res.leftThisCycle, toPaise(-400));
    assert.equal(res.overCycleBy, toPaise(400));
    assert.equal(res.status, BUDGET_STATUS.OVER_CYCLE);
  });

  it('day 10, spentToDate 6200: ahead of pace (expected 5000), forecast 18600', () => {
    const budget = makeBudget();
    const records = [
      makeRec({ id: 'r1', amount: 5800, date: '2026-04-05' }),
      makeRec({ id: 'r2', amount: 400, date: '2026-04-10' }),
    ];
    const res = evaluateBudget(budget, CYCLE_30, records, '2026-04-10');
    assert.equal(res.expected, toPaise(5000));
    assert.equal(res.aheadOfPace, true);
    assert.equal(res.forecast, toPaise(18600));
    assert.equal(res.status, BUDGET_STATUS.AHEAD_OF_PACE);

    // Forecast is hidden before day 4
    const day3 = evaluateBudget(budget, CYCLE_30, [makeRec({ amount: 1000, date: '2026-04-02' })], '2026-04-03');
    assert.equal(day3.forecast, null);
  });
});

describe('budget.js — additional required scenarios', () => {
  it('cycleStartDay = 15 across February (28-day & 29-day) and year boundary', () => {
    const dailyBudget = makeBudget({}, {
      effectiveFrom: '2024-01-01',
      mode: 'daily',
      amount: toPaise(500),
    });

    const febNonLeap = getCycleForDate('2026-02-20', 15);
    const rFeb2026Day1 = evaluateBudget(dailyBudget, febNonLeap, [], '2026-02-15');
    assert.equal(rFeb2026Day1.N, 28);
    assert.equal(rFeb2026Day1.limit, toPaise(14000));
    assert.equal(rFeb2026Day1.allowance, toPaise(500));

    // Day 6 with zero prior spend spreads 14000 over 23 remaining days -> floor(14000/23) = 608
    const rFeb2026 = evaluateBudget(dailyBudget, febNonLeap, [], '2026-02-20');
    assert.equal(rFeb2026.i, 6);
    assert.equal(rFeb2026.daysLeft, 23);
    assert.equal(rFeb2026.allowance, toPaise(608));

    const febLeap = getCycleForDate('2024-02-20', 15);
    const rFeb2024 = evaluateBudget(dailyBudget, febLeap, [], '2024-02-20');
    assert.equal(rFeb2024.N, 29);
    assert.equal(rFeb2024.limit, toPaise(14500));

    const yearBoundary = getCycleForDate('2027-01-05', 15);
    const records = [
      makeRec({ id: 'r1', amount: 3000, date: '2026-12-20' }),
      makeRec({ id: 'r2', amount: 2000, date: '2027-01-02' }),
    ];
    const rYear = evaluateBudget(dailyBudget, yearBoundary, records, '2027-01-05');
    assert.equal(rYear.N, 31);
    assert.equal(rYear.i, 22);
    assert.equal(rYear.daysLeft, 10);
    assert.equal(rYear.limit, toPaise(15500));
    assert.equal(rYear.spentBefore, toPaise(5000));
    // pool = 15500 - 5000 = 10500; 10500 / 10 = 1050
    assert.equal(rYear.allowance, toPaise(1050));
  });

  it('subtracts refunds from spending and ignores income, transfer, and soft-deleted records', () => {
    const budget = makeBudget();
    const records = [
      makeRec({ id: 'r1', type: 'expense', amount: 1000, date: '2026-04-01' }),
      makeRec({ id: 'r2', type: 'refund', amount: 400, date: '2026-04-01' }),
      makeRec({ id: 'r3', type: 'income', amount: 5000, date: '2026-04-01' }),
      makeRec({ id: 'r4', type: 'transfer', amount: 2000, date: '2026-04-01' }),
      makeRec({ id: 'r5', type: 'expense', amount: 900, date: '2026-04-01', deletedAt: '2026-04-01T10:00:00Z' }),
    ];
    const day2 = evaluateBudget(budget, CYCLE_30, records, '2026-04-02');
    assert.equal(day2.spentBefore, toPaise(600));
    // pool = 14400, daysLeft = 29 -> floor(14400 / 29) = 496
    assert.equal(day2.allowance, toPaise(496));
  });

  it('self-corrects on back-dated edits', () => {
    const budget = makeBudget();
    const initialRecords = [makeRec({ id: 'r1', amount: 500, date: '2026-04-02' })];
    const beforeEdit = evaluateBudget(budget, CYCLE_30, initialRecords, '2026-04-05');
    // pool = 14500, daysLeft = 26 -> floor(14500 / 26) = 557
    assert.equal(beforeEdit.allowance, toPaise(557));

    // Back-dated edit changes day 2 expense from 500 to 2500
    const editedRecords = [makeRec({ id: 'r1', amount: 2500, date: '2026-04-02' })];
    const afterEdit = evaluateBudget(budget, CYCLE_30, editedRecords, '2026-04-05');
    // pool = 12500, daysLeft = 26 -> floor(12500 / 26) = 480
    assert.equal(afterEdit.allowance, toPaise(480));
  });

  it('supports mid-cycle startDate in daily and monthly modes and reverts to full cycle next month', () => {
    // April has 30 days. Start from 2026-04-11 -> 20 remaining days.
    const dailyMid = makeBudget({}, {
      effectiveFrom: '2026-04-01',
      startDate: '2026-04-11',
      mode: 'daily',
      amount: toPaise(500),
    });
    const records = [
      makeRec({ id: 'r-before', amount: 4000, date: '2026-04-05' }), // ignored (before startDate)
      makeRec({ id: 'r-on', amount: 200, date: '2026-04-11' }),
    ];

    const resDaily = evaluateBudget(dailyMid, CYCLE_30, records, '2026-04-11');
    assert.equal(resDaily.N, 20);
    assert.equal(resDaily.i, 1);
    assert.equal(resDaily.limit, toPaise(10000)); // 500 * 20
    assert.equal(resDaily.spentBefore, 0);
    assert.equal(resDaily.spentToday, toPaise(200));
    assert.equal(resDaily.allowance, toPaise(500));

    // Monthly mid-cycle: 15000 * 20 / 30 = 10000
    const monthlyMid = makeBudget({}, {
      effectiveFrom: '2026-04-01',
      startDate: '2026-04-11',
      mode: 'monthly',
      amount: toPaise(15000),
    });
    const resMonthly = evaluateBudget(monthlyMid, CYCLE_30, records, '2026-04-11');
    assert.equal(resMonthly.limit, toPaise(10000));
    assert.equal(resMonthly.allowance, toPaise(500));

    // Next cycle (May, 31 days) uses the full cycle
    const may = getCycleForDate('2026-05-01', 1);
    const resMay = evaluateBudget(monthlyMid, may, [], '2026-05-01');
    assert.equal(resMay.N, 31);
    assert.equal(resMay.limit, toPaise(15000));
    assert.equal(resMay.allowance, toPaise(483));
  });

  it('preserves past cycles when editing budget version effective from current cycle start', () => {
    const budget = makeBudget({}, {
      effectiveFrom: '2026-01-01',
      mode: 'monthly',
      amount: toPaise(12000),
    });

    // Edit in April to 15000
    budget.versions = applyBudgetVersionEdit(
      budget.versions,
      {
        ...budget.versions[0],
        amount: toPaise(15000),
      },
      CYCLE_30.startDate
    );

    const marRes = evaluateBudget(budget, CYCLE_31, [], '2026-04-10');
    const aprRes = evaluateBudget(budget, CYCLE_30, [], '2026-04-10');

    assert.equal(marRes.limit, toPaise(12000));
    assert.equal(aprRes.limit, toPaise(15000));
  });

  it('handles rollover "none", pacing "cycle", and carryOver correctly', () => {
    // rollover: 'none' in daily mode
    const noRollDaily = makeBudget({}, { mode: 'daily', amount: toPaise(500), rollover: 'none' });
    const d2 = evaluateBudget(noRollDaily, CYCLE_30, [makeRec({ amount: 100, date: '2026-04-01' })], '2026-04-02');
    assert.equal(d2.allowance, toPaise(500)); // unspent 400 does NOT raise tomorrow's cap

    // rollover: 'none' in monthly mode (31 days, 15000 -> floor(15000/31) = 483)
    const noRollMonthly = makeBudget({}, { mode: 'monthly', amount: toPaise(15000), rollover: 'none' });
    const m2 = evaluateBudget(noRollMonthly, CYCLE_31, [], '2026-03-02');
    assert.equal(m2.allowance, toPaise(483));

    // pacing: 'cycle' (no allowance, no pace warning)
    const rentBudget = makeBudget({ id: 'b-rent', name: 'Rent' }, {
      categoryIds: ['cat-rent'],
      mode: 'monthly',
      amount: toPaise(15000),
      pacing: 'cycle',
    });
    const rentRes = evaluateBudget(
      rentBudget,
      CYCLE_30,
      [makeRec({ categoryId: 'cat-rent', amount: 12000, date: '2026-04-02' })],
      '2026-04-05'
    );
    assert.equal(rentRes.allowance, null);
    assert.equal(rentRes.leftToday, null);
    assert.equal(rentRes.aheadOfPace, false);
    assert.equal(rentRes.status, BUDGET_STATUS.NEAR); // 12000/15000 = 80% >= warnPct

    // carryOver: true carries unused positive amount, never overspend
    const carryBudget = makeBudget({}, {
      effectiveFrom: '2026-03-01',
      mode: 'monthly',
      amount: toPaise(10000),
      carryOver: true,
    });
    const underSpendMar = [makeRec({ amount: 8000, date: '2026-03-15' })];
    const aprWithCarry = evaluateBudget(carryBudget, CYCLE_30, underSpendMar, '2026-04-01');
    assert.equal(aprWithCarry.carryOverAmount, toPaise(2000));
    assert.equal(aprWithCarry.limit, toPaise(12000));

    const overSpendMar = [makeRec({ amount: 12000, date: '2026-03-15' })];
    const aprNoNegCarry = evaluateBudget(carryBudget, CYCLE_30, overSpendMar, '2026-04-01');
    assert.equal(aprNoNegCarry.carryOverAmount, 0);
    assert.equal(aprNoNegCarry.limit, toPaise(10000));
  });

  it('aggregates Home summary, sorts by severity then order, previews impact, validates categories, and suggests limits', () => {
    const bFood = makeBudget({ id: 'b-food', name: 'Food', order: 1 }, { categoryIds: ['cat-food', 'cat-snacks'], amount: toPaise(15000) });
    const bShop = makeBudget({ id: 'b-shop', name: 'Shopping', order: 0 }, { categoryIds: ['cat-shop'], amount: toPaise(6000) });
    const bRent = makeBudget({ id: 'b-rent', name: 'Rent', order: 2 }, { categoryIds: ['cat-rent'], amount: toPaise(20000), pacing: 'cycle' });

    const records = [
      makeRec({ id: 'r1', categoryId: 'cat-food', amount: 700, date: '2026-04-01' }), // OVER_TODAY (500 allowance)
      makeRec({ id: 'r2', categoryId: 'cat-shop', amount: 100, date: '2026-04-01' }), // ON_TRACK (200 allowance)
    ];

    const summary = evaluateAllBudgets([bShop, bFood, bRent], CYCLE_30, records, '2026-04-01');
    // Food (OVER_TODAY) sorts before Shopping (ON_TRACK, order 0) and Rent (ON_TRACK, order 2)
    assert.deepEqual(summary.items.map((x) => x.budgetId), ['b-food', 'b-shop', 'b-rent']);
    // Hero Today totals daily-paced budgets only: 500 + 200 = 700 allowance, 700 + 100 = 800 spent
    assert.equal(summary.heroToday.allowance, toPaise(700));
    assert.equal(summary.heroToday.spentToday, toPaise(800));
    assert.equal(summary.heroToday.leftToday, toPaise(-100));
    assert.equal(summary.alerts.length, 1);
    assert.equal(summary.alerts[0].budgetId, 'b-food');

    // Preview impact
    const preview = previewRecordImpact(
      [bFood, bShop],
      CYCLE_30,
      records,
      { type: 'expense', amount: toPaise(150), categoryId: 'cat-shop', date: '2026-04-01' },
      '2026-04-01'
    );
    assert.equal(preview.after.leftToday, toPaise(-50));
    assert.equal(preview.breaksLimit, true);
    assert.equal(preview.crossedIntoOver, true);

    // Category uniqueness validation
    const check = validateCategoryAssignment([bFood, bShop], ['cat-snacks', 'cat-other'], 'b-shop', CYCLE_30);
    assert.equal(check.valid, false);
    assert.equal(check.conflicts[0].budgetId, 'b-food');

    // Median suggestion from last 3 full cycles (Jan: 10000, Feb: 14000, Mar: 12000 -> median 12000)
    const histRecords = [
      makeRec({ id: 'h1', amount: 10000, date: '2026-01-10' }),
      makeRec({ id: 'h2', amount: 14000, date: '2026-02-10' }),
      makeRec({ id: 'h3', amount: 12000, date: '2026-03-10' }),
    ];
    assert.equal(suggestBudgetLimit(['cat-food'], histRecords, '2026-04-15', 1), toPaise(12000));
  });
});

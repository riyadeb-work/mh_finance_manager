/**
 * Pure Budget Engine for MH Wallet v2.
 * All figures are derived from records in integer paise; never stored.
 * No DOM, no storage, no floating-point rupee arithmetic.
 */

import {
  addDays,
  compareDates,
  diffDays,
  inclusiveDays,
} from './dates.js';
import {
  getPreviousCycle,
  getRecentCycles,
} from './cycle.js';
import {
  assertPaise,
  floorDivToWholeRupee,
} from './money.js';

export const BUDGET_STATUS = Object.freeze({
  OVER_CYCLE: 'OVER_CYCLE',
  OVER_TODAY: 'OVER_TODAY',
  AHEAD_OF_PACE: 'AHEAD_OF_PACE',
  NEAR: 'NEAR',
  ON_TRACK: 'ON_TRACK',
});

export const STATUS_SEVERITY = Object.freeze({
  OVER_CYCLE: 4,
  OVER_TODAY: 3,
  AHEAD_OF_PACE: 2,
  NEAR: 1,
  ON_TRACK: 0,
});

export const DEFAULT_BUDGET_SETTINGS = Object.freeze({
  warnPct: 80,
  paceTolerancePct: 10,
});

const MAX_CARRYOVER_DEPTH = 24;

/**
 * Selects the active version of a budget for a given cycle.
 * Uses the latest version whose effectiveFrom is on or before cycle.endDate.
 * Returns null if the budget is deleted, archived on/before cycle.startDate,
 * or has no version effective on or before cycle.endDate.
 * @param {object} budget
 * @param {{ startDate: string, endDate: string }} cycle
 * @returns {object|null}
 */
export function getBudgetVersionForCycle(budget, cycle) {
  if (!budget || budget.deletedAt) return null;
  if (budget.archivedFrom && compareDates(budget.archivedFrom, cycle.startDate) <= 0) {
    return null;
  }
  const versions = Array.isArray(budget.versions) ? budget.versions : [];
  let chosen = null;
  for (const v of versions) {
    if (!v || !v.effectiveFrom) continue;
    if (compareDates(v.effectiveFrom, cycle.endDate) <= 0) {
      if (!chosen || compareDates(v.effectiveFrom, chosen.effectiveFrom) >= 0) {
        // >= ensures a later edit with the same effectiveFrom wins
        chosen = v;
      }
    }
  }
  if (!chosen) return null;

  // If a mid-cycle startDate is strictly after this cycle's end, not yet active
  if (chosen.startDate && compareDates(chosen.startDate, cycle.endDate) > 0) {
    return null;
  }

  return chosen;
}

/**
 * Computes net spending (expenses minus refunds) in paise for a set of categories
 * across [windowStart, windowEnd], split into spentBefore, spentToday, and future
 * relative to todayStr.
 * @param {Array<object>} records
 * @param {Set<string>} categorySet
 * @param {string} windowStart
 * @param {string} windowEnd
 * @param {string} todayStr
 * @param {'past'|'current'|'future'} state
 */
function aggregateWindowSpending(records, categorySet, windowStart, windowEnd, todayStr, state) {
  let spentBefore = 0;
  let spentToday = 0;
  let future = 0;
  let futureAfterTomorrow = 0;
  const tomorrowStr = state === 'current' ? addDays(todayStr, 1) : null;

  for (const rec of records) {
    if (!rec || rec.deletedAt) continue;
    if (rec.type !== 'expense' && rec.type !== 'refund') continue;
    if (!categorySet.has(rec.categoryId)) continue;
    if (compareDates(rec.date, windowStart) < 0 || compareDates(rec.date, windowEnd) > 0) {
      continue;
    }

    const signed = rec.type === 'expense'
      ? assertPaise(rec.amount, 'record.amount')
      : -assertPaise(rec.amount, 'record.amount');

    if (state === 'past') {
      spentBefore += signed;
    } else if (state === 'future') {
      future += signed;
    } else {
      const cmp = compareDates(rec.date, todayStr);
      if (cmp < 0) {
        spentBefore += signed;
      } else if (cmp === 0) {
        spentToday += signed;
      } else {
        future += signed;
        if (tomorrowStr && compareDates(rec.date, tomorrowStr) > 0) {
          futureAfterTomorrow += signed;
        }
      }
    }
  }

  return { spentBefore, spentToday, future, futureAfterTomorrow };
}

/**
 * Computes today's allowance in paise for a daily-paced budget.
 * @param {object} params
 * @param {number} params.pool
 * @param {number} params.daysLeft
 * @param {number} params.N
 * @param {number} params.limit
 * @param {'daily'|'monthly'} params.mode
 * @param {number} params.amount
 * @param {'spread'|'none'} params.rollover
 * @returns {number}
 */
function computeDailyAllowance({ pool, daysLeft, N, limit, mode, amount, rollover }) {
  if (pool <= 0 || daysLeft <= 0) return 0;

  if (rollover === 'none') {
    const cap = mode === 'daily'
      ? amount
      : floorDivToWholeRupee(limit, N);
    return Math.max(0, Math.min(pool, cap));
  }

  // Default: rollover === 'spread'
  if (daysLeft === 1) {
    return pool; // exact paise on the last day of the cycle
  }
  return floorDivToWholeRupee(pool, daysLeft);
}

/**
 * Resolves budget status using the strict first-match-wins precedence:
 * OVER_CYCLE > OVER_TODAY > AHEAD_OF_PACE > NEAR > ON_TRACK.
 */
function resolveStatus({
  totalSpent,
  limit,
  pacing,
  state,
  leftToday,
  aheadOfPace,
  spentToday,
  allowance,
  warnPct,
}) {
  if (totalSpent > limit) {
    return BUDGET_STATUS.OVER_CYCLE;
  }
  if (pacing === 'daily' && state === 'current' && leftToday !== null && leftToday < 0) {
    return BUDGET_STATUS.OVER_TODAY;
  }
  if (pacing === 'daily' && state === 'current' && aheadOfPace) {
    return BUDGET_STATUS.AHEAD_OF_PACE;
  }

  const nearCycle = limit > 0 && totalSpent * 100 >= limit * warnPct;
  const nearToday =
    pacing === 'daily' &&
    state === 'current' &&
    allowance !== null &&
    allowance > 0 &&
    spentToday * 100 >= allowance * warnPct;

  if (nearCycle || nearToday) {
    return BUDGET_STATUS.NEAR;
  }
  return BUDGET_STATUS.ON_TRACK;
}

/**
 * Evaluates a single budget for a single cycle.
 * Returns null if the budget is not active in this cycle.
 * @param {object} budget
 * @param {object} cycle - Cycle object from js/core/cycle.js
 * @param {Array<object>} records - All records (filtered internally)
 * @param {string} todayStr - Local 'YYYY-MM-DD'
 * @param {object} [settings]
 * @param {number} [settings.warnPct=80]
 * @param {number} [settings.paceTolerancePct=10]
 * @param {number} [_carryDepth=0] - Internal recursion guard for carryOver
 */
export function evaluateBudget(
  budget,
  cycle,
  records,
  todayStr,
  settings = DEFAULT_BUDGET_SETTINGS,
  _carryDepth = 0
) {
  const version = getBudgetVersionForCycle(budget, cycle);
  if (!version) return null;

  const warnPct = settings?.warnPct ?? DEFAULT_BUDGET_SETTINGS.warnPct;
  const paceTolerancePct = settings?.paceTolerancePct ?? DEFAULT_BUDGET_SETTINGS.paceTolerancePct;
  const mode = version.mode || 'monthly';
  const pacing = version.pacing || 'daily';
  const rollover = version.rollover || 'spread';
  const carryOver = Boolean(version.carryOver);
  const amount = assertPaise(version.amount, 'version.amount');

  const fullN = cycle.days ?? inclusiveDays(cycle.startDate, cycle.endDate);
  const hasMidCycleStart =
    Boolean(version.startDate) &&
    compareDates(version.startDate, cycle.startDate) > 0 &&
    compareDates(version.startDate, cycle.endDate) <= 0;

  const effectiveStart = hasMidCycleStart ? version.startDate : cycle.startDate;
  const effectiveEnd = cycle.endDate;
  const N = inclusiveDays(effectiveStart, effectiveEnd);

  let state;
  let i;
  let daysLeft;
  if (compareDates(todayStr, effectiveStart) < 0) {
    state = 'future';
    i = 0;
    daysLeft = N;
  } else if (compareDates(todayStr, effectiveEnd) > 0) {
    state = 'past';
    i = N;
    daysLeft = 0;
  } else {
    state = 'current';
    i = diffDays(effectiveStart, todayStr) + 1;
    daysLeft = N - i + 1;
  }

  // Base limit for this cycle window
  let baseLimit;
  if (mode === 'daily') {
    baseLimit = amount * N;
  } else if (hasMidCycleStart) {
    // Monthly mode mid-cycle start: floor(amount * remaining days / full N) in whole rupees
    baseLimit = floorDivToWholeRupee(amount * N, fullN);
  } else {
    baseLimit = amount;
  }

  // Optional carryOver from previous cycle (unused positive amount only; overspend is not carried)
  let carryOverAmount = 0;
  if (carryOver && _carryDepth < MAX_CARRYOVER_DEPTH) {
    const prevCycle = getPreviousCycle(cycle);
    const prevEval = evaluateBudget(
      budget,
      prevCycle,
      records,
      prevCycle.endDate,
      settings,
      _carryDepth + 1
    );
    if (prevEval && prevEval.leftThisCycle > 0) {
      carryOverAmount = prevEval.leftThisCycle;
    }
  }

  const limit = baseLimit + carryOverAmount;
  const categorySet = new Set(version.categoryIds || []);
  const { spentBefore, spentToday, future, futureAfterTomorrow } = aggregateWindowSpending(
    records,
    categorySet,
    effectiveStart,
    effectiveEnd,
    todayStr,
    state
  );

  const spentToDate = spentBefore + spentToday;
  const totalSpent = spentBefore + spentToday + future;
  const pool = limit - spentBefore - future;
  const leftThisCycle = limit - totalSpent;

  let allowance = null;
  let leftToday = null;
  let tomorrowAllowance = null;
  let expected = null;
  let aheadOfPace = false;
  let forecast = null;

  if (pacing === 'daily' && state === 'current') {
    allowance = computeDailyAllowance({
      pool,
      daysLeft,
      N,
      limit,
      mode,
      amount,
      rollover,
    });
    leftToday = allowance - spentToday;

    if (daysLeft > 1) {
      const tomorrowPool = limit - spentToDate - futureAfterTomorrow;
      tomorrowAllowance = computeDailyAllowance({
        pool: tomorrowPool,
        daysLeft: daysLeft - 1,
        N,
        limit,
        mode,
        amount,
        rollover,
      });
    }

    expected = Math.round((limit * i) / N);
    // Exact integer comparison for spentToDate > expected * (1 + paceTolerancePct / 100)
    // i.e. spentToDate * N * 100 > limit * i * (100 + paceTolerancePct)
    aheadOfPace = spentToDate * N * 100 > limit * i * (100 + paceTolerancePct);

    if (i >= 4) {
      forecast = Math.round((spentToDate * N) / i);
    }
  } else if (pacing === 'daily' && state === 'past') {
    expected = limit;
  }

  const status = resolveStatus({
    totalSpent,
    limit,
    pacing,
    state,
    leftToday,
    aheadOfPace,
    spentToday,
    allowance,
    warnPct,
  });

  const cyclePct = limit > 0 ? Math.round((totalSpent * 100) / limit) : totalSpent > 0 ? 100 : 0;
  const todayPct =
    allowance !== null
      ? allowance > 0
        ? Math.round((spentToday * 100) / allowance)
        : spentToday > 0
          ? 100
          : 0
      : null;

  return {
    budgetId: budget.id,
    name: budget.name,
    icon: budget.icon,
    color: budget.color,
    order: budget.order ?? 0,
    version,
    cycleId: cycle.id,
    effectiveStart,
    effectiveEnd,
    fullN,
    N,
    i,
    daysLeft,
    state,
    mode,
    pacing,
    rollover,
    carryOver,
    baseLimit,
    carryOverAmount,
    limit,
    spentBefore,
    spentToday,
    future,
    spentToDate,
    totalSpent,
    pool,
    allowance,
    leftToday,
    tomorrowAllowance,
    leftThisCycle,
    expected,
    aheadOfPace,
    forecast,
    status,
    severity: STATUS_SEVERITY[status],
    cyclePct,
    todayPct,
    overCycleBy: leftThisCycle < 0 ? -leftThisCycle : 0,
    overTodayBy: leftToday !== null && leftToday < 0 ? -leftToday : 0,
  };
}

/**
 * Evaluates all active budgets for a cycle, sorts cards by severity desc then user order asc,
 * and computes aggregate Hero Today, Cycle Summary, Alerts, and budgeted category set.
 * @param {Array<object>} budgets
 * @param {object} cycle
 * @param {Array<object>} records
 * @param {string} todayStr
 * @param {object} [settings]
 */
export function evaluateAllBudgets(budgets, cycle, records, todayStr, settings = DEFAULT_BUDGET_SETTINGS) {
  const warnPct = settings?.warnPct ?? DEFAULT_BUDGET_SETTINGS.warnPct;
  const paceTolerancePct = settings?.paceTolerancePct ?? DEFAULT_BUDGET_SETTINGS.paceTolerancePct;

  const items = [];
  const budgetedCategoryIds = new Set();

  for (const budget of budgets) {
    const res = evaluateBudget(budget, cycle, records, todayStr, settings);
    if (!res) continue;
    items.push(res);
    for (const cid of res.version.categoryIds || []) {
      budgetedCategoryIds.add(cid);
    }
  }

  // Sort by severity descending, then user order ascending, then name
  items.sort((a, b) => {
    if (b.severity !== a.severity) return b.severity - a.severity;
    if (a.order !== b.order) return a.order - b.order;
    return (a.name || '').localeCompare(b.name || '');
  });

  // Hero Today totals all daily-paced budgets
  const dailyItems = items.filter((it) => it.pacing === 'daily');
  const heroAllowance = dailyItems.reduce((s, it) => s + (it.allowance ?? 0), 0);
  const heroSpentToday = dailyItems.reduce((s, it) => s + it.spentToday, 0);
  const heroLeftToday = heroAllowance - heroSpentToday;
  const hasDailyBudgets = dailyItems.length > 0;
  const heroState = dailyItems[0]?.state ?? (
    compareDates(todayStr, cycle.startDate) < 0
      ? 'future'
      : compareDates(todayStr, cycle.endDate) > 0
        ? 'past'
        : 'current'
  );

  let heroStatus = BUDGET_STATUS.ON_TRACK;
  if (hasDailyBudgets && heroState === 'current') {
    if (heroLeftToday < 0) {
      heroStatus = BUDGET_STATUS.OVER_TODAY;
    } else if (heroAllowance > 0 && heroSpentToday * 100 >= heroAllowance * warnPct) {
      heroStatus = BUDGET_STATUS.NEAR;
    }
  }

  // Cycle summary totals all active budgets
  const totalLimit = items.reduce((s, it) => s + it.limit, 0);
  const totalSpent = items.reduce((s, it) => s + it.totalSpent, 0);
  const totalSpentToDate = items.reduce((s, it) => s + it.spentToDate, 0);
  const totalLeftThisCycle = totalLimit - totalSpent;

  const fullN = cycle.days ?? inclusiveDays(cycle.startDate, cycle.endDate);
  const cycleI =
    compareDates(todayStr, cycle.startDate) < 0
      ? 0
      : compareDates(todayStr, cycle.endDate) > 0
        ? fullN
        : diffDays(cycle.startDate, todayStr) + 1;

  const cycleExpected = cycleI > 0 ? Math.round((totalLimit * cycleI) / fullN) : 0;
  const cycleAheadOfPace =
    heroState === 'current' &&
    cycleI > 0 &&
    totalSpentToDate * fullN * 100 > totalLimit * cycleI * (100 + paceTolerancePct);
  const cycleForecast =
    heroState === 'current' && cycleI >= 4
      ? Math.round((totalSpentToDate * fullN) / cycleI)
      : null;

  let cycleStatus = BUDGET_STATUS.ON_TRACK;
  if (totalSpent > totalLimit) {
    cycleStatus = BUDGET_STATUS.OVER_CYCLE;
  } else if (cycleAheadOfPace) {
    cycleStatus = BUDGET_STATUS.AHEAD_OF_PACE;
  } else if (totalLimit > 0 && totalSpent * 100 >= totalLimit * warnPct) {
    cycleStatus = BUDGET_STATUS.NEAR;
  }

  const alerts = items.filter(
    (it) =>
      it.status === BUDGET_STATUS.OVER_CYCLE ||
      it.status === BUDGET_STATUS.OVER_TODAY ||
      it.status === BUDGET_STATUS.AHEAD_OF_PACE
  );

  return {
    items,
    alerts,
    budgetedCategoryIds,
    heroToday: {
      hasDailyBudgets,
      state: heroState,
      allowance: heroAllowance,
      spentToday: heroSpentToday,
      leftToday: heroLeftToday,
      status: heroStatus,
    },
    cycleSummary: {
      limit: totalLimit,
      totalSpent,
      spentToDate: totalSpentToDate,
      leftThisCycle: totalLeftThisCycle,
      expected: cycleExpected,
      aheadOfPace: cycleAheadOfPace,
      forecast: cycleForecast,
      status: cycleStatus,
      i: cycleI,
      N: fullN,
    },
  };
}

/**
 * Computes the before/after impact of adding (or editing) a draft record
 * for the Add Record live preview.
 * @param {Array<object>} budgets
 * @param {object} cycle
 * @param {Array<object>} existingRecords
 * @param {{ id?: string, type: string, amount: number, categoryId: string, date: string }} draftRecord
 * @param {string} todayStr
 * @param {object} [settings]
 */
export function previewRecordImpact(
  budgets,
  cycle,
  existingRecords,
  draftRecord,
  todayStr,
  settings = DEFAULT_BUDGET_SETTINGS
) {
  if (!draftRecord || (draftRecord.type !== 'expense' && draftRecord.type !== 'refund')) {
    return null;
  }

  const matchingBudget = budgets.find((b) => {
    const v = getBudgetVersionForCycle(b, cycle);
    return v && (v.categoryIds || []).includes(draftRecord.categoryId);
  });

  if (!matchingBudget) return null;

  const before = evaluateBudget(matchingBudget, cycle, existingRecords, todayStr, settings);
  const nextRecords = draftRecord.id
    ? existingRecords.map((r) => (r.id === draftRecord.id ? { ...r, ...draftRecord, deletedAt: null } : r))
    : [...existingRecords, { ...draftRecord, id: '__preview__', deletedAt: null }];

  const after = evaluateBudget(matchingBudget, cycle, nextRecords, todayStr, settings);
  if (!before || !after) return null;

  const breaksLimit =
    after.status === BUDGET_STATUS.OVER_CYCLE ||
    after.status === BUDGET_STATUS.OVER_TODAY;

  return {
    budgetId: matchingBudget.id,
    budgetName: matchingBudget.name,
    before,
    after,
    breaksLimit,
    crossedIntoOver:
      breaksLimit &&
      before.status !== BUDGET_STATUS.OVER_CYCLE &&
      before.status !== BUDGET_STATUS.OVER_TODAY,
  };
}

/**
 * Validates that none of candidateCategoryIds already belong to another active budget
 * in the given cycle.
 * @param {Array<object>} budgets
 * @param {string[]} candidateCategoryIds
 * @param {string|null} excludeBudgetId
 * @param {object} cycle
 * @returns {{ valid: boolean, conflicts: Array<{ categoryId: string, budgetId: string, budgetName: string }> }}
 */
export function validateCategoryAssignment(budgets, candidateCategoryIds, excludeBudgetId, cycle) {
  const candidateSet = new Set(candidateCategoryIds || []);
  const conflicts = [];

  for (const budget of budgets) {
    if (budget.id === excludeBudgetId) continue;
    const version = getBudgetVersionForCycle(budget, cycle);
    if (!version) continue;
    for (const cid of version.categoryIds || []) {
      if (candidateSet.has(cid)) {
        conflicts.push({
          categoryId: cid,
          budgetId: budget.id,
          budgetName: budget.name,
        });
      }
    }
  }

  return {
    valid: conflicts.length === 0,
    conflicts,
  };
}

/**
 * Suggests a monthly budget limit (in integer paise, rounded to nearest 100 rupees or whole rupee)
 * from the median spending of the last 3 full cycles for the given categories.
 * Returns 0 if there is no spending in the last 3 full cycles.
 * @param {string[]} categoryIds
 * @param {Array<object>} records
 * @param {string} referenceDateStr
 * @param {number} [cycleStartDay=1]
 * @returns {number} integer paise
 */
export function suggestBudgetLimit(categoryIds, records, referenceDateStr, cycleStartDay = 1) {
  const catSet = new Set(categoryIds || []);
  if (catSet.size === 0) return 0;

  const fullCycles = getRecentCycles(referenceDateStr, cycleStartDay, 3, false);
  const totals = fullCycles.map((cyc) => {
    let sum = 0;
    for (const rec of records) {
      if (!rec || rec.deletedAt) continue;
      if (rec.type !== 'expense' && rec.type !== 'refund') continue;
      if (!catSet.has(rec.categoryId)) continue;
      if (compareDates(rec.date, cyc.startDate) >= 0 && compareDates(rec.date, cyc.endDate) <= 0) {
        sum += rec.type === 'expense' ? rec.amount : -rec.amount;
      }
    }
    return Math.max(0, sum);
  });

  totals.sort((a, b) => a - b);
  return totals[1]; // median of 3
}

/**
 * Returns a new versions array with an edit applied effective from currentCycleStartDate,
 * leaving past cycles unchanged.
 * @param {Array<object>} existingVersions
 * @param {object} nextVersionFields
 * @param {string} currentCycleStartDate
 * @returns {Array<object>}
 */
export function applyBudgetVersionEdit(existingVersions, nextVersionFields, currentCycleStartDate) {
  const versions = Array.isArray(existingVersions) ? existingVersions.map((v) => ({ ...v })) : [];
  const newVersion = {
    ...nextVersionFields,
    effectiveFrom: currentCycleStartDate,
  };

  const idx = versions.findIndex((v) => v.effectiveFrom === currentCycleStartDate);
  if (idx >= 0) {
    versions[idx] = newVersion;
  } else {
    versions.push(newVersion);
    versions.sort((a, b) => compareDates(a.effectiveFrom, b.effectiveFrom));
  }
  return versions;
}

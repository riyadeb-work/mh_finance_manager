/**
 * Pure Reports & Export Engine for MH Wallet v2 (Section 5).
 * No DOM, no storage. All arithmetic in integer paise.
 *
 * Accounting rules:
 * - Transfers never count as income or expense.
 * - Transfers into Savings or Investment accounts count as savings.
 * - ATM cash (Bank -> Cash) is a transfer, never an expense.
 */

import { evaluateAllBudgets, evaluateBudget, getBudgetVersionForCycle } from './budget.js';
import { getCycleByOffset, getCycleForDate, getRecentCycles, listCycleDates } from './cycle.js';
import {
  addDays,
  compareDates,
  dayOfWeek,
  getIndianFinancialYear,
  isValidDateStr,
  parseDate,
} from './dates.js';
import { toRupees } from './money.js';
import { computeAccountBalance } from '../data/repo.js';

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FORMULA_PREFIX_RE = /^[=+\-@]/;

/**
 * Resolves a report date-range preset into { startDate, endDate, cycles, label }.
 * @param {object} filter
 * @param {string} todayStr
 * @param {number} [cycleStartDay=1]
 * @param {string} [locale='en-IN']
 */
export function resolveReportPeriod(filter, todayStr, cycleStartDay = 1, locale = 'en-IN') {
  const preset = filter?.preset || 'this_cycle';
  const curCycle = getCycleForDate(todayStr, cycleStartDay, locale);

  switch (preset) {
    case 'this_cycle':
      return { startDate: curCycle.startDate, endDate: curCycle.endDate, cycles: [curCycle], label: curCycle.label };
    case 'prev_cycle': {
      const prev = getCycleByOffset(curCycle, -1, locale);
      return { startDate: prev.startDate, endDate: prev.endDate, cycles: [prev], label: prev.label };
    }
    case 'last_3': {
      const cycles = getRecentCycles(todayStr, cycleStartDay, 3, true, locale);
      return { startDate: cycles[0].startDate, endDate: cycles.at(-1).endDate, cycles, label: 'Last 3 cycles' };
    }
    case 'last_6': {
      const cycles = getRecentCycles(todayStr, cycleStartDay, 6, true, locale);
      return { startDate: cycles[0].startDate, endDate: cycles.at(-1).endDate, cycles, label: 'Last 6 cycles' };
    }
    case 'last_12': {
      const cycles = getRecentCycles(todayStr, cycleStartDay, 12, true, locale);
      return { startDate: cycles[0].startDate, endDate: cycles.at(-1).endDate, cycles, label: 'Last 12 cycles' };
    }
    case 'chosen_cycle': {
      const chosenDate = isValidDateStr(filter?.chosenCycleDate) ? filter.chosenCycleDate : todayStr;
      const c = getCycleForDate(chosenDate, cycleStartDay, locale);
      return { startDate: c.startDate, endDate: c.endDate, cycles: [c], label: c.label };
    }
    case 'ytd': {
      const { year } = parseDate(todayStr);
      const startDate = `${year}-01-01`;
      return { startDate, endDate: todayStr, cycles: [curCycle], label: `YTD ${year}` };
    }
    case 'indian_fy': {
      const fy = getIndianFinancialYear(todayStr);
      return { startDate: fy.startDate, endDate: fy.endDate, cycles: [curCycle], label: fy.label };
    }
    case 'custom': {
      const startDate = isValidDateStr(filter?.dateFrom) ? filter.dateFrom : curCycle.startDate;
      const endDate = isValidDateStr(filter?.dateTo) ? filter.dateTo : curCycle.endDate;
      return { startDate, endDate, cycles: [curCycle], label: `${startDate} to ${endDate}` };
    }
    case 'all':
    default:
      return { startDate: null, endDate: null, cycles: [curCycle], label: 'All time' };
  }
}

/**
 * Filters records according to the shared Report filter object.
 */
export function filterReportRecords(records, { accounts = [], categories = [], budgets = [] }, filter, period) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  let budgetCatSet = null;
  if (filter?.budgetId && filter.budgetId !== 'all') {
    const b = budgets.find((x) => x.id === filter.budgetId);
    if (b) {
      budgetCatSet = new Set(b.versions.flatMap((v) => v.categoryIds || []));
    }
  }

  const tagQ = (filter?.tag || '').trim().toLowerCase();
  const payeeQ = (filter?.payee || '').trim().toLowerCase();

  return records
    .filter((r) => {
      if (!r || r.deletedAt) return false;
      if (period.startDate && compareDates(r.date, period.startDate) < 0) return false;
      if (period.endDate && compareDates(r.date, period.endDate) > 0) return false;
      if (filter?.type && filter.type !== 'all' && r.type !== filter.type) return false;
      if (filter?.accountId && filter.accountId !== 'all' && r.accountId !== filter.accountId && r.toAccountId !== filter.accountId) return false;
      if (filter?.accountType && filter.accountType !== 'all') {
        const fromType = accountMap.get(r.accountId)?.type;
        const toType = accountMap.get(r.toAccountId)?.type;
        if (fromType !== filter.accountType && toType !== filter.accountType) return false;
      }
      if (filter?.categoryId && filter.categoryId !== 'all' && r.categoryId !== filter.categoryId) return false;
      if (filter?.group && filter.group !== 'all') {
        const catGroup = categoryMap.get(r.categoryId)?.group;
        if (catGroup !== filter.group) return false;
      }
      if (budgetCatSet && !budgetCatSet.has(r.categoryId)) return false;
      if (tagQ && !(r.tags || []).some((t) => t.toLowerCase().includes(tagQ))) return false;
      if (payeeQ && !(r.payee || '').toLowerCase().includes(payeeQ)) return false;
      if (typeof filter?.minAmount === 'number' && r.amount < filter.minAmount) return false;
      if (typeof filter?.maxAmount === 'number' && r.amount > filter.maxAmount) return false;
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Computes cash flow, savings rate, and 50/30/20 breakdown.
 * Transfers never count as income or expense; transfers into Savings or Investment count as savings.
 */
export function computeCashFlowAnd503020(records, accounts, categories) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  let income = 0;
  let expense = 0;
  let transferSavings = 0;
  let needs = 0;
  let wants = 0;
  let savingsCategorySpend = 0;

  for (const r of records) {
    if (!r || r.deletedAt) continue;
    if (r.type === 'income') {
      income += r.amount;
    } else if (r.type === 'expense' || r.type === 'refund') {
      const signed = r.type === 'expense' ? r.amount : -r.amount;
      expense += signed;
      const group = categoryMap.get(r.categoryId)?.group || 'wants';
      if (group === 'needs') needs += signed;
      else if (group === 'savings') savingsCategorySpend += signed;
      else wants += signed;
    } else if (r.type === 'transfer') {
      const toAcc = accountMap.get(r.toAccountId);
      const fromAcc = accountMap.get(r.accountId);
      if (
        toAcc &&
        (toAcc.type === 'Savings' || toAcc.type === 'Investment') &&
        fromAcc?.type !== 'Savings' &&
        fromAcc?.type !== 'Investment'
      ) {
        transferSavings += r.amount;
      }
    }
  }

  const netCashFlow = income - expense;
  const totalSavings = Math.max(0, savingsCategorySpend + transferSavings);
  const effectiveSavings = Math.max(totalSavings, netCashFlow);
  const savingsRatePct = income > 0 ? Math.round((effectiveSavings * 100) / income) : 0;

  const base503020 = income > 0 ? income : Math.max(1, needs + wants + totalSavings);
  return {
    income,
    expense,
    netCashFlow,
    transferSavings,
    savingsCategorySpend,
    totalSavings,
    savingsRatePct,
    rule503020: {
      needs,
      wants,
      savings: totalSavings,
      needsPct: Math.round((needs * 100) / base503020),
      wantsPct: Math.round((wants * 100) / base503020),
      savingsPct: Math.round((totalSavings * 100) / base503020),
    },
  };
}

/**
 * Computes daily spend vs total daily allowance, days over/under, calendar heatmap, and under-budget streak
 * for the active cycle.
 */
export function computeDailyPerformanceAndHeatmap(budgets, cycle, filteredRecords, todayStr, settings) {
  const dates = listCycleDates(cycle);
  const days = [];
  let daysOver = 0;
  let daysUnder = 0;
  let currentStreak = 0;
  let bestStreak = 0;

  for (const d of dates) {
    const evalDay = evaluateAllBudgets(budgets, cycle, filteredRecords, d, settings);
    const allowance = evalDay.heroToday.hasDailyBudgets ? evalDay.heroToday.allowance : 0;

    // Total expense on this day (from filteredRecords)
    let daySpend = 0;
    for (const r of filteredRecords) {
      if (r.date !== d) continue;
      if (r.type === 'expense') daySpend += r.amount;
      else if (r.type === 'refund') daySpend -= r.amount;
    }

    const budgetedSpend = evalDay.heroToday.hasDailyBudgets ? evalDay.heroToday.spentToday : daySpend;
    const isFuture = compareDates(d, todayStr) > 0;

    let status = 'none';
    if (!isFuture && evalDay.heroToday.hasDailyBudgets) {
      if (budgetedSpend > allowance) {
        status = 'over';
        daysOver += 1;
        currentStreak = 0;
      } else {
        status = budgetedSpend * 100 >= allowance * (settings.warnPct ?? 80) && allowance > 0 ? 'near' : 'under';
        daysUnder += 1;
        currentStreak += 1;
        if (currentStreak > bestStreak) bestStreak = currentStreak;
      }
    } else if (!isFuture && daySpend > 0) {
      status = 'spent';
    }

    days.push({
      date: d,
      dayNum: Number(d.slice(8)),
      weekday: dayOfWeek(d),
      spend: daySpend,
      budgetedSpend,
      allowance,
      status,
      isFuture,
    });
  }

  return { days, daysOver, daysUnder, currentStreak, bestStreak };
}

/**
 * Computes full report bundle obeying the shared filter.
 */
export function buildFullReport({
  records,
  accounts,
  categories,
  budgets,
  goals = [],
  debts = [],
  rent = [],
  settings,
  todayStr,
  filter = { preset: 'this_cycle' },
}) {
  const cycleStartDay = settings.cycleStartDay || 1;
  const locale = settings.locale || 'en-IN';
  const period = resolveReportPeriod(filter, todayStr, cycleStartDay, locale);
  const filtered = filterReportRecords(records, { accounts, categories, budgets }, filter, period);

  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  // 1. Cash flow & 50/30/20
  const cashFlow = computeCashFlowAnd503020(filtered, accounts, categories);

  // 2. Budget vs Actual (for each cycle in period, or current cycle)
  const budgetVsActual = [];
  for (const c of period.cycles) {
    const evalC = evaluateAllBudgets(budgets, c, filtered, c.endDate < todayStr ? c.endDate : todayStr, settings);
    for (const item of evalC.items) {
      budgetVsActual.push({
        cycleId: c.id,
        cycleLabel: c.label,
        budgetId: item.budgetId,
        name: item.name,
        limit: item.limit,
        spent: item.totalSpent,
        left: item.leftThisCycle,
        status: item.status,
      });
    }
  }

  // 3. Daily performance & heatmap (latest cycle in period)
  const focusCycle = period.cycles.at(-1) || getCycleForDate(todayStr, cycleStartDay, locale);
  const dailyPerf = computeDailyPerformanceAndHeatmap(budgets, focusCycle, filtered, todayStr, settings);

  // 4. Category breakdown
  const catTotals = new Map();
  for (const r of filtered) {
    if (r.type !== 'expense' && r.type !== 'refund') continue;
    const signed = r.type === 'expense' ? r.amount : -r.amount;
    const cid = r.categoryId || 'uncategorised';
    catTotals.set(cid, (catTotals.get(cid) || 0) + signed);
  }
  const categoryBreakdown = [...catTotals.entries()]
    .map(([categoryId, amount]) => ({
      categoryId,
      name: categoryMap.get(categoryId)?.name || 'Uncategorised',
      group: categoryMap.get(categoryId)?.group || 'wants',
      amount,
      sharePct: cashFlow.expense > 0 ? Math.round((amount * 100) / cashFlow.expense) : 0,
    }))
    .filter((x) => x.amount !== 0)
    .sort((a, b) => b.amount - a.amount);

  // 5. Cycle-to-cycle comparison (last 6 billing cycles, obeying non-date filters)
  const trendCycles = getRecentCycles(todayStr, cycleStartDay, 6, true, locale);
  const trendRecords = filterReportRecords(
    records,
    { accounts, categories, budgets },
    filter,
    { startDate: trendCycles[0].startDate, endDate: trendCycles.at(-1).endDate }
  );
  const cycleComparison = trendCycles.map((c) => {
    const cRecs = trendRecords.filter((r) => compareDates(r.date, c.startDate) >= 0 && compareDates(r.date, c.endDate) <= 0);
    const cf = computeCashFlowAnd503020(cRecs, accounts, categories);
    return { cycleId: c.id, label: c.label, income: cf.income, expense: cf.expense, net: cf.netCashFlow };
  });

  // 6. Top payees, by account, by tag, weekday pattern
  const payeeMap = new Map();
  const byAccountMap = new Map();
  const byTagMap = new Map();
  const weekdayTotals = [0, 0, 0, 0, 0, 0, 0];

  for (const r of filtered) {
    if (r.type === 'expense' || r.type === 'refund') {
      const signed = r.type === 'expense' ? r.amount : -r.amount;
      const pName = (r.payee || '').trim() || 'Unspecified';
      payeeMap.set(pName, (payeeMap.get(pName) || 0) + signed);

      const accName = accountMap.get(r.accountId)?.name || 'Unknown account';
      byAccountMap.set(accName, (byAccountMap.get(accName) || 0) + signed);

      for (const t of r.tags || []) {
        byTagMap.set(t, (byTagMap.get(t) || 0) + signed);
      }

      weekdayTotals[dayOfWeek(r.date)] += signed;
    }
  }

  const topPayees = [...payeeMap.entries()]
    .map(([payee, amount]) => ({ payee, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 10);

  const byAccount = [...byAccountMap.entries()]
    .map(([accountName, amount]) => ({ accountName, amount }))
    .sort((a, b) => b.amount - a.amount);

  const byTag = [...byTagMap.entries()]
    .map(([tag, amount]) => ({ tag, amount }))
    .sort((a, b) => b.amount - a.amount);

  const weekdayPattern = WEEKDAY_LABELS.map((label, idx) => ({
    weekday: idx,
    label,
    amount: weekdayTotals[idx],
  }));

  // 7. Credit card usage & Net worth over time (6 cycles)
  const creditCards = accounts
    .filter((a) => a.type === 'Credit' && !a.archived)
    .map((cc) => {
      const balance = computeAccountBalance(cc, records);
      const used = balance < 0 ? -balance : 0;
      const utilPct = cc.creditLimit > 0 ? Math.round((used * 100) / cc.creditLimit) : 0;
      return { id: cc.id, name: cc.name, used, limit: cc.creditLimit || 0, utilPct };
    });

  const netWorthSeries = trendCycles.map((c) => {
    const upToEnd = records.filter((r) => !r.deletedAt && compareDates(r.date, c.endDate) <= 0);
    let total = 0;
    for (const acc of accounts) {
      total += computeAccountBalance(acc, upToEnd);
    }
    return { cycleId: c.id, label: c.label, netWorth: total };
  });

  // 8. Rent & HRA summary by Indian Financial Year
  const rentCatIds = new Set(
    categories.filter((c) => c.name.toLowerCase().includes('rent')).map((c) => c.id)
  );
  const hraByFy = new Map();
  for (const r of filtered) {
    if (r.type !== 'expense') continue;
    if (!rentCatIds.has(r.categoryId) && !(r.tags || []).some((t) => t.toLowerCase() === 'rent')) continue;
    const fy = getIndianFinancialYear(r.date);
    const prev = hraByFy.get(fy.label) || { fy: fy.label, totalRent: 0, payments: 0 };
    prev.totalRent += r.amount;
    prev.payments += 1;
    hraByFy.set(fy.label, prev);
  }
  const rentHraSummary = {
    lease: rent[0] || null,
    byFinancialYear: [...hraByFy.values()].sort((a, b) => b.fy.localeCompare(a.fy)),
  };

  // 9. Debts & Goals status
  const goalsStatus = goals.map((g) => {
    const saved = (g.contributions || []).reduce((s, c) => s + (c.amount || 0), 0);
    const pct = g.target > 0 ? Math.round((saved * 100) / g.target) : 0;
    return { id: g.id, name: g.name, target: g.target, saved, remaining: Math.max(0, g.target - saved), pct };
  });

  const debtsStatus = debts.map((d) => {
    const paid = (d.payments || []).reduce((s, p) => s + (p.amount || 0), 0);
    const remaining = d.settled ? 0 : Math.max(0, d.amount - paid);
    return { id: d.id, person: d.person, direction: d.direction, amount: d.amount, paid, remaining, settled: Boolean(d.settled) };
  });

  return {
    period,
    focusCycle,
    filteredRecords: filtered,
    cashFlow,
    budgetVsActual,
    dailyPerf,
    categoryBreakdown,
    cycleComparison,
    topPayees,
    byAccount,
    byTag,
    weekdayPattern,
    creditCards,
    netWorthSeries,
    rentHraSummary,
    goalsStatus,
    debtsStatus,
  };
}

/**
 * Escapes a single CSV cell: prefixes cells starting with = + - @ with an apostrophe,
 * doubles internal quotes, and wraps every field in double quotes.
 * @param {unknown} raw
 * @returns {string}
 */
export function escapeCsvCell(raw) {
  let str = raw === null || raw === undefined ? '' : String(raw);
  if (FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Generates a formula-injection-safe CSV export of records.
 */
export function exportRecordsToCsv(records, accounts, categories) {
  const accountMap = new Map(accounts.map((a) => [a.id, a.name]));
  const categoryMap = new Map(categories.map((c) => [c.id, c.name]));

  const headers = ['Date', 'Type', 'Amount (INR)', 'Category', 'Account', 'To Account', 'Payee', 'Note', 'Tags'];
  const lines = [headers.map(escapeCsvCell).join(',')];

  for (const r of records) {
    const row = [
      r.date,
      r.type,
      toRupees(r.amount).toFixed(2),
      r.categoryId ? (categoryMap.get(r.categoryId) || 'Uncategorised') : '',
      accountMap.get(r.accountId) || '',
      r.toAccountId ? (accountMap.get(r.toAccountId) || '') : '',
      r.payee || '',
      r.note || '',
      (r.tags || []).join('; '),
    ];
    lines.push(row.map(escapeCsvCell).join(','));
  }

  return lines.join('\r\n');
}

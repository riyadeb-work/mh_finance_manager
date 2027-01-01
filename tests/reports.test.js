import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFullReport,
  computeCashFlowAnd503020,
  escapeCsvCell,
  exportRecordsToCsv,
  resolveReportPeriod,
} from '../js/core/reports.js';
import { toPaise } from '../js/core/money.js';

describe('reports.js', () => {
  const accounts = [
    { id: 'acc-bank', name: 'Bank', type: 'Bank', openingBalance: toPaise(50000), archived: false },
    { id: 'acc-cash', name: 'Cash', type: 'Cash', openingBalance: toPaise(2000), archived: false },
    { id: 'acc-sav', name: 'Savings Vault', type: 'Savings', openingBalance: toPaise(10000), archived: false },
    { id: 'acc-cc', name: 'Card', type: 'Credit', openingBalance: 0, creditLimit: toPaise(50000), archived: false },
  ];

  const categories = [
    { id: 'cat-food', name: 'Food', type: 'expense', group: 'needs' },
    { id: 'cat-shop', name: 'Shopping', type: 'expense', group: 'wants' },
    { id: 'cat-rent', name: 'Rent', type: 'expense', group: 'needs' },
    { id: 'cat-sal', name: 'Salary', type: 'income', group: 'income' },
  ];

  const records = [
    { id: 'r1', type: 'income', amount: toPaise(100000), accountId: 'acc-bank', categoryId: 'cat-sal', date: '2026-04-01', payee: 'Employer', note: '', tags: [] },
    { id: 'r2', type: 'expense', amount: toPaise(20000), accountId: 'acc-bank', categoryId: 'cat-rent', date: '2026-04-02', payee: 'Landlord', note: 'April rent', tags: ['rent'] },
    { id: 'r3', type: 'expense', amount: toPaise(5000), accountId: 'acc-cc', categoryId: 'cat-shop', date: '2026-04-03', payee: 'Mall', note: '', tags: ['clothes'] },
    // ATM cash withdrawal: Bank -> Cash (transfer, NOT expense, NOT savings)
    { id: 'r4', type: 'transfer', amount: toPaise(4000), accountId: 'acc-bank', toAccountId: 'acc-cash', categoryId: null, date: '2026-04-04', payee: 'ATM', note: '', tags: [] },
    // Transfer into Savings account: NOT expense, DOES count as savings
    { id: 'r5', type: 'transfer', amount: toPaise(25000), accountId: 'acc-bank', toAccountId: 'acc-sav', categoryId: null, date: '2026-04-05', payee: 'SIP', note: '', tags: [] },
  ];

  it('never counts transfers as income/expense, and counts Savings/Investment transfers as savings', () => {
    const cf = computeCashFlowAnd503020(records, accounts, categories);
    assert.equal(cf.income, toPaise(100000));
    assert.equal(cf.expense, toPaise(25000)); // Rent 20k + Shop 5k (ATM 4k & Savings 25k excluded)
    assert.equal(cf.transferSavings, toPaise(25000));
    assert.equal(cf.rule503020.needs, toPaise(20000));
    assert.equal(cf.rule503020.wants, toPaise(5000));
    assert.equal(cf.rule503020.savings, toPaise(25000));
  });

  it('resolves Indian FY and builds full filtered reports including HRA and credit card usage', () => {
    const fy = resolveReportPeriod({ preset: 'indian_fy' }, '2026-04-15', 1);
    assert.equal(fy.startDate, '2026-04-01');
    assert.equal(fy.endDate, '2027-03-31');

    const report = buildFullReport({
      records,
      accounts,
      categories,
      budgets: [],
      settings: { cycleStartDay: 1, locale: 'en-IN', warnPct: 80, paceTolerancePct: 10 },
      todayStr: '2026-04-10',
      filter: { preset: 'this_cycle' },
    });

    assert.equal(report.rentHraSummary.byFinancialYear[0].fy, 'FY 2026-27');
    assert.equal(report.rentHraSummary.byFinancialYear[0].totalRent, toPaise(20000));
    assert.equal(report.creditCards[0].used, toPaise(5000));
    assert.equal(report.creditCards[0].utilPct, 10);
  });

  it('quotes every CSV field and prefixes formula characters (= + - @) with an apostrophe', () => {
    assert.equal(escapeCsvCell('=SUM(A1:A2)'), `"'=SUM(A1:A2)"`);
    assert.equal(escapeCsvCell('+cmd'), `"'+cmd"`);
    assert.equal(escapeCsvCell('-100'), `"'-100"`);
    assert.equal(escapeCsvCell('@evil'), `"'@evil"`);
    assert.equal(escapeCsvCell('He said "hi"'), `"He said ""hi"""`);

    const csv = exportRecordsToCsv(
      [{ date: '2026-04-01', type: 'expense', amount: toPaise(50), accountId: 'acc-cash', categoryId: 'cat-food', payee: '=HYPERLINK("x")', note: 'Lunch', tags: ['a'] }],
      accounts,
      categories
    );
    const lines = csv.split('\r\n');
    assert.equal(lines.length, 2);
    assert.ok(lines[1].includes(`"'=HYPERLINK(""x"")"`));
  });

  it('builds 6-cycle cash flow and cycle-aligned daily heatmap using cycleStartDay even under this_cycle filter', () => {
    const crossCycleRecords = [
      ...records,
      { id: 'prev-c', type: 'expense', amount: toPaise(1200), accountId: 'acc-bank', categoryId: 'cat-food', date: '2026-02-20', payee: 'Cafe', note: '', tags: [] },
      { id: 'cur-c', type: 'expense', amount: toPaise(800), accountId: 'acc-bank', categoryId: 'cat-food', date: '2026-03-27', payee: 'Grocer', note: '', tags: [] },
    ];
    const report = buildFullReport({
      records: crossCycleRecords,
      accounts,
      categories,
      budgets: [],
      settings: { cycleStartDay: 26, locale: 'en-IN', warnPct: 80, paceTolerancePct: 10 },
      todayStr: '2026-04-02',
      filter: { preset: 'this_cycle' },
    });

    assert.equal(report.focusCycle.startDate, '2026-03-26');
    assert.equal(report.focusCycle.endDate, '2026-04-25');
    assert.equal(report.dailyPerf.days[0].date, '2026-03-26');
    assert.equal(report.dailyPerf.days.at(-1).date, '2026-04-25');
    const prevBar = report.cycleComparison.find((c) => c.cycleId === '2026-01-26');
    assert.equal(prevBar.expense, toPaise(1200));
    const curBar = report.cycleComparison.find((c) => c.cycleId === '2026-03-26');
    assert.equal(curBar.expense, toPaise(25800)); // 20000 + 5000 + 800
  });
});

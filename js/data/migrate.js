/**
 * Migration engine from MH Wallet v1 to v2.
 * Supports localStorage keys (mh_wallet_m3_v2, walletpro_m3_blank_v2),
 * v1 JSON backups, and legacy Firestore users/{uid} documents.
 *
 * Guarantees:
 * - Converts rupees to integer paise via Math.round(amount * 100)
 * - Keeps all v1 IDs and is idempotent (safe to run twice)
 * - Leaves v1 data untouched
 * - Reassigns orphan categories/accounts to 'Uncategorised' / 'Unknown account'
 *   and lists every reassignment in the import report
 * - Verifies record counts and totals by type match before completing
 */

import { isValidDateStr, parseDate, todayStr } from '../core/dates.js';
import { toPaise } from '../core/money.js';
import { DEFAULT_SETTINGS } from './defaults.js';
import { nowIso } from './repo.js';

export const V1_STORAGE_KEYS = Object.freeze([
  'mh_wallet_m3_v2',
  'walletpro_m3_blank_v2',
]);

export const UNCATEGORISED_EXPENSE_ID = 'cat-uncategorised-expense';
export const UNCATEGORISED_INCOME_ID = 'cat-uncategorised-income';
export const UNKNOWN_ACCOUNT_ID = 'acc-unknown';

const VALID_ACCOUNT_TYPES = new Set(['Bank', 'Cash', 'Credit', 'Savings', 'Investment']);
const VALID_RECORD_TYPES = new Set(['expense', 'income', 'transfer', 'refund']);
const VALID_RECURRENCES = new Set(['once', 'weekly', 'monthly', 'quarterly', 'yearly']);

function normalizeAccountType(raw) {
  if (typeof raw !== 'string') return 'Bank';
  const match = [...VALID_ACCOUNT_TYPES].find((t) => t.toLowerCase() === raw.trim().toLowerCase());
  return match || 'Bank';
}

function normalizeRecordType(raw) {
  if (typeof raw !== 'string') return 'expense';
  const lower = raw.trim().toLowerCase();
  if (VALID_RECORD_TYPES.has(lower)) return lower;
  return 'expense';
}

function normalizeCategoryGroup(type, rawGroup) {
  if (type === 'income') return 'income';
  const lower = typeof rawGroup === 'string' ? rawGroup.trim().toLowerCase() : '';
  if (lower === 'needs' || lower === 'wants' || lower === 'savings') return lower;
  return 'wants';
}

function normalizeRecurrence(raw) {
  const lower = typeof raw === 'string' ? raw.trim().toLowerCase() : 'monthly';
  return VALID_RECURRENCES.has(lower) ? lower : 'monthly';
}

function normalizeDebtDirection(raw) {
  const lower = typeof raw === 'string' ? raw.trim().toLowerCase() : 'lent';
  if (lower === 'borrowed' || lower === 'owe' || lower === 'payable' || lower === 'taken') {
    return 'borrowed';
  }
  return 'lent';
}

function safeRupeesToPaise(val) {
  if (val === null || val === undefined || val === '') return 0;
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

function normalizeDateOrFallback(dateStr, fallback) {
  if (typeof dateStr === 'string' && isValidDateStr(dateStr.slice(0, 10))) {
    return dateStr.slice(0, 10);
  }
  return fallback;
}

/**
 * Checks same-origin localStorage for legacy v1 MH Wallet keys without mutating them.
 * @param {Storage} [storage=globalThis.localStorage]
 * @returns {{ key: string, data: object }|null}
 */
export function detectV1LocalStorage(storage = globalThis.localStorage) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  for (const key of V1_STORAGE_KEYS) {
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (isV1Payload(parsed)) {
        return { key, data: parsed };
      }
    } catch {
      // Ignore malformed localStorage entries
    }
  }
  return null;
}

/**
 * Heuristic check for whether a parsed JSON object looks like a v1 MH Wallet payload.
 * @param {unknown} obj
 * @returns {boolean}
 */
export function isV1Payload(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (obj.format === 'mh-wallet-v2-backup' || obj.schemaVersion === 2) return false;
  return (
    Array.isArray(obj.records) ||
    Array.isArray(obj.accounts) ||
    Array.isArray(obj.categories) ||
    Array.isArray(obj.budgets)
  );
}

/**
 * Computes record count and sum of amounts (in paise) grouped by record type.
 * @param {Array<object>} records
 * @param {boolean} [isV1Rupees=false]
 */
export function summarizeRecordsByType(records, isV1Rupees = false) {
  const totals = { expense: 0, income: 0, transfer: 0, refund: 0 };
  let count = 0;
  for (const rec of records || []) {
    if (!rec || rec.deletedAt) continue;
    const type = normalizeRecordType(rec.type);
    const amt = isV1Rupees ? safeRupeesToPaise(rec.amount) : (rec.amount || 0);
    totals[type] = (totals[type] || 0) + amt;
    count += 1;
  }
  return { count, totals };
}

/**
 * Pure transformation of a v1 payload into v2 entities + migration report.
 * Deterministic IDs guarantee that running twice produces identical IDs with no duplicates.
 * @param {object} v1
 * @param {string} [migrationDate=todayStr()]
 */
export function transformV1ToV2(v1, migrationDate = todayStr()) {
  if (!isV1Payload(v1)) {
    throw new TypeError('Input does not match the MH Wallet v1 shape');
  }

  const ts = nowIso();
  const warnings = [];
  const reassignedCategories = [];
  const reassignedAccounts = [];

  // 1. Accounts
  const accounts = [];
  const accountIds = new Set();
  for (let idx = 0; idx < (v1.accounts || []).length; idx++) {
    const a = v1.accounts[idx];
    if (!a || typeof a !== 'object') continue;
    const id = String(a.id || `v1-acc-${idx + 1}`);
    accountIds.add(id);
    accounts.push({
      id,
      name: String(a.name || `Account ${idx + 1}`).trim(),
      type: normalizeAccountType(a.type),
      openingBalance: safeRupeesToPaise(a.initialBalance ?? a.openingBalance ?? 0),
      color: typeof a.color === 'string' && a.color ? a.color : '#1565c0',
      creditLimit: safeRupeesToPaise(a.creditLimit ?? 0),
      statementDay: Number.isInteger(a.statementDay) ? a.statementDay : null,
      dueDay: Number.isInteger(a.dueDay) ? a.dueDay : null,
      archived: Boolean(a.archived),
    });
  }

  // 2. Categories
  const categories = [];
  const categoryMap = new Map();
  for (let idx = 0; idx < (v1.categories || []).length; idx++) {
    const c = v1.categories[idx];
    if (!c || typeof c !== 'object') continue;
    const id = String(c.id || `v1-cat-${idx + 1}`);
    const type = c.type === 'income' ? 'income' : 'expense';
    const cat = {
      id,
      name: String(c.name || `Category ${idx + 1}`).trim(),
      type,
      group: normalizeCategoryGroup(type, c.group),
      icon: typeof c.icon === 'string' && c.icon ? c.icon : 'label',
      color: typeof c.color === 'string' && c.color ? c.color : '#546e7a',
      archived: Boolean(c.archived),
    };
    categories.push(cat);
    categoryMap.set(id, cat);
  }

  let needsUncatExpense = false;
  let needsUncatIncome = false;
  let needsUnknownAccount = false;

  // 3. Records
  const records = [];
  for (let idx = 0; idx < (v1.records || []).length; idx++) {
    const r = v1.records[idx];
    if (!r || typeof r !== 'object') continue;
    const id = String(r.id || `v1-rec-${idx + 1}`);
    const type = normalizeRecordType(r.type);
    const amount = safeRupeesToPaise(r.amount);
    const date = normalizeDateOrFallback(r.date, migrationDate);

    let accountId = r.accountId ? String(r.accountId) : '';
    if (!accountId || !accountIds.has(accountId)) {
      needsUnknownAccount = true;
      reassignedAccounts.push({
        recordId: id,
        field: 'accountId',
        originalId: r.accountId ?? null,
        reassignedTo: UNKNOWN_ACCOUNT_ID,
      });
      accountId = UNKNOWN_ACCOUNT_ID;
    }

    let toAccountId = null;
    if (type === 'transfer') {
      const rawTo = r.toAccountId ? String(r.toAccountId) : '';
      if (!rawTo || !accountIds.has(rawTo)) {
        needsUnknownAccount = true;
        reassignedAccounts.push({
          recordId: id,
          field: 'toAccountId',
          originalId: r.toAccountId ?? null,
          reassignedTo: UNKNOWN_ACCOUNT_ID,
        });
        toAccountId = UNKNOWN_ACCOUNT_ID;
      } else {
        toAccountId = rawTo;
      }
    }

    let categoryId = r.categoryId ? String(r.categoryId) : null;
    if (type !== 'transfer') {
      if (!categoryId || !categoryMap.has(categoryId)) {
        const fallbackCat = type === 'income' ? UNCATEGORISED_INCOME_ID : UNCATEGORISED_EXPENSE_ID;
        if (type === 'income') needsUncatIncome = true;
        else needsUncatExpense = true;
        reassignedCategories.push({
          recordId: id,
          originalId: r.categoryId ?? null,
          reassignedTo: fallbackCat,
        });
        categoryId = fallbackCat;
      }
    } else {
      categoryId = null;
    }

    const tags = Array.isArray(r.tags)
      ? r.tags.map((t) => String(t).trim()).filter(Boolean)
      : [];

    records.push({
      id,
      type,
      amount,
      accountId,
      toAccountId,
      categoryId,
      date,
      payee: typeof r.payee === 'string' ? r.payee.trim() : '',
      note: typeof r.note === 'string' ? r.note.trim() : '',
      tags,
      plannedId: r.plannedId ? String(r.plannedId) : null,
    });
  }

  // Create synthetic fallback account/categories only if referenced
  if (needsUnknownAccount && !accountIds.has(UNKNOWN_ACCOUNT_ID)) {
    accounts.push({
      id: UNKNOWN_ACCOUNT_ID,
      name: 'Unknown account',
      type: 'Cash',
      openingBalance: 0,
      color: '#78909c',
      creditLimit: 0,
      statementDay: null,
      dueDay: null,
      archived: false,
    });
    accountIds.add(UNKNOWN_ACCOUNT_ID);
    warnings.push(
      `${reassignedAccounts.length} record account reference(s) pointed to a missing account and were reassigned to "Unknown account".`
    );
  }

  if (needsUncatExpense && !categoryMap.has(UNCATEGORISED_EXPENSE_ID)) {
    const cat = {
      id: UNCATEGORISED_EXPENSE_ID,
      name: 'Uncategorised',
      type: 'expense',
      group: 'wants',
      icon: 'help_outline',
      color: '#78909c',
      archived: false,
    };
    categories.push(cat);
    categoryMap.set(cat.id, cat);
  }

  if (needsUncatIncome && !categoryMap.has(UNCATEGORISED_INCOME_ID)) {
    const cat = {
      id: UNCATEGORISED_INCOME_ID,
      name: 'Uncategorised',
      type: 'income',
      group: 'income',
      icon: 'help_outline',
      color: '#78909c',
      archived: false,
    };
    categories.push(cat);
    categoryMap.set(cat.id, cat);
  }

  if (reassignedCategories.length > 0) {
    warnings.push(
      `${reassignedCategories.length} record(s) pointed to a missing category and were reassigned to "Uncategorised".`
    );
  }

  // 4. Budgets: each old budget becomes monthly, daily-paced, spread
  const budgets = [];
  const usedBudgetCats = new Set();
  for (let idx = 0; idx < (v1.budgets || []).length; idx++) {
    const b = v1.budgets[idx];
    if (!b || typeof b !== 'object') continue;
    const catId = b.categoryId ? String(b.categoryId) : null;
    if (!catId || usedBudgetCats.has(catId)) {
      warnings.push(`Skipped duplicate or empty v1 budget for category "${catId}".`);
      continue;
    }
    usedBudgetCats.add(catId);
    const cat = categoryMap.get(catId);
    budgets.push({
      id: String(b.id || `v1-budget-${catId}`),
      name: cat?.name || `Budget ${idx + 1}`,
      icon: cat?.icon || 'account_balance_wallet',
      color: cat?.color || '#1565c0',
      order: idx,
      archivedFrom: null,
      versions: [
        {
          effectiveFrom: '2000-01-01',
          startDate: null,
          categoryIds: [catId],
          mode: 'monthly',
          amount: safeRupeesToPaise(b.limit),
          pacing: 'daily',
          rollover: 'spread',
          carryOver: false,
        },
      ],
    });
  }

  // 5. Planned bills
  const planned = [];
  for (let idx = 0; idx < (v1.planned || []).length; idx++) {
    const p = v1.planned[idx];
    if (!p || typeof p !== 'object') continue;
    const dueDate = normalizeDateOrFallback(p.dueDate, migrationDate);
    const anchorDay = parseDate(dueDate).day;
    planned.push({
      id: String(p.id || `v1-planned-${idx + 1}`),
      title: String(p.title || `Bill ${idx + 1}`).trim(),
      amount: safeRupeesToPaise(p.amount),
      dueDate,
      anchorDay,
      accountId: p.accountId && accountIds.has(String(p.accountId)) ? String(p.accountId) : null,
      categoryId: p.categoryId && categoryMap.has(String(p.categoryId)) ? String(p.categoryId) : null,
      recurrence: normalizeRecurrence(p.recurrence),
      status: p.paid ? 'paid' : 'upcoming',
    });
  }

  // 6. Goals (saved becomes one opening contribution)
  const goals = [];
  for (let idx = 0; idx < (v1.goals || []).length; idx++) {
    const g = v1.goals[idx];
    if (!g || typeof g !== 'object') continue;
    const id = String(g.id || `v1-goal-${idx + 1}`);
    const savedPaise = safeRupeesToPaise(g.saved);
    const contributions = savedPaise > 0
      ? [
          {
            id: `${id}-opening`,
            amount: savedPaise,
            date: migrationDate,
            note: 'Opening balance (migrated from v1)',
          },
        ]
      : [];
    goals.push({
      id,
      name: String(g.name || `Goal ${idx + 1}`).trim(),
      target: safeRupeesToPaise(g.target),
      contributions,
    });
  }

  // 7. Debts
  const debts = [];
  for (let idx = 0; idx < (v1.debts || []).length; idx++) {
    const d = v1.debts[idx];
    if (!d || typeof d !== 'object') continue;
    debts.push({
      id: String(d.id || `v1-debt-${idx + 1}`),
      person: String(d.person || 'Unknown').trim(),
      direction: normalizeDebtDirection(d.type ?? d.direction),
      amount: safeRupeesToPaise(d.amount),
      payments: [],
      note: typeof d.note === 'string' ? d.note.trim() : '',
      settled: Boolean(d.settled),
    });
  }

  // 8. Rent
  const rent = [];
  if (v1.rent && typeof v1.rent === 'object') {
    const r = v1.rent;
    const hasRentData =
      Number(r.monthlyRent) > 0 ||
      Number(r.maintenance) > 0 ||
      Number(r.securityDeposit) > 0 ||
      Boolean(r.landlordName) ||
      (Array.isArray(r.items) && r.items.length > 0);
    if (hasRentData) {
      rent.push({
        id: 'main',
        monthlyRent: safeRupeesToPaise(r.monthlyRent),
        maintenance: safeRupeesToPaise(r.maintenance),
        securityDeposit: safeRupeesToPaise(r.securityDeposit),
        accountId: r.accountId && accountIds.has(String(r.accountId)) ? String(r.accountId) : null,
        landlordName: typeof r.landlordName === 'string' ? r.landlordName.trim() : '',
        landlordPan: typeof r.landlordPan === 'string' ? r.landlordPan.trim() : '',
        leaseStart: isValidDateStr(r.leaseStart) ? r.leaseStart : null,
        leaseEnd: isValidDateStr(r.leaseEnd) ? r.leaseEnd : null,
        escalationPct: Number.isFinite(Number(r.escalationPct)) ? Number(r.escalationPct) : 0,
        checklist: Array.isArray(r.items)
          ? r.items.map((item, idx) => ({
              id: String(item.id || `v1-rent-item-${idx + 1}`),
              title: String(item.title || `Item ${idx + 1}`).trim(),
              cost: safeRupeesToPaise(item.cost),
              done: Boolean(item.done),
            }))
          : [],
      });
    }
  }

  // 9. Settings
  const cycleStartDay = Number.isInteger(v1.cycleStartDay) && v1.cycleStartDay >= 1 && v1.cycleStartDay <= 28
    ? v1.cycleStartDay
    : DEFAULT_SETTINGS.cycleStartDay;

  const settings = {
    ...DEFAULT_SETTINGS,
    currency: typeof v1.currency === 'string' && v1.currency.trim() ? v1.currency.trim() : DEFAULT_SETTINGS.currency,
    cycleStartDay,
    defaultAccountId: accounts[0]?.id || DEFAULT_SETTINGS.defaultAccountId,
  };

  // Device-only theme preference (never synced)
  const deviceTheme = typeof v1.darkMode === 'boolean' ? (v1.darkMode ? 'dark' : 'light') : null;

  // Verify record count and totals by type before returning
  const sourceSummary = summarizeRecordsByType(v1.records || [], true);
  const migratedSummary = summarizeRecordsByType(records, false);

  const totalsMatch =
    sourceSummary.count === migratedSummary.count &&
    sourceSummary.totals.expense === migratedSummary.totals.expense &&
    sourceSummary.totals.income === migratedSummary.totals.income &&
    sourceSummary.totals.transfer === migratedSummary.totals.transfer &&
    sourceSummary.totals.refund === migratedSummary.totals.refund;

  return {
    entities: {
      settings: [settings],
      accounts,
      categories,
      records,
      budgets,
      planned,
      goals,
      debts,
      rent,
    },
    deviceTheme,
    report: {
      migratedAt: ts,
      counts: {
        accounts: accounts.length,
        categories: categories.length,
        records: records.length,
        budgets: budgets.length,
        planned: planned.length,
        goals: goals.length,
        debts: debts.length,
        rent: rent.length,
      },
      sourceRecordCount: sourceSummary.count,
      migratedRecordCount: migratedSummary.count,
      sourceTotalsByType: sourceSummary.totals,
      migratedTotalsByType: migratedSummary.totals,
      totalsMatch,
      reassignedCategories,
      reassignedAccounts,
      warnings,
    },
  };
}

/**
 * Executes a v1 -> v2 migration into the repository.
 * Safe to run twice (idempotent by preserved v1 IDs) and leaves v1 sources untouched.
 * Throws if post-migration verification of record counts and totals by type fails.
 * @param {object} repo
 * @param {object} v1Data
 * @param {object} [options]
 * @param {'merge'|'replace'} [options.mode='merge']
 * @param {string} [options.migrationDate]
 */
export async function migrateV1Data(repo, v1Data, { mode = 'merge', migrationDate = todayStr() } = {}) {
  const { entities, deviceTheme, report } = transformV1ToV2(v1Data, migrationDate);

  if (!report.totalsMatch) {
    throw new Error('v1 migration aborted: transformed totals do not match source totals');
  }

  if (mode === 'replace') {
    for (const store of Object.keys(entities)) {
      await repo.db.clear(store);
    }
  }

  for (const [collection, items] of Object.entries(entities)) {
    if (items.length > 0) {
      await repo.saveMany(collection, items);
    }
  }

  if (deviceTheme) {
    await repo.setMeta('theme', deviceTheme);
  }
  await repo.setMeta('v1MigratedAt', report.migratedAt);

  // Post-write verification against IndexedDB for the imported record IDs
  const importedIdSet = new Set(entities.records.map((r) => r.id));
  const storedRecords = (await repo.list('records')).filter((r) => importedIdSet.has(r.id));
  const storedSummary = summarizeRecordsByType(storedRecords, false);

  const verifiedInDb =
    storedSummary.count === report.sourceRecordCount &&
    storedSummary.totals.expense === report.sourceTotalsByType.expense &&
    storedSummary.totals.income === report.sourceTotalsByType.income &&
    storedSummary.totals.transfer === report.sourceTotalsByType.transfer &&
    storedSummary.totals.refund === report.sourceTotalsByType.refund;

  if (!verifiedInDb) {
    throw new Error('v1 migration verification failed: stored IndexedDB totals do not match source totals');
  }

  return {
    ok: true,
    mode,
    report: {
      ...report,
      verifiedInDb,
    },
  };
}

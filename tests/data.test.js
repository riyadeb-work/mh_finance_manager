import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDatabase } from '../js/data/db.js';
import {
  computeAccountBalance,
  createRepository,
  factoryResetLocal,
  findLikelyDuplicateRecord,
  forceDeleteAccount,
  forceDeleteCategory,
  sortCategories,
} from '../js/data/repo.js';
import {
  UNCATEGORISED_EXPENSE_ID,
  UNKNOWN_ACCOUNT_ID,
  detectV1LocalStorage,
  migrateV1Data,
} from '../js/data/migrate.js';
import {
  BACKUP_FORMAT,
  exportBackup,
  previewImport,
  restoreBackup,
  validateBackupSchema,
} from '../js/data/backup.js';
import { toPaise } from '../js/core/money.js';

function makeV1Sample() {
  return {
    currency: 'INR',
    cycleStartDay: 15,
    darkMode: true,
    accounts: [
      { id: 'v1-bank', name: 'HDFC Bank', type: 'Bank', initialBalance: 50000, color: '#1565c0', creditLimit: 0, statementDay: null, dueDay: null },
      { id: 'v1-cash', name: 'Cash', type: 'Cash', initialBalance: 2500.5, color: '#2e7d32', creditLimit: 0, statementDay: null, dueDay: null },
      { id: 'v1-cc', name: 'Millennia Card', type: 'Credit', initialBalance: 0, color: '#6a1b9a', creditLimit: 100000, statementDay: 18, dueDay: 7 },
    ],
    categories: [
      { id: 'v1-food', name: 'Food', type: 'expense', group: 'needs', icon: 'restaurant', color: '#e65100' },
      { id: 'v1-salary', name: 'Salary', type: 'income', group: 'income', icon: 'payments', color: '#2e7d32' },
    ],
    records: [
      { id: 'v1-r1', type: 'income', amount: 85000, accountId: 'v1-bank', categoryId: 'v1-salary', date: '2026-03-01', payee: 'Employer', note: 'March salary', tags: ['salary'] },
      { id: 'v1-r2', type: 'expense', amount: 379.5, accountId: 'v1-cc', categoryId: 'v1-food', date: '2026-03-05', payee: 'Swiggy', note: 'Lunch', tags: ['lunch', 'office'] },
      { id: 'v1-r3', type: 'refund', amount: 79.5, accountId: 'v1-cc', categoryId: 'v1-food', date: '2026-03-06', payee: 'Swiggy', note: 'Missing item', tags: [] },
      { id: 'v1-r4', type: 'transfer', amount: 2000, accountId: 'v1-bank', toAccountId: 'v1-cash', date: '2026-03-07', payee: 'ATM', note: 'Cash withdrawal', tags: [] },
      // Orphan category & orphan account to test reassignment reporting
      { id: 'v1-r5', type: 'expense', amount: 450, accountId: 'deleted-acc-99', categoryId: 'deleted-cat-99', date: '2026-03-10', payee: 'Corner Shop', note: '', tags: [] },
    ],
    budgets: [
      { id: 'v1-b1', categoryId: 'v1-food', limit: 15000 },
    ],
    planned: [
      { id: 'v1-p1', title: 'Broadband', amount: 999, dueDate: '2026-03-31', accountId: 'v1-bank', categoryId: 'v1-food', recurrence: 'monthly', paid: false },
    ],
    goals: [
      { id: 'v1-g1', name: 'Emergency Fund', target: 300000, saved: 75000 },
    ],
    debts: [
      { id: 'v1-d1', person: 'Amit', type: 'lent', amount: 1500, note: 'Dinner split', settled: false },
    ],
    rent: {
      monthlyRent: 18000,
      maintenance: 2000,
      securityDeposit: 50000,
      accountId: 'v1-bank',
      landlordName: 'R. Sharma',
      landlordPan: 'ABCDE1234F',
      leaseStart: '2026-01-01',
      leaseEnd: '2026-11-30',
      escalationPct: 5,
      items: [{ id: 'v1-ri1', title: 'Key handover', cost: 0, done: true }],
    },
  };
}

describe('repo.js & db.js', () => {
  it('seeds a fresh install once with Cash account and default v1 categories', async () => {
    const repo = createRepository(createMemoryDatabase());
    const first = await repo.seedIfEmpty();
    assert.equal(first.seeded, true);
    assert.equal(first.accountsCount, 1);
    assert.ok(first.categoriesCount >= 15);

    const second = await repo.seedIfEmpty();
    assert.equal(second.seeded, false);

    const accounts = await repo.list('accounts');
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].name, 'Cash');
    assert.equal(accounts[0].type, 'Cash');
  });

  it('tracks UUIDs, timestamps, soft deletes, restore, and outbox entries', async () => {
    const repo = createRepository(createMemoryDatabase());
    const saved = await repo.save('records', {
      type: 'expense',
      amount: toPaise(300),
      accountId: 'acc-cash',
      categoryId: 'cat-food',
      date: '2026-04-01',
      payee: 'Cafe',
      note: '',
      tags: [],
    });

    assert.ok(saved.id && saved.id.length >= 32);
    assert.ok(saved.createdAt);
    assert.equal(saved.deletedAt, null);

    let outbox = await repo.getOutbox();
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].key, `records/${saved.id}`);

    // Soft delete keeps tombstone and updates outbox
    await repo.softDelete('records', saved.id);
    assert.equal((await repo.list('records')).length, 0);
    assert.equal((await repo.list('records', { includeDeleted: true })).length, 1);

    // Restore brings it back (Undo)
    await repo.restore('records', saved.id);
    assert.equal((await repo.list('records')).length, 1);

    // Device-only meta never enters outbox
    await repo.setMeta('theme', 'dark');
    assert.equal(await repo.getMeta('theme'), 'dark');
    outbox = await repo.getOutbox();
    assert.equal(outbox.some((o) => o.collection === 'meta'), false);
  });

  it('archives instead of deleting accounts/categories referenced by records, and derives balances', async () => {
    const repo = createRepository(createMemoryDatabase());
    const bank = await repo.save('accounts', { id: 'acc-bank', name: 'Bank', type: 'Bank', openingBalance: toPaise(10000), color: '#000', archived: false });
    const cash = await repo.save('accounts', { id: 'acc-cash', name: 'Cash', type: 'Cash', openingBalance: toPaise(500), color: '#000', archived: false });
    const food = await repo.save('categories', { id: 'cat-food', name: 'Food', type: 'expense', group: 'needs', icon: 'restaurant', color: '#000', archived: false });

    const r1 = await repo.save('records', { type: 'expense', amount: toPaise(300), accountId: 'acc-cash', categoryId: 'cat-food', date: '2026-04-01' });
    const r2 = await repo.save('records', { type: 'transfer', amount: toPaise(2000), accountId: 'acc-bank', toAccountId: 'acc-cash', categoryId: null, date: '2026-04-01' });
    const r3 = await repo.save('records', { type: 'refund', amount: toPaise(50), accountId: 'acc-cash', categoryId: 'cat-food', date: '2026-04-01' });

    const allRecs = [r1, r2, r3];
    assert.equal(computeAccountBalance(bank, allRecs), toPaise(8000));
    assert.equal(computeAccountBalance(cash, allRecs), toPaise(2250)); // 500 - 300 + 2000 + 50

    // Attempt to delete referenced account and category -> archived instead
    const resAcc = await repo.softDelete('accounts', 'acc-cash');
    assert.equal(resAcc.archived, true);
    assert.equal(resAcc.deletedAt, null);

    const resCat = await repo.softDelete('categories', 'cat-food');
    assert.equal(resCat.archived, true);
    assert.equal(resCat.deletedAt, null);

    // Duplicate detection
    const dup = findLikelyDuplicateRecord(
      { type: 'expense', amount: toPaise(300), categoryId: 'cat-food', date: '2026-04-01' },
      allRecs
    );
    assert.equal(dup.id, r1.id);
  });

  it('sorts categories by sortOrder with name tie-breaker and resets locally without losing device prefs', async () => {
    const sorted = sortCategories([
      { id: 'c3', name: 'Travel' },
      { id: 'c1', name: 'Rent', sortOrder: 1 },
      { id: 'c2', name: 'Food', sortOrder: 0 },
      { id: 'c4', name: 'Bills' },
    ]);
    assert.deepEqual(sorted.map((c) => c.id), ['c2', 'c1', 'c4', 'c3']);

    const repo = createRepository(createMemoryDatabase());
    await repo.seedIfEmpty();
    await repo.setMeta('theme', 'dark');
    await repo.setMeta('autoSyncEnabled', false);
    await repo.updateSettings({ monthlyCycleLimit: toPaise(50000), cycleStartDay: 10 });
    await repo.save('records', {
      type: 'expense',
      amount: toPaise(1200),
      accountId: 'acc-cash',
      categoryId: 'cat-food',
      date: '2026-04-01',
    });

    await factoryResetLocal(repo);
    assert.equal((await repo.list('records')).length, 0);
    assert.equal((await repo.list('accounts')).length, 1);
    assert.equal((await repo.getOutbox()).length, 0);
    const s = await repo.getSettings();
    assert.equal(s.cycleStartDay, 1);
    assert.equal(s.monthlyCycleLimit, 0);
    assert.equal(await repo.getMeta('theme'), 'dark');
    assert.equal(await repo.getMeta('autoSyncEnabled'), false);
  });

  it('forceDeleteCategory deletes unused and referenced categories with reassignment and budget cleanup', async () => {
    const repo = createRepository(createMemoryDatabase());
    await repo.save('categories', { id: 'c-food', name: 'Food', type: 'expense', group: 'needs', icon: 'restaurant', color: '#000', archived: false });
    await repo.save('categories', { id: 'c-other', name: 'Other', type: 'expense', group: 'wants', icon: 'label', color: '#000', archived: false });
    await repo.save('categories', { id: 'c-unused', name: 'Unused', type: 'expense', group: 'wants', icon: 'label', color: '#000', archived: false });

    await repo.save('records', { id: 'r1', type: 'expense', amount: toPaise(200), accountId: 'acc-cash', categoryId: 'c-food', date: '2026-04-01' });
    await repo.save('planned', { id: 'p1', title: 'Tiffin', amount: toPaise(100), dueDate: '2026-04-05', accountId: 'acc-cash', categoryId: 'c-food', recurrence: 'monthly', status: 'pending' });
    await repo.save('budgets', { id: 'b1', name: 'Dining', order: 0, versions: [{ effectiveFrom: '2026-04-01', categoryIds: ['c-food'], mode: 'monthly', amount: toPaise(5000), pacing: 'cycle', rollover: 'none' }] });

    const unusedRes = await forceDeleteCategory(repo, 'c-unused');
    assert.ok(unusedRes.deleted.deletedAt);
    assert.equal((await repo.list('categories')).some((c) => c.id === 'c-unused'), false);

    const refRes = await forceDeleteCategory(repo, 'c-food', { reassignToId: 'c-other' });
    assert.ok(refRes.deleted.deletedAt);
    assert.equal(refRes.reassignedRecordsCount, 1);
    assert.equal((await repo.getById('records', 'r1')).categoryId, 'c-other');
    assert.equal((await repo.getById('planned', 'p1')).categoryId, 'c-other');
    assert.deepEqual((await repo.getById('budgets', 'b1')).versions[0].categoryIds, ['c-other']);
    assert.equal((await repo.list('categories')).some((c) => c.id === 'c-food'), false);
    assert.equal((await repo.getOutbox()).some((o) => o.key === 'categories/c-food'), true);
  });

  it('forceDeleteAccount deletes unused and referenced accounts with reassignment and defaultAccountId update', async () => {
    const repo = createRepository(createMemoryDatabase());
    await repo.save('accounts', { id: 'a-old', name: 'Old Bank', type: 'Bank', openingBalance: 0, color: '#000', archived: false });
    await repo.save('accounts', { id: 'a-new', name: 'New Bank', type: 'Bank', openingBalance: 0, color: '#000', archived: false });
    await repo.save('accounts', { id: 'a-unused', name: 'Unused', type: 'Cash', openingBalance: 0, color: '#000', archived: false });
    await repo.updateSettings({ defaultAccountId: 'a-old' });

    await repo.save('records', { id: 'r1', type: 'expense', amount: toPaise(500), accountId: 'a-old', categoryId: 'c1', date: '2026-04-01' });
    await repo.save('records', { id: 'r2', type: 'transfer', amount: toPaise(300), accountId: 'a-new', toAccountId: 'a-old', categoryId: null, date: '2026-04-02' });
    await repo.save('planned', { id: 'p1', title: 'EMI', amount: toPaise(1000), dueDate: '2026-04-10', accountId: 'a-old', categoryId: 'c1', recurrence: 'monthly', status: 'pending' });
    await repo.save('rent', { id: 'main', monthlyRent: toPaise(15000), accountId: 'a-old' });

    const unusedRes = await forceDeleteAccount(repo, 'a-unused');
    assert.ok(unusedRes.deleted.deletedAt);
    assert.equal((await repo.list('accounts')).some((a) => a.id === 'a-unused'), false);

    const res = await forceDeleteAccount(repo, 'a-old', { reassignToId: 'a-new' });
    assert.ok(res.deleted.deletedAt);
    assert.equal(res.reassignedRecordsCount, 2);
    assert.equal((await repo.getById('records', 'r1')).accountId, 'a-new');
    assert.equal((await repo.getById('records', 'r2')).toAccountId, 'a-new');
    assert.equal((await repo.getById('planned', 'p1')).accountId, 'a-new');
    assert.equal((await repo.getById('rent', 'main')).accountId, 'a-new');
    assert.equal((await repo.getSettings()).defaultAccountId, 'a-new');
    assert.equal((await repo.getOutbox()).some((o) => o.key === 'accounts/a-old'), true);
  });
});

describe('migrate.js — v1 migration', () => {
  it('migrates a full v1 backup with matching totals, orphan reporting, and idempotency', async () => {
    const repo = createRepository(createMemoryDatabase());
    const v1 = makeV1Sample();

    const first = await migrateV1Data(repo, v1, { migrationDate: '2026-03-15' });
    assert.equal(first.ok, true);
    assert.equal(first.report.totalsMatch, true);
    assert.equal(first.report.verifiedInDb, true);
    assert.equal(first.report.sourceRecordCount, 5);
    assert.equal(first.report.migratedRecordCount, 5);
    assert.equal(first.report.migratedTotalsByType.income, toPaise(85000));
    assert.equal(first.report.migratedTotalsByType.expense, toPaise(829.5)); // 379.5 + 450
    assert.equal(first.report.migratedTotalsByType.refund, toPaise(79.5));
    assert.equal(first.report.migratedTotalsByType.transfer, toPaise(2000));

    // Orphan references reassigned and listed in report
    assert.equal(first.report.reassignedCategories.length, 1);
    assert.equal(first.report.reassignedCategories[0].reassignedTo, UNCATEGORISED_EXPENSE_ID);
    assert.equal(first.report.reassignedAccounts.length, 1);
    assert.equal(first.report.reassignedAccounts[0].reassignedTo, UNKNOWN_ACCOUNT_ID);

    // Old budget -> monthly, daily-paced, spread
    const budgets = await repo.list('budgets');
    assert.equal(budgets.length, 1);
    assert.equal(budgets[0].id, 'v1-b1');
    assert.equal(budgets[0].versions[0].mode, 'monthly');
    assert.equal(budgets[0].versions[0].pacing, 'daily');
    assert.equal(budgets[0].versions[0].rollover, 'spread');
    assert.equal(budgets[0].versions[0].amount, toPaise(15000));

    // Goal saved -> one opening contribution
    const goals = await repo.list('goals');
    assert.equal(goals[0].contributions.length, 1);
    assert.equal(goals[0].contributions[0].amount, toPaise(75000));

    // Planned anchorDay preserved from 2026-03-31
    const planned = await repo.list('planned');
    assert.equal(planned[0].anchorDay, 31);

    // Rent checklist converted
    const rent = await repo.list('rent');
    assert.equal(rent[0].monthlyRent, toPaise(18000));
    assert.equal(rent[0].checklist.length, 1);

    // darkMode goes to device-only meta, not synced settings
    assert.equal(await repo.getMeta('theme'), 'dark');
    const settings = await repo.getSettings();
    assert.equal(settings.cycleStartDay, 15);
    assert.equal('darkMode' in settings, false);

    // Safe to run twice (idempotent, zero duplicates)
    const second = await migrateV1Data(repo, v1, { migrationDate: '2026-03-15' });
    assert.equal(second.ok, true);
    assert.equal((await repo.list('records')).length, 5);
    assert.equal((await repo.list('accounts')).length, 4); // 3 v1 + Unknown account
    assert.equal((await repo.list('budgets')).length, 1);
    assert.equal((await repo.list('goals'))[0].contributions.length, 1);
  });

  it('detects v1 localStorage keys without modifying them', () => {
    const v1Json = JSON.stringify(makeV1Sample());
    const store = new Map([['mh_wallet_m3_v2', v1Json]]);
    const mockStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: () => { throw new Error('Must not mutate localStorage'); },
      removeItem: () => { throw new Error('Must not remove localStorage'); },
    };
    const found = detectV1LocalStorage(mockStorage);
    assert.equal(found.key, 'mh_wallet_m3_v2');
    assert.equal(found.data.records.length, 5);
    assert.equal(store.get('mh_wallet_m3_v2'), v1Json);
  });
});

describe('backup.js — validation, preview, export, and safe restore', () => {
  it('validates schemas and previews counts + date range for v1 and v2 backups', async () => {
    assert.equal(validateBackupSchema({ hello: 'world' }).valid, false);
    assert.equal(
      validateBackupSchema({
        format: BACKUP_FORMAT,
        schemaVersion: 2,
        data: { records: [{ id: 'r1', type: 'expense', amount: 12.5, date: '2026-04-01' }] },
      }).valid,
      false
    );

    const v1Preview = previewImport(makeV1Sample());
    assert.equal(v1Preview.valid, true);
    assert.equal(v1Preview.format, 'v1');
    assert.equal(v1Preview.counts.records, 5);
    assert.deepEqual(v1Preview.dateRange, { earliest: '2026-03-01', latest: '2026-03-10' });
  });

  it('exports v2 backup, captures a safety backup before restore, and supports merge & replace', async () => {
    const repo1 = createRepository(createMemoryDatabase());
    await migrateV1Data(repo1, makeV1Sample(), { migrationDate: '2026-03-15' });

    const exported = await exportBackup(repo1);
    assert.equal(exported.format, BACKUP_FORMAT);
    assert.ok(await repo1.getMeta('lastBackupAt'));

    const v2Preview = previewImport(exported);
    assert.equal(v2Preview.valid, true);
    assert.equal(v2Preview.format, 'v2');
    assert.equal(v2Preview.counts.records, 5);

    // Restore into a second repo that already has a local record
    const repo2 = createRepository(createMemoryDatabase());
    await repo2.seedIfEmpty();
    const localRec = await repo2.save('records', {
      id: 'local-only-rec',
      type: 'expense',
      amount: toPaise(100),
      accountId: 'acc-cash',
      categoryId: 'cat-food',
      date: '2026-04-01',
    });

    let capturedSafety = null;
    const merged = await restoreBackup(repo2, exported, {
      mode: 'merge',
      onSafetyBackup: (b) => { capturedSafety = b; },
    });
    assert.equal(merged.ok, true);
    assert.ok(capturedSafety);
    assert.equal(capturedSafety.data.records.some((r) => r.id === localRec.id), true);
    // Merge kept local-only-rec + 5 imported records = 6
    assert.equal((await repo2.list('records')).length, 6);

    // Replace wipes local-only-rec and leaves only the 5 backup records
    const replaced = await restoreBackup(repo2, exported, { mode: 'replace' });
    assert.equal(replaced.ok, true);
    assert.equal((await repo2.list('records')).length, 5);
  });
});

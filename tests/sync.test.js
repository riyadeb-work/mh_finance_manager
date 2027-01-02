import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDatabase } from '../js/data/db.js';
import { createRepository } from '../js/data/repo.js';
import {
  forcePullWithAdapter,
  forcePushWithAdapter,
  formatCloudUser,
  formatSyncError,
  loadFirebaseConfig,
  reconcileEntity,
  reconcileSettings,
  syncWithRemoteAdapter,
} from '../js/data/sync.js';
import { SEED_TIMESTAMP } from '../js/data/defaults.js';
import { toPaise } from '../js/core/money.js';

function createMockCloudStore() {
  const cols = new Map();
  let seq = 0;

  function getCol(name) {
    if (!cols.has(name)) cols.set(name, new Map());
    return cols.get(name);
  }

  return {
    async getEntity(collection, id) {
      const entry = getCol(collection).get(id);
      return entry ? structuredClone(entry.entity) : null;
    },
    async putEntity(collection, entity) {
      seq += 1;
      getCol(collection).set(entity.id, {
        entity: structuredClone(entity),
        serverSeq: seq,
        serverAt: new Date(Date.now() + seq * 1000).toISOString(),
      });
    },
    async listChangedSince(collection, sinceIso) {
      const results = [];
      for (const item of getCol(collection).values()) {
        if (!sinceIso || item.serverAt >= sinceIso) {
          results.push(structuredClone(item.entity));
        }
      }
      return results;
    },
  };
}

describe('sync.js — two offline devices, conflict resolution, tombstones, and empty-device safety', () => {
  it('reconciles per entity by updatedAt', () => {
    const older = { id: 'r1', amount: 100, updatedAt: '2026-04-01T10:00:00.000Z' };
    const newer = { id: 'r1', amount: 250, updatedAt: '2026-04-01T10:05:00.000Z' };
    assert.equal(reconcileEntity(older, newer).winner, 'remote');
    assert.equal(reconcileEntity(newer, older).winner, 'local');
    assert.equal(reconcileEntity(newer, newer).winner, 'equal');
  });

  it('syncs two devices editing offline without losing either device’s records or edits', async () => {
    const cloud = createMockCloudStore();
    const deviceA = createRepository(createMemoryDatabase('devA'));
    const deviceB = createRepository(createMemoryDatabase('devB'));

    await deviceA.seedIfEmpty();
    await deviceB.seedIfEmpty();

    // Device A adds record rA offline
    const rA = await deviceA.save('records', {
      id: 'rec-a',
      type: 'expense',
      amount: toPaise(300),
      accountId: 'acc-cash',
      categoryId: 'cat-food',
      date: '2026-04-01',
      payee: 'Cafe A',
      note: '',
      tags: [],
    });

    // Device B adds record rB offline
    const rB = await deviceB.save('records', {
      id: 'rec-b',
      type: 'expense',
      amount: toPaise(450),
      accountId: 'acc-cash',
      categoryId: 'cat-food',
      date: '2026-04-01',
      payee: 'Cafe B',
      note: '',
      tags: [],
    });

    // Both devices sync
    await syncWithRemoteAdapter(deviceA, cloud);
    await syncWithRemoteAdapter(deviceB, cloud);
    await syncWithRemoteAdapter(deviceA, cloud);

    const aRecs = await deviceA.list('records');
    const bRecs = await deviceB.list('records');
    assert.equal(aRecs.length, 2);
    assert.equal(bRecs.length, 2);
    assert.ok(aRecs.some((r) => r.id === rA.id));
    assert.ok(aRecs.some((r) => r.id === rB.id));
    assert.ok(bRecs.some((r) => r.id === rA.id));
    assert.ok(bRecs.some((r) => r.id === rB.id));

    // Soft-delete tombstone on Device A propagates to Device B
    await deviceA.softDelete('records', 'rec-a');
    await syncWithRemoteAdapter(deviceA, cloud);
    await syncWithRemoteAdapter(deviceB, cloud);

    assert.equal((await deviceB.list('records')).length, 1);
    assert.equal((await deviceB.list('records'))[0].id, 'rec-b');
  });

  it('never allows a brand-new empty device to erase cloud data', async () => {
    const cloud = createMockCloudStore();
    const deviceA = createRepository(createMemoryDatabase('devA'));
    await deviceA.seedIfEmpty();
    await deviceA.save('records', {
      id: 'rec-existing',
      type: 'expense',
      amount: toPaise(500),
      accountId: 'acc-cash',
      categoryId: 'cat-food',
      date: '2026-04-01',
    });
    await syncWithRemoteAdapter(deviceA, cloud);

    // Brand-new Device C seeds locally (skipOutbox: true) and syncs
    const deviceC = createRepository(createMemoryDatabase('devC'));
    await deviceC.seedIfEmpty();
    const res = await syncWithRemoteAdapter(deviceC, cloud);
    assert.equal(res.pushedCount, 0);
    assert.ok(res.pulledCount >= 1);

    const cRecs = await deviceC.list('records');
    assert.equal(cRecs.length, 1);
    assert.equal(cRecs[0].id, 'rec-existing');
  });

  it('captures automatic safety backups before Force Push and Force Pull', async () => {
    const cloud = createMockCloudStore();
    const repo = createRepository(createMemoryDatabase('devForce'));
    await repo.seedIfEmpty();
    await repo.save('records', {
      id: 'rec-1',
      type: 'expense',
      amount: toPaise(100),
      accountId: 'acc-cash',
      categoryId: 'cat-food',
      date: '2026-04-01',
    });

    let pushBackup = null;
    const fp = await forcePushWithAdapter(repo, cloud, { onSafetyBackup: (b) => { pushBackup = b; } });
    assert.ok(pushBackup);
    assert.ok(fp.pushedCount >= 1);

    let pullBackup = null;
    const fpl = await forcePullWithAdapter(repo, cloud, { onSafetyBackup: (b) => { pullBackup = b; } });
    assert.ok(pullBackup);
    assert.ok(fpl.pulledCount >= 1);
  });

  it('formats cloud user display metadata and reads projectId from firebase-config.js when present', async () => {
    assert.equal(formatCloudUser(null), null);
    assert.deepEqual(
      formatCloudUser({ uid: 'u1', email: 'raj@example.com', displayName: 'Raj' }),
      { uid: 'u1', email: 'raj@example.com', name: 'Raj', initial: 'R' }
    );
    assert.deepEqual(
      formatCloudUser({ uid: 'u2', email: 'alex@example.com', displayName: '' }),
      { uid: 'u2', email: 'alex@example.com', name: 'alex', initial: 'A' }
    );

    const cfg = await loadFirebaseConfig();
    if (cfg) {
      assert.equal(cfg.projectId, 'mh-finance-manager');
      assert.equal(cfg.authDomain, 'mh-finance-manager.firebaseapp.com');
    }
  });

  it('explains Firestore permission-denied errors with firestore.rules guidance', () => {
    const msg = formatSyncError({ code: 'permission-denied', message: 'Missing or insufficient permissions.' });
    assert.match(msg, /firestore\.rules/i);
    assert.match(msg, /users\/\{uid\}\/\{document=\*\*\}/);
    assert.equal(formatSyncError(new Error('Network offline')), 'Network offline');
  });

  it('syncs Cycle spending limit and Cycle start day to a newly seeded second device', async () => {
    const cloud = createMockCloudStore();
    const deviceA = createRepository(createMemoryDatabase('devSettingsA'));
    await deviceA.seedIfEmpty();
    await deviceA.updateSettings({ monthlyCycleLimit: toPaise(50000) });
    await deviceA.updateSettings({ cycleStartDay: 15 });
    await syncWithRemoteAdapter(deviceA, cloud);

    // Brand-new Device B seeds defaults with SEED_TIMESTAMP and must receive Device A's settings
    const deviceB = createRepository(createMemoryDatabase('devSettingsB'));
    await deviceB.seedIfEmpty();
    const seededSettings = await deviceB.getById('settings', 'main');
    assert.equal(seededSettings.updatedAt, SEED_TIMESTAMP);

    await syncWithRemoteAdapter(deviceB, cloud);
    const bSettings = await deviceB.getSettings();
    assert.equal(bSettings.monthlyCycleLimit, toPaise(50000));
    assert.equal(bSettings.cycleStartDay, 15);
  });

  it('merges concurrent offline edits to Cycle spending limit and Cycle start day without clobbering either', async () => {
    const cloud = createMockCloudStore();
    const deviceA = createRepository(createMemoryDatabase('devMergeA'));
    const deviceB = createRepository(createMemoryDatabase('devMergeB'));
    await deviceA.seedIfEmpty();
    await deviceB.seedIfEmpty();

    // Device A sets Cycle spending limit offline; Device B sets Cycle start day offline
    await deviceA.updateSettings({ monthlyCycleLimit: toPaise(45000) });
    await deviceB.updateSettings({ cycleStartDay: 10 });

    await syncWithRemoteAdapter(deviceA, cloud);
    await syncWithRemoteAdapter(deviceB, cloud);
    await syncWithRemoteAdapter(deviceA, cloud);

    const aSettings = await deviceA.getSettings();
    const bSettings = await deviceB.getSettings();
    assert.equal(aSettings.monthlyCycleLimit, toPaise(45000));
    assert.equal(aSettings.cycleStartDay, 10);
    assert.equal(bSettings.monthlyCycleLimit, toPaise(45000));
    assert.equal(bSettings.cycleStartDay, 10);

    // Explicitly clearing Cycle spending limit back to 0 propagates to the other device
    await deviceA.updateSettings({ monthlyCycleLimit: 0 });
    await syncWithRemoteAdapter(deviceA, cloud);
    await syncWithRemoteAdapter(deviceB, cloud);
    assert.equal((await deviceB.getSettings()).monthlyCycleLimit, 0);
    assert.equal((await deviceB.getSettings()).cycleStartDay, 10);
  });

  it('pulls settings/main even when listChangedSince misses it due to clock skew or missing _serverUpdatedAt', async () => {
    const baseCloud = createMockCloudStore();
    await baseCloud.putEntity('settings', {
      id: 'main',
      currency: 'INR',
      locale: 'en-IN',
      cycleStartDay: 20,
      warnPct: 85,
      paceTolerancePct: 10,
      defaultAccountId: 'acc-cash',
      monthlyCycleLimit: toPaise(60000),
      fieldUpdatedAt: {
        cycleStartDay: '2026-12-20T10:00:00.000Z',
        monthlyCycleLimit: '2026-12-20T10:05:00.000Z',
      },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-20T10:05:00.000Z',
      deletedAt: null,
    });

    const skewedAdapter = {
      getEntity: (col, id) => baseCloud.getEntity(col, id),
      putEntity: (col, entity) => baseCloud.putEntity(col, entity),
      listChangedSince: async () => [],
    };

    const device = createRepository(createMemoryDatabase('devSkew'));
    await device.seedIfEmpty();
    await device.setMeta('lastSyncAt', '2026-12-25T00:00:00.000Z');
    await syncWithRemoteAdapter(device, skewedAdapter);

    const s = await device.getSettings();
    assert.equal(s.cycleStartDay, 20);
    assert.equal(s.monthlyCycleLimit, toPaise(60000));
    assert.equal(s.warnPct, 85);
  });

  it('reconciles legacy remote settings without fieldUpdatedAt against a freshly seeded or edited device', () => {
    const legacyRemote = {
      id: 'main',
      currency: 'INR',
      locale: 'en-IN',
      cycleStartDay: 12,
      warnPct: 80,
      paceTolerancePct: 10,
      defaultAccountId: 'acc-cash',
      monthlyCycleLimit: toPaise(30000),
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
      deletedAt: null,
    };
    const seededLocal = {
      id: 'main',
      currency: 'INR',
      locale: 'en-IN',
      cycleStartDay: 1,
      warnPct: 80,
      paceTolerancePct: 10,
      defaultAccountId: 'acc-cash',
      monthlyCycleLimit: 0,
      createdAt: SEED_TIMESTAMP,
      updatedAt: SEED_TIMESTAMP,
      deletedAt: null,
    };
    const res1 = reconcileSettings(seededLocal, legacyRemote);
    assert.equal(res1.localChanged, true);
    assert.equal(res1.remoteChanged, false);
    assert.equal(res1.entity.cycleStartDay, 12);
    assert.equal(res1.entity.monthlyCycleLimit, toPaise(30000));

    const editedLocal = {
      ...seededLocal,
      monthlyCycleLimit: toPaise(55000),
      fieldUpdatedAt: { monthlyCycleLimit: '2027-01-02T07:00:00.000Z' },
      updatedAt: '2027-01-02T07:00:00.000Z',
    };
    const res2 = reconcileSettings(editedLocal, legacyRemote);
    assert.equal(res2.winner, 'merged');
    assert.equal(res2.entity.cycleStartDay, 12);
    assert.equal(res2.entity.monthlyCycleLimit, toPaise(55000));
  });
});

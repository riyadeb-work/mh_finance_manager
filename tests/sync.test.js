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
  syncWithRemoteAdapter,
} from '../js/data/sync.js';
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
});

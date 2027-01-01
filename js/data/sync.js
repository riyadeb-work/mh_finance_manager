/**
 * Optional Cloud Sync engine for MH Wallet v2 (Section 8).
 * - One Firestore document per entity: users/{uid}/{collection}/{id}
 * - Pinned Firebase modular SDK loaded ONLY via dynamic import() when sync is used
 * - App works fully offline with no network and no firebase-config.js
 * - Conflicts resolve per entity by updatedAt; deletes travel as tombstones
 * - An empty or new device NEVER erases cloud data
 */

import { ENTITY_STORES } from './db.js';
import { exportBackup } from './backup.js';
import { nowIso } from './repo.js';

export const FIREBASE_SDK_VERSION = '10.14.1';

/**
 * Pure per-entity conflict resolver (last-write-wins by updatedAt ISO string).
 * Soft-delete tombstones carry updatedAt and travel cleanly like any other mutation.
 * @param {object|null} local
 * @param {object|null} remote
 * @returns {{ winner: 'local'|'remote'|'equal', entity: object|null }}
 */
export function reconcileEntity(local, remote) {
  if (!local && !remote) return { winner: 'equal', entity: null };
  if (!local) return { winner: 'remote', entity: remote };
  if (!remote) return { winner: 'local', entity: local };

  const localTs = local.updatedAt || '';
  const remoteTs = remote.updatedAt || '';
  if (localTs === remoteTs) {
    return { winner: 'equal', entity: local };
  }
  if (remoteTs > localTs) {
    return { winner: 'remote', entity: remote };
  }
  return { winner: 'local', entity: local };
}

/**
 * Core bidirectional sync against any remote adapter matching:
 *   {
 *     getEntity(collection, id) -> Promise<entity|null>,
 *     putEntity(collection, entity) -> Promise<void>,
 *     listChangedSince(collection, sinceIso) -> Promise<entity[]>
 *   }
 * Purely testable offline in Node without Firebase!
 */
export async function syncWithRemoteAdapter(repo, remoteAdapter) {
  const lastSyncAt = (await repo.getMeta('lastSyncAt')) || null;
  const outbox = await repo.getOutbox();
  const pushedKeys = [];
  let pushedCount = 0;
  let pulledCount = 0;
  let conflictsResolved = 0;

  // 1. Push local outbox (check remote first so we never clobber a newer remote edit)
  for (const entry of outbox) {
    const local = await repo.getById(entry.collection, entry.id);
    if (!local) {
      pushedKeys.push(entry.key);
      continue;
    }

    const remote = await remoteAdapter.getEntity(entry.collection, entry.id);
    const { winner, entity } = reconcileEntity(local, remote);
    if (winner === 'remote' && entity) {
      await repo.save(entry.collection, entity, { skipOutbox: true, preserveTimestamps: true });
      pulledCount += 1;
      conflictsResolved += 1;
    } else if (winner === 'local') {
      await remoteAdapter.putEntity(entry.collection, local);
      pushedCount += 1;
    }
    pushedKeys.push(entry.key);
  }

  if (pushedKeys.length > 0) {
    await repo.clearOutboxKeys(pushedKeys);
  }

  // 2. Pull remote documents newer than lastSyncAt across all entity collections
  for (const collection of ENTITY_STORES) {
    const remoteDocs = await remoteAdapter.listChangedSince(collection, lastSyncAt);
    for (const remoteDoc of remoteDocs) {
      if (!remoteDoc || !remoteDoc.id) continue;
      const local = await repo.getById(collection, remoteDoc.id);
      const { winner, entity } = reconcileEntity(local, remoteDoc);
      if (winner === 'remote' && entity) {
        await repo.save(collection, entity, { skipOutbox: true, preserveTimestamps: true });
        pulledCount += 1;
        if (local) conflictsResolved += 1;
      }
    }
  }

  const syncedAt = nowIso();
  await repo.setMeta('lastSyncAt', syncedAt);

  return { pushedCount, pulledCount, conflictsResolved, syncedAt };
}

/**
 * Force-pushes every local entity (including tombstones) to remote after taking an automatic backup.
 */
export async function forcePushWithAdapter(repo, remoteAdapter, { onSafetyBackup } = {}) {
  const safetyBackup = await exportBackup(repo, { includeDeleted: true, updateLastBackupMeta: false });
  if (typeof onSafetyBackup === 'function') await onSafetyBackup(safetyBackup);

  let pushedCount = 0;
  for (const collection of ENTITY_STORES) {
    const locals = await repo.list(collection, { includeDeleted: true, includeArchived: true });
    for (const entity of locals) {
      await remoteAdapter.putEntity(collection, entity);
      pushedCount += 1;
    }
  }
  const outbox = await repo.getOutbox();
  if (outbox.length > 0) {
    await repo.clearOutboxKeys(outbox.map((o) => o.key));
  }
  const syncedAt = nowIso();
  await repo.setMeta('lastSyncAt', syncedAt);
  return { pushedCount, safetyBackup, syncedAt };
}

/**
 * Force-pulls every remote entity, replacing local stores after taking an automatic backup.
 */
export async function forcePullWithAdapter(repo, remoteAdapter, { onSafetyBackup } = {}) {
  const safetyBackup = await exportBackup(repo, { includeDeleted: true, updateLastBackupMeta: false });
  if (typeof onSafetyBackup === 'function') await onSafetyBackup(safetyBackup);

  let pulledCount = 0;
  for (const collection of ENTITY_STORES) {
    const remotes = await remoteAdapter.listChangedSince(collection, null);
    await repo.db.clear(collection);
    if (remotes.length > 0) {
      await repo.saveMany(collection, remotes, { skipOutbox: true, preserveTimestamps: true });
      pulledCount += remotes.length;
    }
  }
  await repo.db.clear('outbox');
  const syncedAt = nowIso();
  await repo.setMeta('lastSyncAt', syncedAt);
  return { pulledCount, safetyBackup, syncedAt };
}

// --- Lazy Firebase runtime (loaded via dynamic import() ONLY when sync is used) ---

let firebaseRuntime = null;

export async function loadFirebaseRuntime() {
  if (firebaseRuntime) return firebaseRuntime;

  let configModule;
  try {
    configModule = await import('../../firebase-config.js');
  } catch {
    throw new Error('Firebase is not configured. Copy firebase-config.example.js to firebase-config.js first.');
  }

  if (!configModule?.firebaseConfig?.projectId) {
    throw new Error('firebase-config.js is missing a valid firebaseConfig.projectId.');
  }

  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
  const [appMod, authMod, fsMod] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);

  const app = appMod.getApps().length
    ? appMod.getApps()[0]
    : appMod.initializeApp(configModule.firebaseConfig);
  const auth = authMod.getAuth(app);
  const db = fsMod.getFirestore(app);

  firebaseRuntime = { app, auth, db, authMod, fsMod };
  return firebaseRuntime;
}

export async function signInWithGoogle() {
  const { auth, authMod } = await loadFirebaseRuntime();
  const provider = new authMod.GoogleAuthProvider();
  const cred = await authMod.signInWithPopup(auth, provider);
  return cred.user;
}

export async function signInWithEmail(email, password) {
  const { auth, authMod } = await loadFirebaseRuntime();
  const cred = await authMod.signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function signUpWithEmail(email, password) {
  const { auth, authMod } = await loadFirebaseRuntime();
  const cred = await authMod.createUserWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function signOutCloud() {
  const { auth, authMod } = await loadFirebaseRuntime();
  await authMod.signOut(auth);
}

export async function getCurrentCloudUser() {
  if (!firebaseRuntime) return null;
  return firebaseRuntime.auth.currentUser;
}

function buildFirestoreAdapter(rt, uid) {
  const { db, fsMod } = rt;

  return {
    async getEntity(collectionName, id) {
      const ref = fsMod.doc(db, 'users', uid, collectionName, id);
      const snap = await fsMod.getDoc(ref);
      if (!snap.exists()) return null;
      const data = snap.data();
      delete data._serverUpdatedAt;
      return data;
    },

    async putEntity(collectionName, entity) {
      const ref = fsMod.doc(db, 'users', uid, collectionName, entity.id);
      await fsMod.setDoc(ref, {
        ...entity,
        _serverUpdatedAt: fsMod.serverTimestamp(),
      });
    },

    async listChangedSince(collectionName, sinceIso) {
      const colRef = fsMod.collection(db, 'users', uid, collectionName);
      let q = colRef;
      if (sinceIso) {
        const sinceDate = new Date(Date.parse(sinceIso) - 5000);
        q = fsMod.query(colRef, fsMod.where('_serverUpdatedAt', '>', fsMod.Timestamp.fromDate(sinceDate)));
      }
      const snap = await fsMod.getDocs(q);
      return snap.docs.map((d) => {
        const data = d.data();
        delete data._serverUpdatedAt;
        return data;
      });
    },
  };
}

export async function runCloudSync(repo) {
  const rt = await loadFirebaseRuntime();
  const user = rt.auth.currentUser;
  if (!user) throw new Error('Sign in to sync with cloud.');
  const adapter = buildFirestoreAdapter(rt, user.uid);
  return syncWithRemoteAdapter(repo, adapter);
}

export async function runForcePush(repo, opts) {
  const rt = await loadFirebaseRuntime();
  const user = rt.auth.currentUser;
  if (!user) throw new Error('Sign in first.');
  const adapter = buildFirestoreAdapter(rt, user.uid);
  return forcePushWithAdapter(repo, adapter, opts);
}

export async function runForcePull(repo, opts) {
  const rt = await loadFirebaseRuntime();
  const user = rt.auth.currentUser;
  if (!user) throw new Error('Sign in first.');
  const adapter = buildFirestoreAdapter(rt, user.uid);
  return forcePullWithAdapter(repo, adapter, opts);
}

/**
 * Optional Cloud Sync engine for Unspent (Section 8).
 * - One Firestore document per entity: users/{uid}/{collection}/{id}
 * - Pinned Firebase modular SDK loaded ONLY via dynamic import() when sync is used
 * - App works fully offline with no network and no firebase-config.js
 * - Conflicts resolve per entity by updatedAt; deletes travel as tombstones
 * - An empty or new device NEVER erases cloud data
 */

import { ENTITY_STORES } from './db.js';
import { SEED_TIMESTAMP, SYNCED_SETTINGS_FIELDS } from './defaults.js';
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

function settingsFieldTimestamp(entity, field) {
  if (!entity) return '';
  if (entity.fieldUpdatedAt && typeof entity.fieldUpdatedAt === 'object' && !Array.isArray(entity.fieldUpdatedAt)) {
    return typeof entity.fieldUpdatedAt[field] === 'string' ? entity.fieldUpdatedAt[field] : '';
  }
  return entity.updatedAt && entity.updatedAt !== SEED_TIMESTAMP ? entity.updatedAt : '';
}

function pickOldestCreatedAt(a, b) {
  const vals = [a, b].filter((v) => typeof v === 'string' && v && v !== SEED_TIMESTAMP);
  if (vals.length === 0) return a || b || SEED_TIMESTAMP;
  return vals.sort()[0];
}

/**
 * Per-field last-write-wins reconciler for settings/main.
 * Ensures concurrent edits on different devices (e.g., Cycle spending limit on Home
 * and Cycle start day on Settings) merge cleanly instead of overwriting each other,
 * and ensures freshly seeded defaults (SEED_TIMESTAMP) never beat real cloud settings.
 * @param {object|null} local
 * @param {object|null} remote
 * @returns {{ winner: 'local'|'remote'|'merged'|'equal', entity: object|null, localChanged: boolean, remoteChanged: boolean }}
 */
export function reconcileSettings(local, remote) {
  if (!local && !remote) {
    return { winner: 'equal', entity: null, localChanged: false, remoteChanged: false };
  }
  if (!local) {
    return { winner: 'remote', entity: remote, localChanged: true, remoteChanged: false };
  }
  if (!remote) {
    return { winner: 'local', entity: local, localChanged: false, remoteChanged: true };
  }
  if (local.deletedAt || remote.deletedAt) {
    const res = reconcileEntity(local, remote);
    return {
      winner: res.winner,
      entity: res.entity,
      localChanged: res.winner === 'remote',
      remoteChanged: res.winner === 'local',
    };
  }

  const merged = {
    ...remote,
    ...local,
    id: local.id || remote.id || 'main',
    createdAt: pickOldestCreatedAt(local.createdAt, remote.createdAt),
    deletedAt: null,
  };
  const fieldUpdatedAt = {};
  let localChanged = false;
  let remoteChanged = false;
  let maxTs = '';

  const bumpMax = (ts) => {
    if (ts && ts > maxTs) maxTs = ts;
  };
  bumpMax(local.updatedAt || '');
  bumpMax(remote.updatedAt || '');

  for (const field of SYNCED_SETTINGS_FIELDS) {
    const hasLocal = Object.prototype.hasOwnProperty.call(local, field) && local[field] !== undefined;
    const hasRemote = Object.prototype.hasOwnProperty.call(remote, field) && remote[field] !== undefined;
    if (!hasLocal && !hasRemote) continue;

    const localTs = hasLocal ? settingsFieldTimestamp(local, field) : '';
    const remoteTs = hasRemote ? settingsFieldTimestamp(remote, field) : '';

    if (hasLocal && !hasRemote) {
      merged[field] = local[field];
      if (localTs) {
        fieldUpdatedAt[field] = localTs;
        remoteChanged = true;
        bumpMax(localTs);
      }
    } else if (!hasLocal && hasRemote) {
      merged[field] = remote[field];
      if (remoteTs) {
        fieldUpdatedAt[field] = remoteTs;
        bumpMax(remoteTs);
      }
      localChanged = true;
    } else if (remoteTs > localTs) {
      merged[field] = remote[field];
      if (remoteTs) {
        fieldUpdatedAt[field] = remoteTs;
        bumpMax(remoteTs);
      }
      if (local[field] !== remote[field] || settingsFieldTimestamp(local, field) !== remoteTs) {
        localChanged = true;
      }
    } else if (localTs > remoteTs) {
      merged[field] = local[field];
      if (localTs) {
        fieldUpdatedAt[field] = localTs;
        bumpMax(localTs);
      }
      if (local[field] !== remote[field] || settingsFieldTimestamp(remote, field) !== localTs) {
        remoteChanged = true;
      }
    } else {
      const preferRemoteOverSeed =
        !localTs &&
        local.updatedAt === SEED_TIMESTAMP &&
        Boolean(remote.updatedAt) &&
        remote.updatedAt !== SEED_TIMESTAMP;
      if (preferRemoteOverSeed) {
        merged[field] = remote[field];
        if (local[field] !== remote[field]) {
          localChanged = true;
        }
      } else {
        merged[field] = local[field];
        if (localTs) {
          fieldUpdatedAt[field] = localTs;
          bumpMax(localTs);
        }
      }
    }
  }

  if (Object.keys(fieldUpdatedAt).length > 0) {
    merged.fieldUpdatedAt = fieldUpdatedAt;
  } else {
    delete merged.fieldUpdatedAt;
  }
  merged.updatedAt = maxTs || local.updatedAt || remote.updatedAt || SEED_TIMESTAMP;

  let winner = 'equal';
  if (localChanged && remoteChanged) winner = 'merged';
  else if (localChanged) winner = 'remote';
  else if (remoteChanged) winner = 'local';

  return { winner, entity: merged, localChanged, remoteChanged };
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
  const handledSettingsIds = new Set();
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
    if (entry.collection === 'settings') {
      const res = reconcileSettings(local, remote);
      if (res.localChanged && res.entity) {
        await repo.save('settings', res.entity, { skipOutbox: true, preserveTimestamps: true });
        pulledCount += 1;
      }
      if (res.remoteChanged && res.entity) {
        await remoteAdapter.putEntity('settings', res.entity);
        pushedCount += 1;
      }
      if (res.localChanged && remote) {
        conflictsResolved += 1;
      }
      handledSettingsIds.add(entry.id);
    } else {
      const { winner, entity } = reconcileEntity(local, remote);
      if (winner === 'remote' && entity) {
        await repo.save(entry.collection, entity, { skipOutbox: true, preserveTimestamps: true });
        pulledCount += 1;
        conflictsResolved += 1;
      } else if (winner === 'local') {
        await remoteAdapter.putEntity(entry.collection, local);
        pushedCount += 1;
      }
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
      if (collection === 'settings') {
        if (handledSettingsIds.has(remoteDoc.id)) continue;
        const local = await repo.getById('settings', remoteDoc.id);
        const res = reconcileSettings(local, remoteDoc);
        if (res.localChanged && res.entity) {
          await repo.save('settings', res.entity, { skipOutbox: true, preserveTimestamps: true });
          pulledCount += 1;
          if (local) conflictsResolved += 1;
        }
        if (res.remoteChanged && res.entity) {
          await remoteAdapter.putEntity('settings', res.entity);
          pushedCount += 1;
        }
        handledSettingsIds.add(remoteDoc.id);
        continue;
      }

      const local = await repo.getById(collection, remoteDoc.id);
      const { winner, entity } = reconcileEntity(local, remoteDoc);
      if (winner === 'remote' && entity) {
        await repo.save(collection, entity, { skipOutbox: true, preserveTimestamps: true });
        pulledCount += 1;
        if (local) conflictsResolved += 1;
      }
    }
  }

  // Always check settings/main directly so Cycle spending limit & Cycle start day
  // sync even under client clock skew or legacy docs lacking _serverUpdatedAt.
  if (!handledSettingsIds.has('main')) {
    const remoteSettings = await remoteAdapter.getEntity('settings', 'main');
    if (remoteSettings) {
      const localSettings = await repo.getById('settings', 'main');
      const res = reconcileSettings(localSettings, remoteSettings);
      if (res.localChanged && res.entity) {
        await repo.save('settings', res.entity, { skipOutbox: true, preserveTimestamps: true });
        pulledCount += 1;
        if (localSettings) conflictsResolved += 1;
      }
      if (res.remoteChanged && res.entity) {
        await remoteAdapter.putEntity('settings', res.entity);
        pushedCount += 1;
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

let cachedFirebaseConfig = null;
let firebaseRuntime = null;
let authStateUnsub = null;
const authListeners = new Set();

/**
 * Formats a Firebase user into display-safe profile metadata.
 * @param {object|null} user
 * @returns {{ uid: string, email: string, name: string, initial: string }|null}
 */
export function formatCloudUser(user) {
  if (!user) return null;
  const email = typeof user.email === 'string' ? user.email.trim() : '';
  const displayName = typeof user.displayName === 'string' ? user.displayName.trim() : '';
  const emailPrefix = email ? email.split('@')[0] : '';
  const name = displayName || emailPrefix || user.uid || 'Signed in';
  const initial = (name.charAt(0) || 'U').toUpperCase();
  return {
    uid: user.uid || '',
    email,
    name,
    initial,
  };
}

/**
 * Loads firebase-config.js locally without importing the Firebase CDN SDK.
 * Returns null if firebase-config.js is absent or incomplete.
 */
export async function loadFirebaseConfig() {
  if (cachedFirebaseConfig) return cachedFirebaseConfig;
  try {
    const configModule = await import('../../firebase-config.js');
    if (configModule?.firebaseConfig?.projectId) {
      cachedFirebaseConfig = configModule.firebaseConfig;
      return cachedFirebaseConfig;
    }
  } catch {
    // Optional file — app stays fully offline without it
  }
  return null;
}

export function getCachedFirebaseProjectId() {
  return cachedFirebaseConfig?.projectId || null;
}

/**
 * Turns raw Firebase/Firestore errors into actionable messages while preserving details.
 * @param {unknown} err
 * @returns {string}
 */
export function formatSyncError(err) {
  const code = err && typeof err === 'object' ? String(err.code || '') : '';
  const msg = err && typeof err === 'object' && err.message ? String(err.message) : String(err || 'Sync failed.');
  if (code === 'permission-denied' || /missing or insufficient permissions/i.test(msg)) {
    return 'Missing or insufficient permissions in Firestore. Publish firestore.rules (allowing users/{uid} and users/{uid}/{document=**} for request.auth.uid == uid) in Firebase Console → Firestore Database → Rules.';
  }
  return msg;
}

export async function loadFirebaseRuntime() {
  if (firebaseRuntime) return firebaseRuntime;

  const firebaseConfig = await loadFirebaseConfig();
  if (!firebaseConfig?.projectId) {
    throw new Error('Firebase is not configured. Copy firebase-config.example.js to firebase-config.js first.');
  }

  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
  const [appMod, authMod, fsMod] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);

  const app = appMod.getApps().length
    ? appMod.getApps()[0]
    : appMod.initializeApp(firebaseConfig);
  const auth = authMod.getAuth(app);
  const db = fsMod.getFirestore(app);

  firebaseRuntime = { app, auth, db, authMod, fsMod };

  if (!authStateUnsub) {
    authStateUnsub = authMod.onAuthStateChanged(auth, (user) => {
      for (const fn of authListeners) {
        try {
          fn(user || null);
        } catch {
          // Listener errors must never break auth state updates
        }
      }
    });
  }

  return firebaseRuntime;
}

/**
 * Subscribes to Firebase auth state changes. Does NOT load the SDK on its own.
 * Call restoreAuthSession() or any sign-in action to initialize Firebase Auth.
 */
export function subscribeAuthState(callback) {
  authListeners.add(callback);
  if (firebaseRuntime) {
    try {
      callback(firebaseRuntime.auth.currentUser || null);
    } catch {
      // ignore listener errors
    }
  }
  return () => authListeners.delete(callback);
}

/**
 * Initializes Firebase Auth and resolves once the initial persisted session check completes.
 */
export async function restoreAuthSession() {
  const { auth, authMod } = await loadFirebaseRuntime();
  return new Promise((resolve) => {
    let settled = false;
    const unsub = authMod.onAuthStateChanged(auth, (user) => {
      if (settled) return;
      settled = true;
      unsub();
      resolve(user || null);
    });
  });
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

export async function signUpWithEmail(email, password, displayName = '') {
  const { auth, authMod } = await loadFirebaseRuntime();
  const cred = await authMod.createUserWithEmailAndPassword(auth, email, password);
  const cleanName = typeof displayName === 'string' ? displayName.trim() : '';
  if (cleanName && typeof authMod.updateProfile === 'function') {
    await authMod.updateProfile(cred.user, { displayName: cleanName });
  }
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

/**
 * Deletes every document under users/{uid}/{collection} for all entity stores in Firestore.
 * Used exclusively by explicit "Reset device & cloud" factory reset.
 */
export async function runCloudWipe() {
  const rt = await loadFirebaseRuntime();
  const user = rt.auth.currentUser;
  if (!user) throw new Error('Sign in first.');
  const { db, fsMod } = rt;
  let deletedCount = 0;

  for (const collectionName of ENTITY_STORES) {
    const colRef = fsMod.collection(db, 'users', user.uid, collectionName);
    const snap = await fsMod.getDocs(colRef);
    for (const d of snap.docs) {
      await fsMod.deleteDoc(d.ref);
      deletedCount += 1;
    }
  }
  return { deletedCount };
}

/**
 * Lightweight Promise wrapper over IndexedDB for Unspent.
 * Zero external dependencies. Also provides an in-memory adapter with the exact
 * same async API for dependency-free unit testing under node --test.
 */

// Keep legacy IndexedDB name so existing local user data is preserved across the rename.
export const DB_NAME = 'mh_wallet_v2';
export const DB_VERSION = 1;

export const ENTITY_STORES = Object.freeze([
  'settings',
  'accounts',
  'categories',
  'records',
  'budgets',
  'planned',
  'goals',
  'debts',
  'rent',
]);

export const LOCAL_STORES = Object.freeze(['outbox', 'meta']);
export const ALL_STORES = Object.freeze([...ENTITY_STORES, ...LOCAL_STORES]);

const STORE_INDEXES = {
  accounts: [['archived', 'archived'], ['updatedAt', 'updatedAt']],
  categories: [['type', 'type'], ['archived', 'archived'], ['updatedAt', 'updatedAt']],
  records: [
    ['date', 'date'],
    ['accountId', 'accountId'],
    ['categoryId', 'categoryId'],
    ['type', 'type'],
    ['plannedId', 'plannedId'],
    ['updatedAt', 'updatedAt'],
  ],
  budgets: [['order', 'order'], ['updatedAt', 'updatedAt']],
  planned: [['dueDate', 'dueDate'], ['status', 'status'], ['updatedAt', 'updatedAt']],
  goals: [['updatedAt', 'updatedAt']],
  debts: [['settled', 'settled'], ['updatedAt', 'updatedAt']],
  rent: [['updatedAt', 'updatedAt']],
  outbox: [['collection', 'collection'], ['updatedAt', 'updatedAt']],
};

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Opens the browser IndexedDB database and returns a promise-based wrapper.
 * @param {string} [name=DB_NAME]
 * @param {number} [version=DB_VERSION]
 */
export async function openDatabase(name = DB_NAME, version = DB_VERSION) {
  if (typeof globalThis.indexedDB === 'undefined') {
    throw new Error('IndexedDB is not available in this environment');
  }

  const idb = await new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open(name, version);

    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      for (const storeName of ALL_STORES) {
        let store;
        if (!db.objectStoreNames.contains(storeName)) {
          const keyPath = storeName === 'outbox' || storeName === 'meta' ? 'key' : 'id';
          store = db.createObjectStore(storeName, { keyPath });
        } else {
          store = event.target.transaction.objectStore(storeName);
        }

        const indexes = STORE_INDEXES[storeName] || [];
        for (const [idxName, keyPath] of indexes) {
          if (!store.indexNames.contains(idxName)) {
            store.createIndex(idxName, keyPath, { unique: false });
          }
        }
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });

  return {
    name,
    version,
    isMemory: false,

    async get(storeName, key) {
      const tx = idb.transaction(storeName, 'readonly');
      const result = await requestToPromise(tx.objectStore(storeName).get(key));
      return result ?? null;
    },

    async getAll(storeName) {
      const tx = idb.transaction(storeName, 'readonly');
      return requestToPromise(tx.objectStore(storeName).getAll());
    },

    async getByIndex(storeName, indexName, query) {
      const tx = idb.transaction(storeName, 'readonly');
      const index = tx.objectStore(storeName).index(indexName);
      return requestToPromise(index.getAll(query));
    },

    async put(storeName, value) {
      const tx = idb.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      await transactionDone(tx);
      return value;
    },

    async putMany(storeName, values) {
      if (!values.length) return [];
      const tx = idb.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const value of values) {
        store.put(value);
      }
      await transactionDone(tx);
      return values;
    },

    async delete(storeName, key) {
      const tx = idb.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      await transactionDone(tx);
    },

    async deleteMany(storeName, keys) {
      if (!keys.length) return;
      const tx = idb.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const key of keys) {
        store.delete(key);
      }
      await transactionDone(tx);
    },

    async clear(storeName) {
      const tx = idb.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      await transactionDone(tx);
    },

    /**
     * Runs a multi-store atomic write batch.
     * Each op is { type: 'put'|'delete'|'clear', store, value?, key? }.
     */
    async batch(ops) {
      if (!ops.length) return;
      const storeNames = [...new Set(ops.map((op) => op.store))];
      const tx = idb.transaction(storeNames, 'readwrite');
      for (const op of ops) {
        const store = tx.objectStore(op.store);
        if (op.type === 'put') {
          store.put(op.value);
        } else if (op.type === 'delete') {
          store.delete(op.key);
        } else if (op.type === 'clear') {
          store.clear();
        }
      }
      await transactionDone(tx);
    },

    close() {
      idb.close();
    },
  };
}

/**
 * In-memory database with the exact same async contract as openDatabase().
 * Used for dependency-free unit tests in Node.
 */
export function createMemoryDatabase(name = `${DB_NAME}_memory`) {
  const stores = new Map();
  for (const storeName of ALL_STORES) {
    stores.set(storeName, new Map());
  }

  function getStore(storeName) {
    const s = stores.get(storeName);
    if (!s) throw new Error(`Unknown store: ${storeName}`);
    return s;
  }

  function keyOf(storeName, value) {
    return storeName === 'outbox' || storeName === 'meta' ? value.key : value.id;
  }

  function clone(val) {
    return structuredClone(val);
  }

  return {
    name,
    version: DB_VERSION,
    isMemory: true,

    async get(storeName, key) {
      const val = getStore(storeName).get(key);
      return val === undefined ? null : clone(val);
    },

    async getAll(storeName) {
      return [...getStore(storeName).values()].map(clone);
    },

    async getByIndex(storeName, indexName, query) {
      const all = [...getStore(storeName).values()];
      return all.filter((item) => item[indexName] === query).map(clone);
    },

    async put(storeName, value) {
      const k = keyOf(storeName, value);
      if (k === undefined || k === null) {
        throw new Error(`Missing key for store ${storeName}`);
      }
      getStore(storeName).set(k, clone(value));
      return clone(value);
    },

    async putMany(storeName, values) {
      const store = getStore(storeName);
      for (const value of values) {
        const k = keyOf(storeName, value);
        if (k === undefined || k === null) {
          throw new Error(`Missing key for store ${storeName}`);
        }
        store.set(k, clone(value));
      }
      return values.map(clone);
    },

    async delete(storeName, key) {
      getStore(storeName).delete(key);
    },

    async deleteMany(storeName, keys) {
      const store = getStore(storeName);
      for (const key of keys) {
        store.delete(key);
      }
    },

    async clear(storeName) {
      getStore(storeName).clear();
    },

    async batch(ops) {
      // Snapshot for atomic rollback if an op fails
      const snapshots = new Map();
      const touched = [...new Set(ops.map((op) => op.store))];
      for (const sName of touched) {
        snapshots.set(sName, new Map(getStore(sName)));
      }
      try {
        for (const op of ops) {
          const store = getStore(op.store);
          if (op.type === 'put') {
            const k = keyOf(op.store, op.value);
            if (k === undefined || k === null) {
              throw new Error(`Missing key for store ${op.store}`);
            }
            store.set(k, clone(op.value));
          } else if (op.type === 'delete') {
            store.delete(op.key);
          } else if (op.type === 'clear') {
            store.clear();
          }
        }
      } catch (err) {
        for (const [sName, snap] of snapshots.entries()) {
          stores.set(sName, snap);
        }
        throw err;
      }
    },

    close() {
      // No-op for memory database
    },
  };
}

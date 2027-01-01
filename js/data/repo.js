/**
 * Data repository for MH Wallet v2.
 * Enforces UUID generation, timestamps, soft deletes, outbox tracking for sync,
 * archive-only protection for accounts/categories with records, and derived balances.
 */

import { ENTITY_STORES } from './db.js';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
} from './defaults.js';

export function generateId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function nowIso() {
  return new Date().toISOString();
}

function assertEntityCollection(collection) {
  if (!ENTITY_STORES.includes(collection)) {
    throw new RangeError(`Invalid entity collection: "${collection}"`);
  }
}

function outboxEntry(collection, entity, queuedAt) {
  return {
    key: `${collection}/${entity.id}`,
    collection,
    id: entity.id,
    updatedAt: entity.updatedAt,
    queuedAt,
  };
}

/**
 * Derives an account's current balance in integer paise from openingBalance and records.
 * Transfers out subtract from accountId; transfers in add to toAccountId.
 * @param {object} account
 * @param {Array<object>} records
 * @returns {number}
 */
export function computeAccountBalance(account, records) {
  let balance = account.openingBalance || 0;
  for (const rec of records) {
    if (!rec || rec.deletedAt) continue;
    const amt = rec.amount || 0;
    if (rec.type === 'expense') {
      if (rec.accountId === account.id) balance -= amt;
    } else if (rec.type === 'income' || rec.type === 'refund') {
      if (rec.accountId === account.id) balance += amt;
    } else if (rec.type === 'transfer') {
      if (rec.accountId === account.id) balance -= amt;
      if (rec.toAccountId === account.id) balance += amt;
    }
  }
  return balance === 0 ? 0 : balance;
}

/**
 * Checks whether a draft record looks like a duplicate (same amount, category, date, type).
 * @param {object} draft
 * @param {Array<object>} records
 * @returns {object|null} First matching existing record or null
 */
export function findLikelyDuplicateRecord(draft, records) {
  if (!draft) return null;
  for (const rec of records) {
    if (!rec || rec.deletedAt) continue;
    if (draft.id && rec.id === draft.id) continue;
    if (
      rec.type === draft.type &&
      rec.amount === draft.amount &&
      rec.categoryId === draft.categoryId &&
      rec.date === draft.date
    ) {
      return rec;
    }
  }
  return null;
}

/**
 * Creates a repository instance bound to a database wrapper from js/data/db.js.
 * @param {object} db
 */
export function createRepository(db) {
  const listeners = new Set();

  function emitChange(collection, action, ids = []) {
    for (const fn of listeners) {
      try {
        fn({ collection, action, ids });
      } catch {
        // Listener errors must never break data persistence
      }
    }
  }

  const repo = {
    db,

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async getById(collection, id) {
      assertEntityCollection(collection);
      return db.get(collection, id);
    },

    async list(collection, { includeDeleted = false, includeArchived = true } = {}) {
      assertEntityCollection(collection);
      const items = await db.getAll(collection);
      return items.filter((item) => {
        if (!includeDeleted && item.deletedAt) return false;
        if (!includeArchived && item.archived) return false;
        return true;
      });
    },

    async save(collection, input, { skipOutbox = false, preserveTimestamps = false } = {}) {
      assertEntityCollection(collection);
      const ts = nowIso();
      const id = input.id || generateId();
      const existing = await db.get(collection, id);

      const entity = {
        ...input,
        id,
        createdAt: preserveTimestamps && input.createdAt
          ? input.createdAt
          : existing?.createdAt || input.createdAt || ts,
        updatedAt: preserveTimestamps && input.updatedAt ? input.updatedAt : ts,
        deletedAt: input.deletedAt ?? null,
      };

      const ops = [{ type: 'put', store: collection, value: entity }];
      if (!skipOutbox) {
        ops.push({ type: 'put', store: 'outbox', value: outboxEntry(collection, entity, ts) });
      }
      await db.batch(ops);
      emitChange(collection, 'save', [entity.id]);
      return entity;
    },

    async saveMany(collection, inputs, { skipOutbox = false, preserveTimestamps = false } = {}) {
      assertEntityCollection(collection);
      if (!inputs.length) return [];

      const ts = nowIso();
      const existingList = await db.getAll(collection);
      const existingMap = new Map(existingList.map((e) => [e.id, e]));

      const ops = [];
      const saved = [];
      for (const input of inputs) {
        const id = input.id || generateId();
        const existing = existingMap.get(id);
        const entity = {
          ...input,
          id,
          createdAt: preserveTimestamps && input.createdAt
            ? input.createdAt
            : existing?.createdAt || input.createdAt || ts,
          updatedAt: preserveTimestamps && input.updatedAt ? input.updatedAt : ts,
          deletedAt: input.deletedAt ?? null,
        };
        saved.push(entity);
        ops.push({ type: 'put', store: collection, value: entity });
        if (!skipOutbox) {
          ops.push({ type: 'put', store: 'outbox', value: outboxEntry(collection, entity, ts) });
        }
      }

      await db.batch(ops);
      emitChange(collection, 'saveMany', saved.map((e) => e.id));
      return saved;
    },

    async softDelete(collection, id, { skipOutbox = false } = {}) {
      assertEntityCollection(collection);
      const existing = await db.get(collection, id);
      if (!existing) return null;

      // Protect accounts and categories that have records from deletion; archive instead
      if (collection === 'accounts' || collection === 'categories') {
        const allRecords = await db.getAll('records');
        const hasRefs = allRecords.some((r) =>
          collection === 'accounts'
            ? r.accountId === id || r.toAccountId === id
            : r.categoryId === id
        );
        if (hasRefs) {
          return repo.save(collection, { ...existing, archived: true }, { skipOutbox });
        }
      }

      const ts = nowIso();
      const tombstone = {
        ...existing,
        updatedAt: ts,
        deletedAt: ts,
      };
      const ops = [{ type: 'put', store: collection, value: tombstone }];
      if (!skipOutbox) {
        ops.push({ type: 'put', store: 'outbox', value: outboxEntry(collection, tombstone, ts) });
      }
      await db.batch(ops);
      emitChange(collection, 'delete', [id]);
      return tombstone;
    },

    async restore(collection, id, { skipOutbox = false } = {}) {
      assertEntityCollection(collection);
      const existing = await db.get(collection, id);
      if (!existing) return null;

      const ts = nowIso();
      const restored = {
        ...existing,
        updatedAt: ts,
        deletedAt: null,
      };
      const ops = [{ type: 'put', store: collection, value: restored }];
      if (!skipOutbox) {
        ops.push({ type: 'put', store: 'outbox', value: outboxEntry(collection, restored, ts) });
      }
      await db.batch(ops);
      emitChange(collection, 'restore', [id]);
      return restored;
    },

    async getSettings() {
      const stored = await db.get('settings', 'main');
      if (!stored || stored.deletedAt) {
        return { ...DEFAULT_SETTINGS };
      }
      return { ...DEFAULT_SETTINGS, ...stored };
    },

    async updateSettings(patch, opts = {}) {
      const current = await repo.getSettings();
      return repo.save('settings', { ...current, ...patch, id: 'main' }, opts);
    },

    async getMeta(key, fallback = null) {
      const row = await db.get('meta', key);
      return row ? row.value : fallback;
    },

    async setMeta(key, value) {
      await db.put('meta', { key, value, updatedAt: nowIso() });
      emitChange('meta', 'save', [key]);
      return value;
    },

    async getOutbox() {
      return db.getAll('outbox');
    },

    async clearOutboxKeys(keys) {
      await db.deleteMany('outbox', keys);
    },

    /**
     * Seeds a fresh install with default settings, Cash account, and v1 categories.
     * Safe to call on every startup; no-op once accounts or categories exist.
     */
    async seedIfEmpty() {
      const [accounts, categories, settings] = await Promise.all([
        db.getAll('accounts'),
        db.getAll('categories'),
        db.get('settings', 'main'),
      ]);

      if (accounts.length > 0 || categories.length > 0) {
        if (!settings) {
          await repo.save('settings', { ...DEFAULT_SETTINGS }, { skipOutbox: true });
        }
        return { seeded: false };
      }

      await repo.saveMany('accounts', DEFAULT_ACCOUNTS.map((a) => ({ ...a })), { skipOutbox: true });
      await repo.saveMany('categories', DEFAULT_CATEGORIES.map((c) => ({ ...c })), { skipOutbox: true });
      await repo.save('settings', { ...DEFAULT_SETTINGS }, { skipOutbox: true });
      await repo.setMeta('seededAt', nowIso());

      return {
        seeded: true,
        accountsCount: DEFAULT_ACCOUNTS.length,
        categoriesCount: DEFAULT_CATEGORIES.length,
      };
    },
  };

  return repo;
}

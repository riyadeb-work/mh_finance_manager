/**
 * Data repository for Unspent.
 * Enforces UUID generation, timestamps, soft deletes, outbox tracking for sync,
 * archive-only protection for accounts/categories with records, and derived balances.
 */

import { normalizeCurrencyCode } from '../core/money.js';
import { ENTITY_STORES } from './db.js';
import {
  DEFAULT_ACCOUNTS,
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
  SEED_TIMESTAMP,
  SYNCED_SETTINGS_FIELDS,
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

/**
 * Returns an ISO timestamp strictly greater than previousIso (if provided),
 * preventing same-millisecond update/tombstone collisions during sync reconciliation.
 * @param {string|null|undefined} previousIso
 * @returns {string}
 */
export function nextUpdatedAt(previousIso) {
  const nowMs = Date.now();
  const prevMs = previousIso ? Date.parse(previousIso) : NaN;
  const nextMs = Number.isFinite(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs;
  return new Date(nextMs).toISOString();
}

function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawDay = Number(src.cycleStartDay);
  const cycleStartDay =
    Number.isInteger(rawDay) && rawDay >= 1 && rawDay <= 28
      ? rawDay
      : DEFAULT_SETTINGS.cycleStartDay;

  const rawWarn = Number(src.warnPct);
  const warnPct = Number.isFinite(rawWarn)
    ? Math.min(100, Math.max(10, rawWarn))
    : DEFAULT_SETTINGS.warnPct;

  const rawPace = Number(src.paceTolerancePct);
  const paceTolerancePct = Number.isFinite(rawPace)
    ? Math.min(100, Math.max(0, rawPace))
    : DEFAULT_SETTINGS.paceTolerancePct;

  const rawLimit = Number(src.monthlyCycleLimit);
  const monthlyCycleLimit =
    Number.isSafeInteger(rawLimit) && rawLimit >= 0
      ? rawLimit
      : Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.round(rawLimit)
        : 0;

  const out = {
    ...DEFAULT_SETTINGS,
    ...src,
    id: 'main',
    currency: normalizeCurrencyCode(src.currency),
    locale: typeof src.locale === 'string' && src.locale.trim()
      ? src.locale.trim()
      : DEFAULT_SETTINGS.locale,
    cycleStartDay,
    warnPct,
    paceTolerancePct,
    defaultAccountId: typeof src.defaultAccountId === 'string' && src.defaultAccountId
      ? src.defaultAccountId
      : DEFAULT_SETTINGS.defaultAccountId,
    monthlyCycleLimit,
  };

  if (src.fieldUpdatedAt && typeof src.fieldUpdatedAt === 'object' && !Array.isArray(src.fieldUpdatedAt)) {
    const cleanFieldTs = {};
    for (const [k, v] of Object.entries(src.fieldUpdatedAt)) {
      if (typeof v === 'string' && v) cleanFieldTs[k] = v;
    }
    out.fieldUpdatedAt = cleanFieldTs;
  }

  return out;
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
 * Sorts categories by user-defined sortOrder (ascending), then name.
 * @param {Array<object>} categories
 * @returns {Array<object>}
 */
export function sortCategories(categories) {
  return [...(categories || [])].sort((a, b) => {
    const ao = Number.isFinite(a?.sortOrder) ? a.sortOrder : Number.MAX_SAFE_INTEGER;
    const bo = Number.isFinite(b?.sortOrder) ? b.sortOrder : Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return String(a?.name || '').localeCompare(String(b?.name || ''));
  });
}

/**
 * Permanently deletes (soft-delete tombstone for sync) a category even if referenced by records.
 * Reassigns referencing records, planned bills, and budget version categoryIds to reassignToId (or null).
 * Returns snapshots so callers can offer an exact Undo action.
 */
export async function forceDeleteCategory(repo, id, { reassignToId = null, skipOutbox = false } = {}) {
  const existing = await repo.getById('categories', id);
  if (!existing) return null;

  const targetId = reassignToId && reassignToId !== id ? reassignToId : null;
  const allRecords = await repo.db.getAll('records');
  const matchingRecords = allRecords.filter((r) => r.categoryId === id);
  const previousRecords = matchingRecords.map((r) => structuredClone(r));
  if (matchingRecords.length > 0) {
    await repo.saveMany(
      'records',
      matchingRecords.map((r) => ({ ...r, categoryId: targetId })),
      { skipOutbox }
    );
  }

  const allPlanned = await repo.db.getAll('planned');
  const matchingPlanned = allPlanned.filter((p) => p.categoryId === id);
  const previousPlanned = matchingPlanned.map((p) => structuredClone(p));
  if (matchingPlanned.length > 0) {
    await repo.saveMany(
      'planned',
      matchingPlanned.map((p) => ({ ...p, categoryId: targetId })),
      { skipOutbox }
    );
  }

  const allBudgets = await repo.db.getAll('budgets');
  const matchingBudgets = allBudgets.filter((b) =>
    Array.isArray(b.versions) && b.versions.some((v) => Array.isArray(v.categoryIds) && v.categoryIds.includes(id))
  );
  const previousBudgets = matchingBudgets.map((b) => structuredClone(b));
  if (matchingBudgets.length > 0) {
    const updatedBudgets = matchingBudgets.map((b) => ({
      ...b,
      versions: b.versions.map((v) => {
        if (!Array.isArray(v.categoryIds) || !v.categoryIds.includes(id)) return v;
        const nextIds = [];
        for (const cid of v.categoryIds) {
          const mapped = cid === id ? targetId : cid;
          if (mapped && !nextIds.includes(mapped)) nextIds.push(mapped);
        }
        return { ...v, categoryIds: nextIds };
      }),
    }));
    await repo.saveMany('budgets', updatedBudgets, { skipOutbox });
  }

  const ts = nowIso();
  const tombstone = {
    ...existing,
    updatedAt: ts,
    deletedAt: ts,
  };
  const ops = [{ type: 'put', store: 'categories', value: tombstone }];
  if (!skipOutbox) {
    ops.push({ type: 'put', store: 'outbox', value: outboxEntry('categories', tombstone, ts) });
  }
  await repo.db.batch(ops);

  return {
    deleted: tombstone,
    reassignedRecordsCount: matchingRecords.filter((r) => !r.deletedAt).length,
    previousRecords,
    previousPlanned,
    previousBudgets,
  };
}

/**
 * Permanently deletes (soft-delete tombstone for sync) an account even if referenced by records.
 * Reassigns referencing records (accountId/toAccountId), planned bills, rent, and defaultAccountId
 * to reassignToId. Returns snapshots so callers can offer an exact Undo action.
 */
export async function forceDeleteAccount(repo, id, { reassignToId = null, skipOutbox = false } = {}) {
  const existing = await repo.getById('accounts', id);
  if (!existing) return null;

  const targetId = reassignToId && reassignToId !== id ? reassignToId : null;
  const allRecords = await repo.db.getAll('records');
  const matchingRecords = allRecords.filter((r) => r.accountId === id || r.toAccountId === id);
  const previousRecords = matchingRecords.map((r) => structuredClone(r));

  if (matchingRecords.length > 0 && !targetId) {
    throw new Error('Choose another account to reassign existing records before deleting this account.');
  }

  if (matchingRecords.length > 0) {
    await repo.saveMany(
      'records',
      matchingRecords.map((r) => ({
        ...r,
        accountId: r.accountId === id ? targetId : r.accountId,
        toAccountId: r.toAccountId === id ? targetId : r.toAccountId,
      })),
      { skipOutbox }
    );
  }

  const allPlanned = await repo.db.getAll('planned');
  const matchingPlanned = allPlanned.filter((p) => p.accountId === id);
  const previousPlanned = matchingPlanned.map((p) => structuredClone(p));
  if (matchingPlanned.length > 0) {
    await repo.saveMany(
      'planned',
      matchingPlanned.map((p) => ({ ...p, accountId: targetId || p.accountId })),
      { skipOutbox }
    );
  }

  const allRent = await repo.db.getAll('rent');
  const matchingRent = allRent.filter((rt) => rt.accountId === id);
  const previousRent = matchingRent.map((rt) => structuredClone(rt));
  if (matchingRent.length > 0) {
    await repo.saveMany(
      'rent',
      matchingRent.map((rt) => ({ ...rt, accountId: targetId || '' })),
      { skipOutbox }
    );
  }

  const settings = await repo.getSettings();
  const previousDefaultAccountId = settings.defaultAccountId;
  if (settings.defaultAccountId === id && targetId) {
    await repo.updateSettings({ defaultAccountId: targetId }, { skipOutbox });
  }

  const ts = nowIso();
  const tombstone = {
    ...existing,
    updatedAt: ts,
    deletedAt: ts,
  };
  const ops = [{ type: 'put', store: 'accounts', value: tombstone }];
  if (!skipOutbox) {
    ops.push({ type: 'put', store: 'outbox', value: outboxEntry('accounts', tombstone, ts) });
  }
  await repo.db.batch(ops);

  return {
    deleted: tombstone,
    reassignedRecordsCount: matchingRecords.filter((r) => !r.deletedAt).length,
    previousRecords,
    previousPlanned,
    previousRent,
    previousDefaultAccountId,
  };
}

/**
 * Clears all entity stores and outbox, resets sync/backup metadata, and re-seeds fresh defaults.
 * Preserves device-only preferences (theme, PIN, autoSyncEnabled, cloudAuthExpected).
 * @param {object} repo
 */
export async function factoryResetLocal(repo) {
  for (const store of ENTITY_STORES) {
    await repo.db.clear(store);
  }
  await repo.db.clear('outbox');
  await repo.setMeta('lastSyncAt', null);
  await repo.setMeta('lastBackupAt', null);
  await repo.setMeta('lastUsedAccountId', null);
  await repo.setMeta('seededAt', null);
  await repo.seedIfEmpty();
  return { ok: true, resetAt: nowIso() };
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
      const id = input.id || generateId();
      const existing = await db.get(collection, id);
      const ts = preserveTimestamps && input.updatedAt
        ? input.updatedAt
        : nextUpdatedAt(existing?.updatedAt);

      const entity = {
        ...input,
        id,
        createdAt: preserveTimestamps && input.createdAt
          ? input.createdAt
          : existing?.createdAt || input.createdAt || ts,
        updatedAt: ts,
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

      const existingList = await db.getAll(collection);
      const existingMap = new Map(existingList.map((e) => [e.id, e]));

      const ops = [];
      const saved = [];
      for (const input of inputs) {
        const id = input.id || generateId();
        const existing = existingMap.get(id);
        const ts = preserveTimestamps && input.updatedAt
          ? input.updatedAt
          : nextUpdatedAt(existing?.updatedAt);
        const entity = {
          ...input,
          id,
          createdAt: preserveTimestamps && input.createdAt
            ? input.createdAt
            : existing?.createdAt || input.createdAt || ts,
          updatedAt: ts,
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

      const ts = nextUpdatedAt(existing.updatedAt);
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

      const ts = nextUpdatedAt(existing.updatedAt);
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
        return normalizeSettings(DEFAULT_SETTINGS);
      }
      return normalizeSettings(stored);
    },

    async updateSettings(patch, opts = {}) {
      const stored = await db.get('settings', 'main');
      const current = !stored || stored.deletedAt
        ? normalizeSettings(DEFAULT_SETTINGS)
        : normalizeSettings(stored);
      const safePatch = patch && typeof patch === 'object' ? { ...patch } : {};
      delete safePatch.fieldUpdatedAt;

      const ts = nextUpdatedAt(stored?.updatedAt || current.updatedAt);
      const fieldUpdatedAt = {};

      if (stored?.fieldUpdatedAt && typeof stored.fieldUpdatedAt === 'object' && !Array.isArray(stored.fieldUpdatedAt)) {
        for (const [k, v] of Object.entries(stored.fieldUpdatedAt)) {
          if (typeof v === 'string' && v) fieldUpdatedAt[k] = v;
        }
      } else if (stored && !stored.deletedAt && stored.updatedAt && stored.updatedAt !== SEED_TIMESTAMP) {
        // Backfill legacy settings doc timestamps so untouched fields stay intact during merge
        for (const field of SYNCED_SETTINGS_FIELDS) {
          if (Object.prototype.hasOwnProperty.call(stored, field) && stored[field] !== undefined) {
            fieldUpdatedAt[field] = stored.updatedAt;
          }
        }
      }

      for (const field of SYNCED_SETTINGS_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(safePatch, field) && safePatch[field] !== undefined) {
          fieldUpdatedAt[field] = ts;
        }
      }

      const next = normalizeSettings({
        ...current,
        ...safePatch,
        id: 'main',
        fieldUpdatedAt,
        createdAt: stored?.createdAt || current.createdAt || ts,
        updatedAt: ts,
        deletedAt: null,
      });

      return repo.save('settings', next, { ...opts, preserveTimestamps: opts.preserveTimestamps ?? true });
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

      const seedOpts = { skipOutbox: true, preserveTimestamps: true };
      const stampSeed = (item) => ({
        ...item,
        createdAt: SEED_TIMESTAMP,
        updatedAt: SEED_TIMESTAMP,
        deletedAt: null,
      });

      if (accounts.length > 0 || categories.length > 0) {
        if (!settings) {
          await repo.save('settings', stampSeed(DEFAULT_SETTINGS), seedOpts);
        }
        return { seeded: false };
      }

      await repo.saveMany('accounts', DEFAULT_ACCOUNTS.map(stampSeed), seedOpts);
      await repo.saveMany('categories', DEFAULT_CATEGORIES.map(stampSeed), seedOpts);
      await repo.save('settings', stampSeed(DEFAULT_SETTINGS), seedOpts);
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

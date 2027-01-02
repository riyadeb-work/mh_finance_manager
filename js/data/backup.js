/**
 * Schema-validated JSON backup, import preview, and safe restore for Unspent.
 * Supports both v2 backup JSON and legacy v1 JSON backups.
 * Always creates a safety backup before replacing or merging.
 */

import { isValidDateStr } from '../core/dates.js';
import { ENTITY_STORES } from './db.js';
import { isV1Payload, migrateV1Data, summarizeRecordsByType, transformV1ToV2 } from './migrate.js';
import { nowIso } from './repo.js';

// Keep legacy backup format identifier so existing exported backups remain compatible.
export const BACKUP_FORMAT = 'mh-wallet-v2-backup';
export const BACKUP_SCHEMA_VERSION = 2;

const VALID_ACCOUNT_TYPES = new Set(['Bank', 'Cash', 'Credit', 'Savings', 'Investment']);
const VALID_RECORD_TYPES = new Set(['expense', 'income', 'transfer', 'refund']);
const VALID_BUDGET_MODES = new Set(['daily', 'monthly']);
const VALID_BUDGET_PACING = new Set(['daily', 'cycle']);
const VALID_BUDGET_ROLLOVER = new Set(['spread', 'none']);

/**
 * Exports all entity stores from IndexedDB into a v2 backup object.
 * @param {object} repo
 * @param {{ includeDeleted?: boolean, updateLastBackupMeta?: boolean }} [options]
 */
export async function exportBackup(
  repo,
  { includeDeleted = false, updateLastBackupMeta = true } = {}
) {
  const data = {};
  for (const store of ENTITY_STORES) {
    data[store] = await repo.list(store, { includeDeleted, includeArchived: true });
  }

  const exportedAt = nowIso();
  if (updateLastBackupMeta) {
    await repo.setMeta('lastBackupAt', exportedAt);
  }

  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt,
    data,
  };
}

/**
 * Detects whether a parsed JSON payload is a v2 backup, a v1 backup, or unknown.
 * @param {unknown} payload
 * @returns {'v2'|'v1'|'unknown'}
 */
export function detectBackupFormat(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'unknown';
  }
  if (
    payload.format === BACKUP_FORMAT &&
    payload.schemaVersion === BACKUP_SCHEMA_VERSION &&
    payload.data &&
    typeof payload.data === 'object'
  ) {
    return 'v2';
  }
  if (isV1Payload(payload)) {
    return 'v1';
  }
  return 'unknown';
}

/**
 * Validates a v2 or v1 backup payload against the schema.
 * @param {unknown} payload
 * @returns {{ valid: boolean, format: 'v2'|'v1'|'unknown', errors: string[], warnings: string[] }}
 */
export function validateBackupSchema(payload) {
  const format = detectBackupFormat(payload);
  const errors = [];
  const warnings = [];

  if (format === 'unknown') {
    return {
      valid: false,
      format,
      errors: ['Unrecognised backup format. Expected an Unspent (or legacy v1/v2) JSON backup.'],
      warnings,
    };
  }

  if (format === 'v1') {
    try {
      const { report } = transformV1ToV2(payload);
      warnings.push(...report.warnings);
      return { valid: report.totalsMatch, format: 'v1', errors, warnings };
    } catch (err) {
      return { valid: false, format: 'v1', errors: [err.message], warnings };
    }
  }

  // Validate v2 payload
  const { data } = payload;
  for (const store of ENTITY_STORES) {
    if (data[store] !== undefined && !Array.isArray(data[store])) {
      errors.push(`Collection "${store}" must be an array.`);
    }
  }

  if (Array.isArray(data.accounts)) {
    for (const acc of data.accounts) {
      if (!acc || typeof acc.id !== 'string' || !acc.id) {
        errors.push('Every account must have a non-empty string id.');
      }
      if (!VALID_ACCOUNT_TYPES.has(acc?.type)) {
        errors.push(`Account "${acc?.name || acc?.id}" has invalid type "${acc?.type}".`);
      }
      if (!Number.isSafeInteger(acc?.openingBalance ?? 0)) {
        errors.push(`Account "${acc?.name || acc?.id}" openingBalance must be integer paise.`);
      }
    }
  }

  if (Array.isArray(data.records)) {
    for (const rec of data.records) {
      if (!rec || typeof rec.id !== 'string' || !rec.id) {
        errors.push('Every record must have a non-empty string id.');
      }
      if (!VALID_RECORD_TYPES.has(rec?.type)) {
        errors.push(`Record "${rec?.id}" has invalid type "${rec?.type}".`);
      }
      if (!Number.isSafeInteger(rec?.amount) || rec.amount < 0) {
        errors.push(`Record "${rec?.id}" amount must be a non-negative integer in paise.`);
      }
      if (!isValidDateStr(rec?.date)) {
        errors.push(`Record "${rec?.id}" has invalid date "${rec?.date}".`);
      }
    }
  }

  if (Array.isArray(data.budgets)) {
    for (const b of data.budgets) {
      if (!b || typeof b.id !== 'string' || !b.id) {
        errors.push('Every budget must have a non-empty string id.');
      }
      if (!Array.isArray(b?.versions) || b.versions.length === 0) {
        errors.push(`Budget "${b?.name || b?.id}" must have at least one version.`);
        continue;
      }
      for (const v of b.versions) {
        if (!isValidDateStr(v?.effectiveFrom)) {
          errors.push(`Budget "${b?.name || b?.id}" has invalid effectiveFrom date.`);
        }
        if (!VALID_BUDGET_MODES.has(v?.mode)) {
          errors.push(`Budget "${b?.name || b?.id}" has invalid mode "${v?.mode}".`);
        }
        if (!VALID_BUDGET_PACING.has(v?.pacing)) {
          errors.push(`Budget "${b?.name || b?.id}" has invalid pacing "${v?.pacing}".`);
        }
        if (!VALID_BUDGET_ROLLOVER.has(v?.rollover)) {
          errors.push(`Budget "${b?.name || b?.id}" has invalid rollover "${v?.rollover}".`);
        }
        if (!Number.isSafeInteger(v?.amount) || v.amount < 0) {
          errors.push(`Budget "${b?.name || b?.id}" amount must be non-negative integer paise.`);
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    format: 'v2',
    errors,
    warnings,
  };
}

function computeDateRange(records) {
  let earliest = null;
  let latest = null;
  for (const r of records || []) {
    if (!r || r.deletedAt || !isValidDateStr(r.date)) continue;
    if (!earliest || r.date < earliest) earliest = r.date;
    if (!latest || r.date > latest) latest = r.date;
  }
  return { earliest, latest };
}

/**
 * Generates an import preview (validation status, counts, date range, totals by type)
 * without touching IndexedDB.
 * @param {unknown} payload
 */
export function previewImport(payload) {
  const validation = validateBackupSchema(payload);
  if (!validation.valid) {
    return {
      ...validation,
      counts: null,
      dateRange: { earliest: null, latest: null },
      totalsByType: null,
    };
  }

  if (validation.format === 'v1') {
    const { entities, report } = transformV1ToV2(payload);
    return {
      valid: true,
      format: 'v1',
      errors: [],
      warnings: report.warnings,
      counts: report.counts,
      dateRange: computeDateRange(entities.records),
      totalsByType: report.migratedTotalsByType,
    };
  }

  const d = payload.data;
  const active = (arr) => (Array.isArray(arr) ? arr.filter((x) => x && !x.deletedAt) : []);
  const activeRecords = active(d.records);
  const summary = summarizeRecordsByType(activeRecords, false);

  return {
    valid: true,
    format: 'v2',
    errors: [],
    warnings: validation.warnings,
    counts: {
      accounts: active(d.accounts).length,
      categories: active(d.categories).length,
      records: activeRecords.length,
      budgets: active(d.budgets).length,
      planned: active(d.planned).length,
      goals: active(d.goals).length,
      debts: active(d.debts).length,
      rent: active(d.rent).length,
    },
    dateRange: computeDateRange(activeRecords),
    totalsByType: summary.totals,
  };
}

/**
 * Restores a validated v2 or v1 backup into IndexedDB.
 * Always creates an automatic safety backup of existing data BEFORE replacing or merging.
 * @param {object} repo
 * @param {object} payload
 * @param {{ mode?: 'merge'|'replace', onSafetyBackup?: (backup: object) => void }} [options]
 */
export async function restoreBackup(repo, payload, { mode = 'merge', onSafetyBackup } = {}) {
  const validation = validateBackupSchema(payload);
  if (!validation.valid) {
    throw new Error(`Invalid backup file: ${validation.errors.join(' ')}`);
  }

  // Always capture a safety backup first
  const safetyBackup = await exportBackup(repo, {
    includeDeleted: true,
    updateLastBackupMeta: false,
  });
  if (typeof onSafetyBackup === 'function') {
    await onSafetyBackup(safetyBackup);
  }

  if (validation.format === 'v1') {
    const migrationResult = await migrateV1Data(repo, payload, { mode });
    return {
      ok: true,
      format: 'v1',
      mode,
      safetyBackup,
      report: migrationResult.report,
    };
  }

  // v2 restore
  const data = payload.data;
  if (mode === 'replace') {
    for (const store of ENTITY_STORES) {
      await repo.db.clear(store);
      const items = Array.isArray(data[store]) ? data[store] : [];
      if (items.length > 0) {
        await repo.saveMany(store, items, { preserveTimestamps: true });
      }
    }
  } else {
    // Merge per entity by updatedAt (newer wins)
    for (const store of ENTITY_STORES) {
      const incoming = Array.isArray(data[store]) ? data[store] : [];
      if (!incoming.length) continue;

      const existing = await repo.db.getAll(store);
      const existingMap = new Map(existing.map((e) => [e.id, e]));
      const toWrite = [];

      for (const item of incoming) {
        const cur = existingMap.get(item.id);
        if (!cur || !cur.updatedAt || (item.updatedAt && item.updatedAt >= cur.updatedAt)) {
          toWrite.push(item);
        }
      }
      if (toWrite.length > 0) {
        await repo.saveMany(store, toWrite, { preserveTimestamps: true });
      }
    }
  }

  const importedRecords = (Array.isArray(data.records) ? data.records : []).filter((r) => !r.deletedAt);
  const storedRecords = await repo.list('records');
  const storedSummary = summarizeRecordsByType(storedRecords, false);

  return {
    ok: true,
    format: 'v2',
    mode,
    safetyBackup,
    report: {
      importedRecordCount: importedRecords.length,
      totalRecordsAfterRestore: storedSummary.count,
      totalsByTypeAfterRestore: storedSummary.totals,
    },
  };
}

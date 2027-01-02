# Data Model — Unspent

## Storage Engine (`js/data/db.js`)

- **IndexedDB Name:** `mh_wallet_v2` (legacy name kept intentionally to preserve existing local user data).
- **IndexedDB Version:** `1`.
- **Node Test Adapter:** `createMemoryDatabase()` implements the exact same async contract (`get`, `getAll`, `getByIndex`, `put`, `putMany`, `delete`, `deleteMany`, `clear`, `batch`, `close`) with snapshot rollback in `batch()`.

### Object Stores

**Synced entity stores (`ENTITY_STORES`, `keyPath: 'id'`, mirrored to Firestore `users/{uid}/{collection}/{id}`):**

| Store | Indexes | Purpose |
|---|---|---|
| `settings` | *(none)* | Singleton doc `id: 'main'` for ledger/cycle config |
| `accounts` | `archived`, `updatedAt` | Bank, Cash, Credit, Savings, Investment accounts |
| `categories` | `type`, `archived`, `updatedAt` | Expense (needs/wants/savings) & income categories |
| `records` | `date`, `accountId`, `categoryId`, `type`, `plannedId`, `updatedAt` | Ledger entries (expense, income, transfer, refund) |
| `budgets` | `order`, `updatedAt` | Versioned category-group budgets |
| `planned` | `dueDate`, `status`, `updatedAt` | One-off or recurring bills |
| `goals` | `updatedAt` | Savings goals with embedded contributions array |
| `debts` | `settled`, `updatedAt` | Lent/borrowed IOUs with embedded payments array |
| `rent` | `updatedAt` | Singleton lease doc `id: 'main'` + checklist |

**Local-only stores (`LOCAL_STORES`, `keyPath: 'key'`, never synced):**

| Store | Indexes | Purpose |
|---|---|---|
| `outbox` | `collection`, `updatedAt` | Pending cloud sync queue; `key = "${collection}/${id}"` |
| `meta` | *(none)* | Device-only prefs & sync/backup metadata |

## Common Entity Envelope

Every entity persisted via `repo.save` / `repo.saveMany` carries:
- `id`: UUID string (except singletons `'main'` and default/migrated IDs like `'acc-cash'`, `'cat-*'`, `'v1-*'`).
- `createdAt`: ISO-8601 string (or `SEED_TIMESTAMP = '1970-01-01T00:00:00.000Z'` for untouched seeded rows).
- `updatedAt`: monotonic ISO-8601 string (`nextUpdatedAt(existing?.updatedAt)` guarantees rapid consecutive edits/deletes never collide on the same millisecond).
- `deletedAt`: `null` or ISO-8601 soft-delete tombstone (propagates across sync & enables Undo).

## Entity Shapes

All monetary amounts are **integer paise** (`1 INR = 100 paise`). All dates are local **`'YYYY-MM-DD'`** strings.

### `settings` (singleton `id: 'main'`)

Synced fields (`SYNCED_SETTINGS_FIELDS` in `js/data/defaults.js`):
- `currency`: ISO 4217 code (default `'INR'`, normalized via `normalizeCurrencyCode`)
- `locale`: string (default `'en-IN'`)
- `cycleStartDay`: integer `1..28` (default `1`) — edited on **Settings** ("Cycle start day")
- `warnPct`: number `10..100` (default `80`)
- `paceTolerancePct`: number `0..100` (default `10`)
- `defaultAccountId`: account ID string (default `'acc-cash'`)
- `monthlyCycleLimit`: non-negative integer paise (default `0`, `0` = unset) — edited on **Home** ("Cycle spending limit", homepage-only)

Sync metadata on `settings/main`:
- `fieldUpdatedAt`: `{ [fieldName]: '<ISO string>' }` — tracks per-field edit timestamps so concurrent offline edits (e.g., `monthlyCycleLimit` on Home vs `cycleStartDay` on Settings) merge field-by-field instead of overwriting each other.
- Legacy docs created before `fieldUpdatedAt` existed fall back to `entity.updatedAt` (unless `entity.updatedAt === SEED_TIMESTAMP`, which yields `''`).
- `repo.updateSettings(patch)` stamps only the `SYNCED_SETTINGS_FIELDS` keys present in `patch` (and backfills existing fields from `stored.updatedAt` when upgrading a non-seed legacy doc).

### `accounts`
- `name`, `type` (`'Bank' | 'Cash' | 'Credit' | 'Savings' | 'Investment'`), `openingBalance` (paise), `color`, `creditLimit` (paise), `statementDay` (`1..31 | null`), `dueDay` (`1..31 | null`), `archived` (boolean).
- **Balance is always derived** by `computeAccountBalance(account, records)` — never stored.

### `categories`
- `name`, `type` (`'expense' | 'income'`), `group` (`'needs' | 'wants' | 'savings' | 'income'`), `icon` (Material Symbols name), `color`, `archived` (boolean), optional `sortOrder` (number; sorted ascending with name tie-breaker via `sortCategories()`).

### `records`
- `type` (`'expense' | 'income' | 'transfer' | 'refund'`), `amount` (paise ≥ 0), `accountId`, `toAccountId` (transfers only, else `null`), `categoryId` (`null` for transfers), `date` (`YYYY-MM-DD`), `payee`, `note`, `tags` (`string[]`), `plannedId` (`string | null`), optional `plannedOccurrenceKey` (`"${plannedId}@${dueDate}"` to prevent double-logging recurring bills).

### `budgets`
- `name`, `icon`, `color`, `order` (number), `archivedFrom` (`'YYYY-MM-DD' | null`), `versions`: array of:
  ```js
  {
    effectiveFrom: 'YYYY-MM-DD', // cycle startDate this version applies from
    startDate: 'YYYY-MM-DD' | null, // optional mid-cycle start (reverts next cycle)
    categoryIds: string[],       // enforced 1 active budget per category per cycle
    mode: 'daily' | 'monthly',
    amount: number,              // paise (per day in 'daily' mode, per cycle in 'monthly')
    pacing: 'daily' | 'cycle',
    rollover: 'spread' | 'none',
    carryOver: boolean,          // carries positive unused remainder only (max depth 24)
  }
  ```

### `planned`
- `title`, `amount` (paise), `dueDate`, `anchorDay` (`1..31`, preserved across short months), `accountId`, `categoryId`, `recurrence` (`'once' | 'weekly' | 'monthly' | 'quarterly' | 'yearly'`), `status` (`'upcoming' | 'paid'`).

### `goals`
- `name`, `target` (paise), `contributions`: `Array<{ id, amount (paise), date, note }>`.

### `debts`
- `person`, `direction` (`'lent' | 'borrowed'`), `amount` (paise), `payments`: `Array<{ id, amount (paise), date }>`, `note`, `settled` (boolean).

### `rent` (singleton `id: 'main'`)
- `monthlyRent`, `maintenance`, `securityDeposit` (all paise), `accountId`, `landlordName`, `landlordPan`, `leaseStart`, `leaseEnd`, `escalationPct`, `checklist`: `Array<{ id, title, cost (paise), done }>`.

## Device-Only `meta` Keys (Never Synced)

| Key | Value / Purpose |
|---|---|
| `theme` | `'system' | 'light' | 'dark'` |
| `appLockPinHash` | SHA-256 hex of `'mh-wallet-pin:' + pin` (or `null`) |
| `notificationsEnabled` | boolean (browser Notification opt-in) |
| `autoSyncEnabled` | boolean (defaults `true` when unset) |
| `cloudAuthExpected` | boolean (gates calling `restoreAuthSession()` on boot) |
| `lastSyncAt` | ISO string (or `null`) |
| `lastBackupAt` | ISO string (or `null`) |
| `lastUsedAccountId` | account ID for Add Record default |
| `seededAt` | ISO string when fresh DB was first seeded |
| `v1MigratedAt` | ISO string of last v1 migration |
| `pwaInstallDismissedAt` | ISO string of last web install popup dismissal (7-day auto-popup cooldown) |

`factoryResetLocal(repo)` clears all `ENTITY_STORES` + `outbox`, resets `lastSyncAt`, `lastBackupAt`, `lastUsedAccountId`, `seededAt`, and re-seeds defaults with `SEED_TIMESTAMP`. It **preserves** `theme`, `appLockPinHash`, `notificationsEnabled`, `autoSyncEnabled`, and `cloudAuthExpected`.

## Firestore Schema & Rules

- **Path:** `users/{uid}/{collection}/{id}` (mirrors `ENTITY_STORES`).
- **Server field:** `_serverUpdatedAt: serverTimestamp()` added on `putEntity()` and stripped on reads; used for incremental `listChangedSince()`.
- **Special case:** `users/{uid}/settings/main` is **also fetched directly** during `syncWithRemoteAdapter()` if not already reconciled in the cycle, protecting against client clock skew or legacy docs without `_serverUpdatedAt`.
- **Rules (`firestore.rules`):** `request.auth != null && request.auth.uid == uid` on `/users/{uid}` and `/users/{uid}/{document=**}`; deny everything else.

## Backup & v1 Migration Formats

- **v2 backup (`js/data/backup.js`):** `{ format: 'mh-wallet-v2-backup', schemaVersion: 2, exportedAt, data: { settings, accounts, categories, records, budgets, planned, goals, debts, rent } }`.
- **Legacy v1 sources (`js/data/migrate.js`):** `localStorage` keys `mh_wallet_m3_v2`, `walletpro_m3_blank_v2`, or v1 JSON backup.
  - Rupees converted via `Math.round(amount * 100)`.
  - Preserves v1 IDs (idempotent).
  - Orphans reassigned to `cat-uncategorised-expense`, `cat-uncategorised-income`, or `acc-unknown` and listed in the report.
  - Post-write verification asserts record counts and totals by type match source.
  - `v1.darkMode` maps to device-only `meta.theme`, never `settings`.

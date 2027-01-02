# Runtime & Data Flows — Unspent

## 1. App Boot, Lock & Optional Cloud Session Restore (`js/app.js`)

```mermaid
flowchart TD
  A["boot()"] --> B["openDatabase() + createRepository()"]
  B --> C["repo.seedIfEmpty() (SEED_TIMESTAMP, skipOutbox)"]
  C --> D["Apply meta.theme (system / light / dark)"]
  D --> E{"meta.appLockPinHash set?"}
  E -- Yes --> F["Show #lock-root PIN screen until SHA-256 matches"]
  E -- No --> G["Wire cloud controller, nav, router.start()"]
  F --> G
  G --> H["registerServiceWorker() + checkStorageAndBackupReminder()"]
  H --> P["pwaInstall.attachRepo(repo) (web popup if not standalone / 7d cooldown)"]
  H --> I{"cloudAuthExpected && firebaseConfig && online?"}
  I -- Yes --> J["restoreAuthSession() (lazy Firebase SDK)"]
  J --> K{"user && autoSyncEnabled && online?"}
  K -- Yes --> L["runCloudSyncWithState()"]
  L --> M{"pulledCount > 0 on read route?"}
  M -- Yes --> N["rerender()"]
```

- Read routes eligible for silent boot auto-pull rerender: `['home', 'records', 'reports', 'more', 'budget']` (avoids wiping form drafts on `settings`, `accounts`, etc.).
- Local mutations fire `repo.subscribe`; when `autoSyncEnabled && online && !isSyncing && suppressAutoSyncDepth === 0`, `scheduleAutoSync()` debounces `1500ms` then calls `runCloudSyncWithState()`.
- Local backup imports and factory resets run inside `cloud.runWithoutAutoSync(fn)` so they **never auto-sync** to Firestore.

## 2. Bidirectional Cloud Sync & `settings/main` Merge (`js/data/sync.js`)

```mermaid
flowchart TD
  A["syncWithRemoteAdapter(repo, adapter)"] --> B["Step 1: Iterate local outbox"]
  B --> C{"collection == 'settings'?"}
  C -- Yes --> D["reconcileSettings(local, remote) (per-field LWW)"]
  C -- No --> E["reconcileEntity(local, remote) (doc LWW by updatedAt)"]
  D --> F["Save merged locally (skipOutbox) if localChanged; putEntity if remoteChanged"]
  E --> G["Save remote locally if winner=='remote'; putEntity if winner=='local'"]
  F --> H["clearOutboxKeys(pushedKeys)"]
  G --> H
  H --> I["Step 2: listChangedSince(col, lastSyncAt) for all ENTITY_STORES"]
  I --> J["For 'settings' docs not yet handled: reconcileSettings()"]
  I --> K["For other cols: reconcileEntity()"]
  J --> L{"handledSettingsIds has 'main'?"}
  K --> L
  L -- No --> M["Direct getEntity('settings', 'main') + reconcileSettings()"]
  L -- Yes --> N["Set meta.lastSyncAt = nowIso()"]
  M --> N
```

Key guarantees:
- **New/empty device safety:** `seedIfEmpty()` writes defaults with `SEED_TIMESTAMP` (`1970-01-01T00:00:00.000Z`) and `skipOutbox: true`. Any real remote edit (even legacy docs without `fieldUpdatedAt`) beats seeded defaults.
- **Concurrent Cycle Settings merge:** `monthlyCycleLimit` (edited on Home) and `cycleStartDay` (edited on Settings) each carry their own `fieldUpdatedAt[field]` timestamp; concurrent offline edits merge cleanly instead of clobbering each other.
- **Explicit clear propagation:** setting `monthlyCycleLimit` back to `0` (or `cycleStartDay` back to `1`) passes that key in `repo.updateSettings(patch)` and stamps `fieldUpdatedAt[field]`, so clears propagate across devices.
- **Clock-skew / legacy-doc resilience:** Step 2 directly checks `getEntity('settings', 'main')` once per sync if not already handled.
- **Monotonic timestamps:** `nextUpdatedAt(existing?.updatedAt)` guarantees same-millisecond consecutive mutations (e.g., `save` → `softDelete`) always advance `updatedAt` by ≥1 ms.
- **Force Push / Force Pull:** always call `exportBackup(repo, { includeDeleted: true, updateLastBackupMeta: false })` and trigger `onSafetyBackup` download **before** overwriting cloud or local stores. Both require typed confirmation (`FORCE PUSH` / `FORCE PULL`).

## 3. Add / Edit / Duplicate Record (`js/ui/components/add-sheet.js`)

1. Mobile (`<720px`) renders full-screen fixed `100dvh` with height-adaptive paged 4-column category grid; desktop (`>=720px`) renders centered modal dialog with recent chips + full grid.
2. Live feedback on amount/date/category change:
   - `previewRecordImpact()` shows before/after allowance & cycle remainder for `expense`/`refund`.
   - `findLikelyDuplicateRecord()` warns on matching `(type, amount, categoryId, date)`.
3. On Save:
   - Validates amount `> 0`, valid `YYYY-MM-DD`, distinct accounts for transfers.
   - Calls `repo.save('records', payload)` and `repo.setMeta('lastUsedAccountId', state.accountId)`.
   - Calls `ctx.onSaved(saved)` → triggers `notifyIfLimitCrossed(repo, saved)` (updates badge & optional browser Notification) and rerenders current screen.
   - Shows Undo toast (restores previous snapshot on edit, or `softDelete` on create).

## 4. Pure Budget Engine (`js/core/budget.js` + `js/core/cycle.js`)

- **Cycle calculation:** `getCycleForDate(dateStr, cycleStartDay 1..28)` returns `{ id, startDate, endDate, days (28..31), label, rangeLabel }`. `id === startDate`.
- **Version selection:** `getBudgetVersionForCycle(budget, cycle)` picks latest version with `effectiveFrom <= cycle.endDate` (and `startDate <= cycle.endDate`), skipping deleted or archived (`archivedFrom <= cycle.startDate`). Past cycles remain intact when editing via `applyBudgetVersionEdit()`.
- **Net spending:** `expense` adds paise, `refund` subtracts paise; `income`, `transfer`, and `deletedAt` records are ignored.
- **Limits:**
  - `mode: 'daily'` → `baseLimit = amount * N` (scales with real cycle length or remaining mid-cycle days).
  - `mode: 'monthly'` → `baseLimit = amount` (or `floorDivToWholeRupee(amount * N, fullN)` for mid-cycle `startDate`).
  - `carryOver: true` → adds previous cycle's positive `leftThisCycle` only (overspend never carries; max depth 24).
- **Daily allowance (`pacing === 'daily'` & `state === 'current'`):**
  - `pool = limit - spentBefore - future`
  - `rollover === 'spread'`: `daysLeft === 1 ? pool : floorDivToWholeRupee(pool, daysLeft)` (exact paise on last day).
  - `rollover === 'none'`: `min(pool, mode === 'daily' ? amount : floorDivToWholeRupee(limit, N))`.
  - Forecast computed once `i >= 4`: `Math.round((spentToDate * N) / i)`.
  - Ahead-of-pace uses exact integer comparison: `spentToDate * N * 100 > limit * i * (100 + paceTolerancePct)`.
- **Strict status precedence (first match wins):**
  `OVER_CYCLE` > `OVER_TODAY` > `AHEAD_OF_PACE` > `NEAR` > `ON_TRACK`.
- **Home aggregate (`evaluateAllBudgets`):** cards sorted by severity desc, then `order` asc, then `name`. `heroToday` sums daily-paced budgets; `cycleSummary` sums all active budgets.

## 5. Planned Bills, Rent & Reports

- **Planned bills (`js/ui/plan.js` + `js/core/recurrence.js`):**
  - `isBillOccurrenceAlreadyLogged(plannedId, dueDate, records)` checks `plannedOccurrenceKey === "${plannedId}@${dueDate}"` (or matching `plannedId + date`) to prevent duplicate logging.
  - `getNextDueDate(dueDate, recurrence, anchorDay)` clamps via `addMonthsClamped` (31 Jan → 28 Feb → 31 Mar).
- **Rent quick-log (`js/ui/rent.js`):**
  - `findRentRecordInCycle(cycle, records, rentCatId)` warns via `openConfirmDialog` before logging rent twice in one cycle.
  - Tags logged expense with `'rent'` so Reports aggregates it by Indian Financial Year (Apr 1 – Mar 31) for HRA summary.
- **Reports accounting rules (`js/core/reports.js`):**
  - Transfers never count as income or expense.
  - Transfers into `Savings` or `Investment` accounts (from non-Savings/Investment) count toward savings & savings rate.
  - `exportRecordsToCsv()` quotes every cell and prefixes cells starting with `= + - @` with `'` against formula injection.
- **Backup & Restore (`js/data/backup.js`):**
  - Validates v1 or v2 JSON, shows preview counts/date range without mutating DB.
  - Always downloads safety backup before **Merge** (`item.updatedAt >= cur.updatedAt`) or **Replace all**.
  - Executed inside `runWithoutAutoSync()` so user must explicitly tap **Sync All Now** to upload imported data.

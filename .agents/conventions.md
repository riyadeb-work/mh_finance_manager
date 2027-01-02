# Conventions & Guardrails — Unspent

## Enforced Static Safety Rules (`tests/shell.test.js`)

Across all files in `js/`:
- **No `.innerHTML`** — construct DOM strictly via `el()`, `icon()`, `clear()`, and text nodes (`js/ui/dom.js`).
- **No `alert()`, `confirm()`, `prompt()`** — use `openConfirmDialog()` (`js/ui/components/dialog.js`) or `showToast()` (`js/ui/components/toast.js`).
- **No `new Date('YYYY-MM-DD')`** — parse/compare/shift dates exclusively via `js/core/dates.js`.
- **Valid relative `manifest.webmanifest`** — `start_url` and icon paths must start with `./` and exist on disk.
- **Exact `sw.js` `PRECACHE_ASSETS`** — every listed path (except `./`) must exist on disk.

## Domain & Persistence Rules

- **Money:** integer paise only (`assertPaise`, `toPaise`, `parseMoneyInput`, `floorDivToWholeRupee`). Convert via `toRupees()` only at display/chart/export boundaries.
- **Currency:** always normalize with `normalizeCurrencyCode()` so legacy symbols like `'₹'` or `'Rs.'` never throw in `Intl.NumberFormat`.
- **Cycles:** `cycleStartDay` must be an integer `1..28` (`assertCycleStartDay`). Cycle lengths are real calendar days (28–31).
- **Budgets:** enforce 1 active budget per category per cycle via `validateCategoryAssignment()`. Edit budgets via `applyBudgetVersionEdit()` so historical cycles stay unchanged.
- **Soft-deletes & protection:** `repo.softDelete()` archives `accounts`/`categories` referenced by records. Explicit permanent removal (with user-chosen reassignment + Undo snapshot) goes through `forceDeleteAccount()` / `forceDeleteCategory()`.
- **Settings updates:** always use `repo.updateSettings(patch)` passing **only the changed keys** so `fieldUpdatedAt` doesn't falsely bump untouched fields during cross-device sync (see `js/ui/settings.js`).
- **Device-only prefs:** store in `meta`, never `settings`. Never push `theme`, PIN, notifications, or `autoSyncEnabled` to Firestore.
- **Legacy compatibility IDs (do not rename):**
  - IndexedDB name: `mh_wallet_v2`
  - Backup format: `mh-wallet-v2-backup` (schemaVersion `2`)
  - App Lock PIN salt prefix: `mh-wallet-pin:`
  - Legacy v1 `localStorage` keys: `mh_wallet_m3_v2`, `walletpro_m3_blank_v2`

## UI, CSS & Accessibility

- **Colors & dark mode:** use CSS custom properties from `css/tokens.css` (`--bg`, `--surface`, `--surface-2`, `--text`, `--text-muted`, `--border`, `--accent`, `--ok`, `--warn`, `--danger` and their `-soft`/`-border` pairs). Never hardcode colors that break `:root[data-theme='dark']`.
- **Typography & numbers:** apply `.num` / `.money` (`font-variant-numeric: tabular-nums`) on figures, dates, percentages, and table numeric columns.
- **Status indicators:** never rely on color alone — use `renderStatusChip(status)` (color + icon + text).
- **Charts:** pair every Chart.js canvas with an accessible `aria-label` and a text or collapsible table alternative. Destroy chart instances on rerender (see `home.js` / `reports.js`).
- **Homepage-only features:** **Cycle spending limit** (`settings.monthlyCycleLimit`) and the **Spending by category** doughnut chart live strictly on `#home` (`js/ui/home.js`). Do not duplicate them into Settings or other screens unless requested.
- **Destructive actions:** require typed confirmation (`RESET`, `RESET ALL`, `FORCE PUSH`, `FORCE PULL`) and download an automatic JSON safety backup first.
- **Responsive breakpoint:** Add Record switches mobile full-screen vs desktop modal at `720px`; app shell switches bottom nav vs sticky sidebar at `840px`. Respect `prefers-reduced-motion` and `@media print`.
- **Icons:** Material Symbols Rounded via `icon('name')`; check that the glyph exists in the vendored subset `vendor/fonts/material-symbols-rounded.woff2`.

## Verification Checklist Before Finishing Edits

1. Syntax check edited JS files: `node --check <file>`
2. Run full test suite: `npm test` (must pass 100% — covers `budget`, `cycle`, `dates`, `money`, `recurrence`, `reports`, `data`, `sync`, `shell`).
3. If you added/removed/renamed any static asset, update `sw.js` `PRECACHE_ASSETS` (and bump `CACHE_VERSION` when releasing).
4. If you changed schema, sync, routes, or invariants, update the corresponding doc in `.agents/` (and `AGENTS.md` if it's an always-on rule).
5. Remember: `firebase-config.js` is gitignored — never commit or print its credentials in docs.

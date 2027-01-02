# Project Memory & Decisions — Unspent

Snapshot of current state, architectural decisions, known caveats, and notable changes.

## Project Identity

- **App:** Unspent (rebranded from MH Wallet v2 in commit `a2d6267`).
- **Domain / Author:** `unspent.meghive.com` · `meghive.com`.
- **Scale:** ~16.5k LOC across HTML, CSS, vanilla ES modules, and Node unit tests. Zero build step, zero runtime npm dependencies.
- **Recent git history (oldest → newest):**
  - `f779665` Initial commit
  - `e37e6c3` Firebase update
  - `37de603` / `55eb34f` CNAME added/removed
  - `d4a47c6` feature update
  - `6b5ee03` UI update
  - `84b10bb` cache update
  - `a2d6267` project name update (rebrand to Unspent)

## Key Architectural Decisions

1. **Zero bundler / zero framework:** keeps deployment trivial on GitHub Pages / Firebase Hosting and startup instant offline. Trade-off: manual DOM via `el()` and explicit Chart.js lifecycle cleanup.
2. **Legacy identifiers retained on rename:** `DB_NAME = 'mh_wallet_v2'`, `BACKUP_FORMAT = 'mh-wallet-v2-backup'`, and PIN salt `'mh-wallet-pin:'` stay unchanged so existing user data, backups, and PIN hashes keep working seamlessly.
3. **Seeded defaults use `SEED_TIMESTAMP` (`1970-01-01T00:00:00.000Z`):** `seedIfEmpty()` writes defaults with `skipOutbox: true` and `SEED_TIMESTAMP` so opening the app on a brand-new device (or after local factory reset) never beats real cloud settings/defaults with newer wall-clock timestamps.
4. **Per-field LWW for `settings/main`:** `SYNCED_SETTINGS_FIELDS` carry per-field timestamps in `settings.fieldUpdatedAt`. This lets concurrent offline edits to **Cycle spending limit** (`monthlyCycleLimit` on Home) and **Cycle start day** (`cycleStartDay` on Settings) merge cleanly instead of clobbering each other.
5. **Monotonic `nextUpdatedAt()` in `repo.js`:** prevents same-millisecond `updatedAt` collisions when two mutations happen back-to-back (which previously broke tombstone propagation in `tests/sync.test.js`).
6. **Direct `settings/main` fetch during sync:** `syncWithRemoteAdapter()` checks `adapter.getEntity('settings', 'main')` directly if not already reconciled in the sync cycle, ensuring cycle settings sync even with client clock skew or legacy Firestore documents lacking `_serverUpdatedAt`.
7. **Boot auto-pull (when signed in & `autoSyncEnabled`):** after `restoreAuthSession()` resolves on boot, `app.js` runs `runCloudSyncWithState()` and rerenders read routes (`home`, `records`, `reports`, `more`, `budget`) if `pulledCount > 0`.
8. **Canonical AI context directory:** `.agents/` + root `AGENTS.md` (preferred over legacy `.agent/` for cross-agent and Antigravity discovery with progressive disclosure).

## Known Gotchas & Caveats

- **Pre-upgrade seeded devices:** a device seeded *before* `SEED_TIMESTAMP` was introduced may have `settings/main.updatedAt` set to its install time (non-epoch). Its first edit or manual **Force Pull** will realign it cleanly.
- **`forceDeleteCategory` / `forceDeleteAccount` timestamps:** still call `nowIso()` directly for the tombstone (lines in `js/data/repo.js`); consider switching to `nextUpdatedAt(existing.updatedAt)` if rapid edit+forceDelete is ever seen.
- **`repo.save` vs `settings` edits from UI:** `js/ui/settings.js` now patches only changed fields. If adding new synced settings fields later, add them to `SYNCED_SETTINGS_FIELDS` in `js/data/defaults.js` and normalize them in `normalizeSettings()` in `js/data/repo.js`.
- **Auto-sync rerender scope:** background debounced `scheduleAutoSync()` updates cloud state & status dots without force-rerendering form screens so typing is never clobbered. Returning-user boot pull rerenders only read routes.
- **No automated browser/E2E test suite:** unit tests run under Node with `createMemoryDatabase()` and mock cloud adapters; live Firebase Auth/Firestore and UI rendering in Chrome should be verified manually when touching UI or Firebase SDK calls.
- **`css/components.css` is large (~2,331 lines):** search targeted class selectors instead of reading the whole file.
- **Firestore rules deployment:** `permission-denied` sync errors usually mean `firestore.rules` was not published in Firebase Console. `formatSyncError()` surfaces exact instructions.
- **Local `firebase-config.js`:** gitignored; present locally for testing sync (never commit or copy values into docs).

## Notable Session Changes (2027-01-02)

- **Whole-project analysis:** mapped all HTML/CSS/JS/test modules and discovered 3 root causes affecting sync (1 pre-existing failing test in `tests/sync.test.js:112` from same-ms `updatedAt` collision; fresh-device `seedIfEmpty()` overwriting cloud `settings/main` with `nowIso()`; doc-level LWW on `settings/main` clobbering concurrent `monthlyCycleLimit` and `cycleStartDay` edits).
- **Sync updates:**
  - `js/data/defaults.js`: added `SEED_TIMESTAMP` and `SYNCED_SETTINGS_FIELDS`.
  - `js/data/repo.js`: added `nextUpdatedAt()`, `normalizeSettings()`, per-field `fieldUpdatedAt` tracking in `updateSettings()`, and `SEED_TIMESTAMP` in `seedIfEmpty()`.
  - `js/data/sync.js`: added `reconcileSettings()` with seed tie-breaking and legacy fallback, wired into outbox + pull + direct `settings/main` check in `syncWithRemoteAdapter()`.
  - `js/ui/settings.js`: sends only changed fields to `repo.updateSettings()`.
  - `js/app.js`: runs auto-pull after `restoreAuthSession()` when signed in & `autoSyncEnabled`, rerendering read routes when `pulledCount > 0`.
  - `sw.js`: bumped `CACHE_VERSION` from `unspent-shell-v1` to `unspent-shell-v2`.
  - `tests/sync.test.js`: added 4 tests covering new-device sync, concurrent offline merge + clearing to `0`, clock-skew direct fetch fallback, and legacy `settings` without `fieldUpdatedAt`.
- **AI context docs:** created `AGENTS.md` and `.agents/{README,architecture,data-model,flows,conventions,memory}.md`.
- **PWA install prompt & Account option:**
  - `js/ui/pwa-install.js`: added `createPwaInstallController` (early `beforeinstallprompt`/`appinstalled` capture, standalone/TWA detection, 7-day `meta.pwaInstallDismissedAt` cooldown, platform-specific install guide fallback, reactive upgrade when `beforeinstallprompt` fires) and `createPwaInstallRow`.
  - `js/app.js`: instantiates controller at top of `boot()`, passes `pwaInstall` in `ctx` and `cloud.openAuth()`, calls `pwaInstall.attachRepo(repo)`.
  - `js/ui/components/auth-sheet.js`: embeds live-updating Install Unspent / App installed row in both the Account modal sheet and Settings → User Account & Cloud Sync card.
  - `css/components.css`: added `.pwa-install-*` and `.pwa-account-*` styles using theme tokens.
  - `sw.js`: added `./js/ui/pwa-install.js` to `PRECACHE_ASSETS` and bumped `CACHE_VERSION` to `unspent-shell-v3`.
  - `tests/pwa-install.test.js`: added 3 tests covering standalone detection, platform guides, and 7-day cooldown logic.
- **Verification:** `node --check` passed on edited modules; `npm test` passed **66/66** (13 suites, 0 failures).

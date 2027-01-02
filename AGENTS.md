# AGENTS.md — Unspent

Offline-first, mobile-first daily & monthly budget and expense manager by **meghive.com** (`unspent.meghive.com`).
Built with **vanilla HTML, CSS, and JavaScript ES modules** — zero framework, zero bundler, zero build step.

## Quick Commands

- **Test:** `npm test` (runs `node --test tests/*.test.js`, Node 18+, zero external deps)
- **Syntax check:** `node --check <file.js>`
- **Local dev server:** `python3 -m http.server 8080` (required for ES modules & Service Worker)

## Non-Negotiable Invariants

1. **Integer paise everywhere:** store & calculate money as safe integers (`1 INR = 100 paise`). Never do arithmetic on floating-point rupees (`js/core/money.js`).
2. **Local `YYYY-MM-DD` date strings only:** never call `new Date('YYYY-MM-DD')` (`js/core/dates.js`).
3. **Pure core layer:** `js/core/*` has zero DOM and zero storage access (note: `js/core/reports.js` imports pure helper `computeAccountBalance` from `js/data/repo.js`).
4. **Safe DOM & dialogs:** never use `.innerHTML`, `alert()`, `confirm()`, or `prompt()`. Use `el()` / `clear()` (`js/ui/dom.js`) and `openConfirmDialog()` (`js/ui/components/dialog.js`). Enforced by `tests/shell.test.js`.
5. **Relative `./` paths & SW precache:** keep all asset/manifest/SW paths relative (`./`). Whenever adding, renaming, or removing a JS/CSS/font/icon asset, update `PRECACHE_ASSETS` (and bump `CACHE_VERSION` on releases) in `sw.js`.
6. **Offline-first & lazy Firebase:** the app must work with no network and no `firebase-config.js` (gitignored). Firebase SDK (`10.14.1`) loads only via dynamic `import()` inside `js/data/sync.js`.
7. **Preserve legacy identifiers:** do not rename `DB_NAME` (`mh_wallet_v2`), `BACKUP_FORMAT` (`mh-wallet-v2-backup`), PIN hash salt (`mh-wallet-pin:`), or v1 `localStorage` keys (`mh_wallet_m3_v2`, `walletpro_m3_blank_v2`).
8. **Sync safety:** mutations go through `repo.*` so `outbox` and monotonic `updatedAt` stay accurate. Fresh installs seed defaults with `SEED_TIMESTAMP` (`1970-01-01T00:00:00.000Z`) and `skipOutbox: true` so new devices never overwrite cloud data. Device-only preferences live in `meta`, never `settings`.
9. **UI boundaries:** **Cycle spending limit** (`settings.monthlyCycleLimit`) and the **Spending by category** doughnut chart are intentionally **homepage-only** (`js/ui/home.js`).

## Progressive Context Map (`.agents/`)

Read only the file(s) needed for your task:

- [`.agents/README.md`](.agents/README.md) — index and task-to-doc lookup table
- [`.agents/architecture.md`](.agents/architecture.md) — file map, module responsibilities, PWA/SW, CSP, hosting
- [`.agents/data-model.md`](.agents/data-model.md) — IndexedDB schema, entity shapes, `settings/main` & `fieldUpdatedAt`, backup/migration formats
- [`.agents/flows.md`](.agents/flows.md) — boot, routing, Add Record, budget engine, cloud sync, backup/reset, bills & rent flows (with Mermaid diagrams)
- [`.agents/conventions.md`](.agents/conventions.md) — coding rules, UI/a11y/CSS tokens, test expectations, checklist
- [`.agents/memory.md`](.agents/memory.md) — design decisions, known gotchas, recent changes, current state

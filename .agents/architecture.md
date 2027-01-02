# Architecture — Unspent

- **Runtime:** Pure browser ES modules (`"type": "module"` in `package.json`), HTML5, CSS custom properties. Zero build step, zero bundler, zero framework.
- **Tests:** Node 18+ built-in runner (`node --test tests/*.test.js`), zero npm dependencies.
- **Hosting:** Static relative paths (`./`) compatible with GitHub Pages custom domain (`unspent.meghive.com`), subfolders, Firebase Hosting (`#hash` routing — no SPA rewrite needed), or Lando LAMP (`.lando.yml`, `webroot: .`).

## Directory & Module Map

```text
.
├── index.html                   # App shell, CSP header, mobile topbar, desktop sidebar, bottom nav, portal roots
├── manifest.webmanifest         # PWA manifest (relative ./ icons, Add expense shortcut #add?type=expense)
├── sw.js                        # Service Worker (CACHE_VERSION = 'unspent-shell-v3', precache + runtime strategies)
├── firestore.rules              # Auth-scoped Firestore rules: users/{uid} and users/{uid}/{document=**}
├── firebase-config.example.js   # Template; copy to gitignored firebase-config.js to enable Cloud Sync
├── app-icons/                   # icon-192.png, icon-512.png, icon-maskable-512.png
├── vendor/                      # Vendored offline assets (Chart.js 4.4.7, Inter 5.1.1 woff2, Material Symbols Rounded 0.24.0)
├── css/
│   ├── tokens.css               # @font-face declarations, light & [data-theme='dark'] palettes, radii, shadows, spacing
│   ├── base.css                 # Reset, typography, .num, .ms-icon, app shell, bottom nav, sidebar, reduced-motion, print
│   └── components.css           # Cards, forms, chips, sheets, dialogs, keypad, home layout, heatmap, auth UI (~2.3k lines)
├── js/
│   ├── app.js                   # Bootstrap: openDB, seedIfEmpty, theme, App Lock, cloud controller, auto-sync, routes, SW
│   ├── router.js                # Hash router: parseHash, navigate, createRouter
│   ├── core/                    # Pure domain logic (no DOM, no IndexedDB)
│   │   ├── money.js             # Integer paise conversions, parseMoneyInput, floorDivToWholeRupee, formatMoney/Compact, ISO normalize
│   │   ├── dates.js             # Pure YYYY-MM-DD local calendar math (no new Date('YYYY-MM-DD')), addMonthsClamped, Indian FY
│   │   ├── cycle.js             # Billing cycles (cycleStartDay 1..28), real 28–31 day counts, navigation, temporal state
│   │   ├── budget.js            # Versioned budget engine, spread/none rollover, pacing, carry-over, previewRecordImpact, median suggest
│   │   ├── recurrence.js        # Anchor-day recurrence, CC statement/due dates, duplicate bill/rent checks
│   │   └── reports.js           # Filter engine, cash flow, 50/30/20, heatmap, net worth, HRA, formula-safe CSV export
│   ├── data/                    # Persistence, schema, migration, backup, cloud sync
│   │   ├── db.js                # IndexedDB wrapper (mh_wallet_v2, v1) + identical createMemoryDatabase() for Node tests
│   │   ├── defaults.js          # DEFAULT_ACCOUNT_ID, SEED_TIMESTAMP, SYNCED_SETTINGS_FIELDS, DEFAULT_SETTINGS/ACCOUNTS/CATEGORIES
│   │   ├── repo.js              # Repository: UUIDs, monotonic nextUpdatedAt, softDelete/restore, outbox, forceDelete*, factoryResetLocal, normalizeSettings
│   │   ├── migrate.js           # Non-destructive, idempotent v1 -> v2 migration with orphan reassignment & total verification
│   │   ├── backup.js            # v2 export, schema validation, import preview, safety-backup-first merge/replace restore
│   │   └── sync.js              # Lazy Firebase 10.14.1 loader, reconcileEntity, reconcileSettings, syncWithRemoteAdapter, forcePush/Pull, runCloudWipe
│   └── ui/
│       ├── dom.js               # Safe DOM builder el(), icon(), clear(), statusMeta(), renderStatusChip()
│       ├── notifications.js     # Opt-in browser Notification helper + app badge updates on limit crossing
│       ├── pwa-install.js       # Early beforeinstallprompt capture, standalone detection, web install popup (7d cooldown), Account install row
│       ├── home.js              # #home: cycle bar, Today+budgets combined card, Cycle spending limit (home-only), unbudgeted, accounts, bills, recent, pie chart (home-only)
│       ├── records.js           # #records: search, multi-filter, day groups, pagination (40/page), bulk select & delete w/ Undo
│       ├── reports.js           # #reports: shared filter bar, cash flow, 50/30/20, heatmap, charts w/ table alternatives, CSV/JSON/Print
│       ├── more.js              # #more: account summary card + navigation hub + footer credit
│       ├── budget-detail.js     # #budget/:id: daily spend vs allowance chart, cumulative line, 6-cycle history, records list
│       ├── budget-editor.js     # #budget-edit(/:id): create/edit versioned budgets, live daily/monthly conversion, 3-cycle median suggest, reorder/archive
│       ├── accounts.js          # #accounts: CRUD, archive, forceDelete w/ reassignment, CC utilisation & billing dates
│       ├── plan.js              # #plan: tabbed Bills (anchorDay + double-log guard), Goals (contributions), Debts (lent/borrowed/payments)
│       ├── rent.js              # #rent: lease terms, landlord PAN (HRA), checklist, quick-log rent once per cycle
│       ├── categories.js        # #categories: CRUD, sort presets, drag-and-drop & up/down reorder, archive, forceDelete w/ reassignment
│       ├── settings.js          # #settings: cycle/warning/pace/defaultAccount (changed-fields patch), device theme/alerts/PIN, backup/restore, auth panel, Danger Zone reset
│       └── components/
│           ├── add-sheet.js     # Full-screen fixed on mobile (<720px) / modal on desktop; keypad, payee autocomplete, live budget preview, dup warn
│           ├── auth-sheet.js    # Shared Account & Cloud Sync panel (inline in Settings + modal sheet from sidebar/mobile topbar/More)
│           ├── dialog.js        # Accessible alertdialog confirmation (supports requireTypedText)
│           └── toast.js         # Status toast with optional Undo action
└── tests/                       # 13 suites, 66 tests (budget, cycle, data, dates, money, pwa-install, recurrence, reports, shell, sync)
```

## Layer Dependency Rules

- `js/core/*` → pure functions. Only cross-layer import currently present: `js/core/reports.js` imports pure `computeAccountBalance` from `js/data/repo.js`.
- `js/data/*` → imports from `js/core/*` and sibling `js/data/*`. Never imports DOM or `js/ui/*`.
- `js/ui/*` → receives `{ repo, rerender, openAdd, parsed, applyTheme, cloud, pwaInstall }` context from `js/app.js`.
- `js/data/sync.js` → imports `../../firebase-config.js` lazily inside `loadFirebaseConfig()`; imports Firebase CDN modules (`https://www.gstatic.com/firebasejs/10.14.1/...`) lazily inside `loadFirebaseRuntime()` only when auth/sync runs.

## Routes (`#hash`)

| Hash | Screen | Active Nav Highlight |
|---|---|---|
| `#home` | `renderHomeScreen` | `home` |
| `#records` | `renderRecordsScreen` | `records` |
| `#reports` | `renderReportsScreen` | `reports` |
| `#more` | `renderMoreScreen` | `more` |
| `#add?type=expense` | Redirects to `#home` and opens `openAddRecordSheet` | `home` |
| `#budget/:id` | `renderBudgetDetailScreen` | `home` |
| `#budget-edit(/:id)?categoryId=...` | `renderBudgetEditorScreen` | `more` |
| `#accounts` | `renderAccountsScreen` | `more` |
| `#plan` | `renderPlanScreen` | `more` |
| `#rent` | `renderRentScreen` | `more` |
| `#categories` | `renderCategoriesScreen` | `more` |
| `#settings` | `renderSettingsScreen` | `more` |

## DOM Mount Roots (`index.html`)

- `#banner-region` — SW update banner & 30-day backup reminder banner (`aria-live="polite"`).
- `#app-main` — active screen container.
- `#sheet-root` — Add Record sheet & Auth sheet.
- `#dialog-root` — `openConfirmDialog` and reassignment delete dialogs.
- `#lock-root` — App Lock PIN overlay on boot.
- `#toast-region` — Toast notifications (`role="region"`).

## Service Worker Strategy (`sw.js`)

- **Cache name:** `unspent-shell-v3` (old caches purged on `activate`; `SKIP_WAITING` message triggers immediate activation + reload).
- **Navigations:** network-first (`cache: 'no-cache'`), caches `./index.html`, falls back to cached `./index.html` offline.
- **`/vendor/` & `/app-icons/`:** cache-first for fast offline startup.
- **App code (`.js`, `.css`, `.html`, `.webmanifest`, `firebase-config.js`):** network-first (`cache: 'no-cache'`) so deploys never mix fresh HTML with stale JS/CSS; falls back to cache offline.
- **Registration:** `./sw.js` with `updateViaCache: 'none'`; checks `reg.update()` on load and on `visibilitychange` when visible & online.

## Content Security Policy (`index.html`)

- `default-src 'self'`
- `script-src 'self' https://www.gstatic.com https://apis.google.com`
- `style-src 'self'`, `font-src 'self'`, `img-src 'self' data: blob:`
- `connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.gstatic.com`
- `frame-src 'self' https://*.firebaseapp.com https://accounts.google.com`
- `object-src 'none'`, `base-uri 'self'`

# Unspent

A mobile-first, offline-first daily and monthly budget & expense manager built with vanilla HTML, CSS, and JavaScript ES modules — zero framework, zero bundler, zero build step.

Hosted at [unspent.meghive.com](https://unspent.meghive.com) · Made by [meghive.com](https://meghive.com).

## Key Capabilities
- **Daily & Monthly Budget Engine** (`js/core/budget.js`): integer-paise math, real cycle lengths (28–31 days, configurable `cycleStartDay` 1–28), daily `spread` and `none` rollover, `daily` and `cycle` pacing, mid-cycle start dates, optional positive carry-over, versioned history (past cycles stay intact), pace/forecast warnings, and live save-time previews.
- **Offline-First PWA**: IndexedDB source of truth, vendored Chart.js (`4.4.7`), Inter (`5.1.1`), and Material Symbols Rounded (`0.24.0`), versioned Service Worker cache, non-disruptive `Update now` banner, persistent storage request, and 30-day backup reminders.
- **Full Ledger & Planning**: 3-tap Add Record sheet with keypad, payee-to-category autocomplete, duplicate warnings, Undo toasts, Accounts with credit card utilisation & billing dates, Recurring Bills (`anchorDay` clamped to month end), Goals, Debts, Rent & Lease with Indian FY HRA summary, and formula-safe CSV / JSON / Print PDF exports.
- **Safe v1 Migration**: Non-destructive, idempotent migration from `localStorage` (`mh_wallet_m3_v2`, `walletpro_m3_blank_v2`) or v1 JSON backups with orphan reassignment reporting and verified totals by type.
- **Optional Cloud Sync**: Lazy-loaded Firebase Auth (Google + Email/Password) and Firestore (`users/{uid}/{collection}/{id}`) with per-entity `updatedAt` conflict resolution and soft-delete tombstones.

## Run Locally
Serve the repository over HTTP (required for ES modules and Service Worker registration):

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080/` in your browser.

### Run Unit Tests
Requires Node 18+ with zero external dependencies:

```bash
npm test
# or directly:
node --test tests/*.test.js
```

## Deploy

### GitHub Pages
1. Push the repository to GitHub (keep `firebase-config.js` excluded via `.gitignore` unless you intend to publish your public Firebase web config for a hosted personal instance).
2. In **Settings → Pages**, set the source to your branch root (`/`).
3. All asset, manifest, and Service Worker paths are relative (`./`), so custom domains like `https://unspent.meghive.com/` and subfolder URLs work out of the box.

### Firebase Hosting
1. Install the Firebase CLI (`npm i -g firebase-tools`) and run `firebase login`.
2. Run `firebase init hosting` (set public directory to `.`, single-page app rewrite = `No` since routing uses `#hash`).
3. Deploy with `firebase deploy --only hosting,firestore:rules`.

## Optional Firebase Cloud Sync Setup
The app starts and works completely offline without Firebase. To enable cross-device sync:
1. Create a Firebase project and enable **Authentication** (Google and/or Email/Password) and **Cloud Firestore**.
2. Copy `firebase-config.example.js` to `firebase-config.js` and fill in your Firebase web app config keys (`firebase-config.js` is gitignored).
3. Deploy the included `firestore.rules` so every user can read and write only under `users/{their uid}`:
   ```bash
   firebase deploy --only firestore:rules
   ```
4. Open **More → Settings → Cloud sync**, sign in, and tap **Sync now**. Once signed in, changes sync automatically whenever the device is online.

## Backup & Restore
- **Export JSON**: Go to **More → Settings → Backup & restore → Export JSON backup** (or **Reports → JSON**) to download a schema-versioned `.backup.json` file.
- **Export CSV**: Go to **Reports → CSV** to export the currently filtered ledger with every field quoted and formula prefixes (`= + - @`) escaped.
- **Restore / Import v1 or v2 JSON**: Go to **More → Settings → Import v1/v2 JSON**. The app validates the schema, previews entity counts and date range, automatically downloads a safety backup of your current data, and lets you choose **Merge** (newer `updatedAt` wins) or **Replace all**.
- **Legacy v1 `localStorage`**: On the same origin as v1, Unspent detects `mh_wallet_m3_v2` / `walletpro_m3_blank_v2` automatically and offers a one-click import that leaves v1 data untouched.

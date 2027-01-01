/**
 * MH Wallet v2 — Application bootstrap, full route wiring, App Lock,
 * limit-crossing notifications, auto-sync, and PWA lifecycle.
 */

import { openDatabase } from './data/db.js';
import { createRepository } from './data/repo.js';
import { detectV1LocalStorage, migrateV1Data } from './data/migrate.js';
import { getCurrentCloudUser, runCloudSync } from './data/sync.js';
import { createRouter, navigate } from './router.js';
import { clear, el, icon } from './ui/dom.js';
import { openAddRecordSheet } from './ui/components/add-sheet.js';
import { showToast } from './ui/components/toast.js';
import { notifyIfLimitCrossed } from './ui/notifications.js';
import { renderHomeScreen } from './ui/home.js';
import { renderRecordsScreen } from './ui/records.js';
import { renderReportsScreen } from './ui/reports.js';
import { renderMoreScreen } from './ui/more.js';
import { renderBudgetDetailScreen } from './ui/budget-detail.js';
import { renderBudgetEditorScreen } from './ui/budget-editor.js';
import { renderAccountsScreen } from './ui/accounts.js';
import { renderPlanScreen } from './ui/plan.js';
import { renderRentScreen } from './ui/rent.js';
import { renderCategoriesScreen } from './ui/categories.js';
import { hashPin, renderSettingsScreen } from './ui/settings.js';

const NAV_ITEMS = [
  { route: 'home', label: 'Home', iconName: 'home' },
  { route: 'records', label: 'Records', iconName: 'receipt_long' },
  { route: 'reports', label: 'Reports', iconName: 'bar_chart' },
  { route: 'more', label: 'More', iconName: 'grid_view' },
];

function applyTheme(theme) {
  if (theme === 'dark') {
    document.documentElement.dataset.theme = 'dark';
  } else if (theme === 'light') {
    document.documentElement.dataset.theme = 'light';
  } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.dataset.theme = 'dark';
  } else {
    delete document.documentElement.dataset.theme;
  }
}

function addBanner(id, message, { tone = 'info', actionLabel = null, onAction = null, dismissible = true } = {}) {
  const region = document.getElementById('banner-region');
  if (!region) return;
  document.getElementById(id)?.remove();

  const actions = el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } });
  if (actionLabel && onAction) {
    actions.appendChild(
      el('button', { type: 'button', className: 'btn btn-primary btn-sm', onClick: onAction }, actionLabel)
    );
  }
  if (dismissible) {
    actions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn-icon',
        'aria-label': 'Dismiss notice',
        onClick: () => banner.remove(),
      }, icon('close'))
    );
  }

  const banner = el(
    'div',
    { id, className: `banner ${tone === 'warn' ? 'is-warn' : ''}`, role: 'status' },
    el('span', null, message),
    actions
  );
  region.appendChild(banner);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker
    .register('./sw.js', { scope: './' })
    .then((reg) => {
      const promptUpdate = (worker) => {
        if (!worker) return;
        addBanner('sw-update-banner', 'Update available for MH Wallet.', {
          actionLabel: 'Update now',
          onAction: () => worker.postMessage({ type: 'SKIP_WAITING' }),
        });
      };

      if (reg.waiting) promptUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            promptUpdate(installing);
          }
        });
      });

      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      });
    })
    .catch(() => {
      // Service worker unavailable in restricted contexts
    });
}

async function checkStorageAndBackupReminder(repo) {
  if (navigator.storage?.persist) {
    try { await navigator.storage.persist(); } catch { /* ignore */ }
  }

  const [lastSyncAt, lastBackupAt, records] = await Promise.all([
    repo.getMeta('lastSyncAt'),
    repo.getMeta('lastBackupAt'),
    repo.list('records'),
  ]);
  if (records.length === 0) return;

  const latest = [lastSyncAt, lastBackupAt].filter(Boolean).sort().pop();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  if (!latest || Date.now() - Date.parse(latest) > thirtyDaysMs) {
    addBanner(
      'backup-reminder-banner',
      'Back up your ledger: no sync or JSON backup in the last 30 days.',
      {
        tone: 'warn',
        actionLabel: 'Backup now',
        onAction: () => navigate('#settings'),
      }
    );
  }
}

async function checkLegacyV1Data(repo, rerender) {
  const alreadyMigrated = await repo.getMeta('v1MigratedAt');
  if (alreadyMigrated) return;
  const found = detectV1LocalStorage();
  if (!found) return;

  addBanner(
    'v1-migrate-banner',
    `Found MH Wallet v1 data (${found.data.records?.length || 0} records). Import without changing v1 data?`,
    {
      actionLabel: 'Import v1',
      onAction: async () => {
        try {
          const res = await migrateV1Data(repo, found.data, { mode: 'merge' });
          document.getElementById('v1-migrate-banner')?.remove();
          showToast(`Imported ${res.report.migratedRecordCount} v1 records.`);
          await rerender();
        } catch (err) {
          showToast(`Migration failed: ${err.message}`);
        }
      },
    }
  );
}

async function enforceAppLock(repo) {
  const storedHash = await repo.getMeta('appLockPinHash', null);
  if (!storedHash) return;

  const root = document.getElementById('lock-root');
  if (!root) return;

  return new Promise((resolve) => {
    let pinVal = '';
    const errEl = el('div', { style: { color: 'var(--danger)', fontSize: '0.84rem', minHeight: '20px', marginTop: '6px' } });
    const pinInput = el('input', {
      type: 'password',
      inputmode: 'numeric',
      className: 'input num',
      placeholder: 'Enter PIN',
      'aria-label': 'Enter App Lock PIN',
      onInput: (e) => { pinVal = e.target.value.trim(); errEl.textContent = ''; },
    });

    const screen = el(
      'div',
      { className: 'lock-screen', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Unlock MH Wallet' },
      el(
        'form',
        {
          className: 'card',
          style: { width: 'min(340px, 100%)', textAlign: 'center' },
          onSubmit: async (e) => {
            e.preventDefault();
            const candidate = await hashPin(pinVal);
            if (candidate === storedHash) {
              clear(root);
              resolve();
            } else {
              errEl.textContent = 'Incorrect PIN. Try again.';
              pinInput.select();
            }
          },
        },
        icon('lock'),
        el('h1', { className: 'page-title', style: { margin: '8px 0 12px' } }, 'MH Wallet Locked'),
        pinInput,
        errEl,
        el('button', { type: 'submit', className: 'btn btn-primary', style: { width: '100%', marginTop: '10px' } }, 'Unlock')
      )
    );
    clear(root);
    root.appendChild(screen);
    pinInput.focus();
  });
}

async function boot() {
  const db = await openDatabase();
  const repo = createRepository(db);
  await repo.seedIfEmpty();

  const savedTheme = await repo.getMeta('theme', 'system');
  applyTheme(savedTheme);

  await enforceAppLock(repo);

  const mainEl = document.getElementById('app-main');
  const bottomNav = document.getElementById('bottom-nav');
  const sidebarNav = document.getElementById('sidebar-nav');
  const sidebarAddBtn = document.getElementById('sidebar-add-btn');

  let currentParsed = { route: 'home', param: null, query: new URLSearchParams() };
  let syncTimer = null;

  function scheduleAutoSync() {
    if (!navigator.onLine) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      try {
        const user = await getCurrentCloudUser();
        if (user) await runCloudSync(repo);
      } catch {
        // Silent auto-sync failure; user can retry manually in Settings
      }
    }, 1500);
  }

  repo.subscribe(({ collection }) => {
    if (collection !== 'meta') scheduleAutoSync();
  });

  window.addEventListener('online', () => scheduleAutoSync());

  const rerender = async () => {
    await renderRoute(currentParsed);
  };

  const openAdd = (opts = {}) => {
    openAddRecordSheet(
      {
        repo,
        onSaved: async (savedRec) => {
          if (savedRec) await notifyIfLimitCrossed(repo, savedRec);
          await rerender();
        },
      },
      opts
    );
  };

  if (sidebarAddBtn) {
    sidebarAddBtn.addEventListener('click', () => openAdd());
  }

  function renderNav(activeRoute) {
    clear(bottomNav);
    clear(sidebarNav);

    const mobileOrder = [NAV_ITEMS[0], NAV_ITEMS[1], null, NAV_ITEMS[2], NAV_ITEMS[3]];
    for (const item of mobileOrder) {
      if (!item) {
        bottomNav.appendChild(
          el(
            'button',
            { type: 'button', className: 'nav-add-btn', 'aria-label': 'Add record', onClick: () => openAdd() },
            icon('add')
          )
        );
      } else {
        bottomNav.appendChild(
          el(
            'a',
            {
              href: `#${item.route}`,
              className: `nav-item ${activeRoute === item.route ? 'is-active' : ''}`,
              'aria-current': activeRoute === item.route ? 'page' : null,
            },
            icon(item.iconName),
            el('span', null, item.label)
          )
        );
      }
    }

    for (const item of NAV_ITEMS) {
      sidebarNav.appendChild(
        el(
          'a',
          {
            href: `#${item.route}`,
            className: `sidebar-link ${activeRoute === item.route ? 'is-active' : ''}`,
            'aria-current': activeRoute === item.route ? 'page' : null,
          },
          icon(item.iconName),
          el('span', null, item.label)
        )
      );
    }
  }

  async function renderRoute(parsed) {
    currentParsed = parsed;

    if (parsed.route === 'add') {
      const initialType = parsed.query.get('type') || 'expense';
      navigate('#home');
      openAdd({ initialType });
      return;
    }

    const activeNav = ['home', 'records', 'reports', 'more'].includes(parsed.route)
      ? parsed.route
      : parsed.route === 'budget'
        ? 'home'
        : 'more';
    renderNav(activeNav);

    const ctx = { repo, rerender, openAdd, parsed, applyTheme };

    switch (parsed.route) {
      case 'home':
        await renderHomeScreen(mainEl, ctx);
        break;
      case 'records':
        await renderRecordsScreen(mainEl, ctx);
        break;
      case 'reports':
        await renderReportsScreen(mainEl, ctx);
        break;
      case 'more':
        await renderMoreScreen(mainEl, ctx);
        break;
      case 'budget':
        await renderBudgetDetailScreen(mainEl, ctx, parsed.param);
        break;
      case 'budget-edit':
        await renderBudgetEditorScreen(mainEl, ctx, parsed.param);
        break;
      case 'accounts':
        await renderAccountsScreen(mainEl, ctx);
        break;
      case 'plan':
        await renderPlanScreen(mainEl, ctx);
        break;
      case 'rent':
        await renderRentScreen(mainEl, ctx);
        break;
      case 'categories':
        await renderCategoriesScreen(mainEl, ctx);
        break;
      case 'settings':
        await renderSettingsScreen(mainEl, ctx);
        break;
      default:
        await renderHomeScreen(mainEl, ctx);
        break;
    }
  }

  const router = createRouter((parsed) => {
    renderRoute(parsed);
  });
  router.start();

  registerServiceWorker();
  checkStorageAndBackupReminder(repo);
  checkLegacyV1Data(repo, rerender);
}

boot().catch((err) => {
  const mainEl = document.getElementById('app-main');
  if (mainEl) {
    clear(mainEl);
    mainEl.appendChild(
      el('div', { className: 'card' }, el('h1', { className: 'page-title' }, 'Startup error'), el('p', null, err.message))
    );
  }
});

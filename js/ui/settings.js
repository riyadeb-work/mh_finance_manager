/**
 * Settings screen (Sections 2, 4.6, 6, 8, 9).
 * - Cycle start day, warning threshold, pace tolerance, default account
 * - Device-only Theme and App Lock PIN (never synced)
 * - Opt-in limit-crossing notifications
 * - Backup & Restore (schema validation, preview, automatic safety backup, Merge / Replace)
 * - Optional Cloud Sync (Google / Email sign-in, Sync now, last sync time, Advanced Force Push/Pull)
 */

import { exportBackup, previewImport, restoreBackup } from '../data/backup.js';
import { factoryResetLocal } from '../data/repo.js';
import { todayStr } from '../core/dates.js';
import { clear, el, icon } from './dom.js';
import { createAuthPanel } from './components/auth-sheet.js';
import { openConfirmDialog } from './components/dialog.js';
import { showToast } from './components/toast.js';
import { isNotificationSupported, requestNotificationsOnToggle } from './notifications.js';

function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function hashPin(pin) {
  // Keep legacy salt prefix so existing App Lock PIN hashes remain valid.
  const enc = new TextEncoder().encode(`mh-wallet-pin:${pin}`);
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function renderSettingsScreen(container, ctx) {
  const { repo } = ctx;
  const [settings, accounts, theme, pinHash, notifEnabled, lastBackupAt] = await Promise.all([
    repo.getSettings(),
    repo.list('accounts', { includeArchived: false }),
    repo.getMeta('theme', 'system'),
    repo.getMeta('appLockPinHash', null),
    repo.getMeta('notificationsEnabled', false),
    repo.getMeta('lastBackupAt', null),
  ]);

  const today = todayStr();
  const isSignedIn = Boolean(ctx.cloud?.getState?.().user);

  const sForm = {
    cycleStartDay: String(settings.cycleStartDay || 1),
    warnPct: String(settings.warnPct ?? 80),
    paceTolerancePct: String(settings.paceTolerancePct ?? 10),
    defaultAccountId: settings.defaultAccountId || accounts[0]?.id || '',
    currency: settings.currency || 'INR',
  };

  let newPin = '';
  let pendingImportJson = null;
  let pendingPreview = null;

  const authPanel = ctx.cloud ? createAuthPanel(ctx, { showProjectLine: true }) : null;

  const importPreviewBox = el('div');

  function renderImportPreview() {
    clear(importPreviewBox);
    if (!pendingPreview) return;

    if (!pendingPreview.valid) {
      importPreviewBox.appendChild(
        el(
          'div',
          { className: 'preview-bar is-danger', style: { marginTop: '10px' } },
          icon('error'),
          el('span', null, pendingPreview.errors.join(' '))
        )
      );
      return;
    }

    const c = pendingPreview.counts;
    const range = pendingPreview.dateRange.earliest
      ? `${pendingPreview.dateRange.earliest} to ${pendingPreview.dateRange.latest}`
      : 'No dated records';

    const executeRestore = async (mode) => {
      try {
        const doRestore = () => restoreBackup(repo, pendingImportJson, {
          mode,
          onSafetyBackup: (safety) => {
            downloadJson(`unspent-pre-restore-${today}.backup.json`, safety);
          },
        });
        const res = ctx.cloud?.runWithoutAutoSync
          ? await ctx.cloud.runWithoutAutoSync(doRestore)
          : await doRestore();
        pendingImportJson = null;
        pendingPreview = null;
        renderImportPreview();
        showToast(`Restored ${res.format.toUpperCase()} backup locally (${mode}). Auto-sync skipped — tap Sync All Now when ready.`);
        await ctx.rerender();
      } catch (err) {
        showToast(`Restore failed: ${err.message}`);
      }
    };

    importPreviewBox.appendChild(
      el(
        'div',
        { className: 'card', style: { marginTop: '10px', background: 'var(--surface-2)' } },
        el('strong', null, `Valid ${pendingPreview.format.toUpperCase()} backup`),
        el(
          'div',
          { className: 'cycle-sub num', style: { margin: '6px 0' } },
          `Records: ${c.records} · Accounts: ${c.accounts} · Categories: ${c.categories} · Budgets: ${c.budgets} · Dates: ${range}`
        ),
        pendingPreview.warnings?.length
          ? el('div', { className: 'cycle-sub', style: { color: 'var(--warn)', marginBottom: '8px' } }, pendingPreview.warnings.join(' '))
          : null,
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el('button', { type: 'button', className: 'btn btn-primary btn-sm', onClick: () => executeRestore('merge') }, 'Merge (backup first)'),
          el('button', { type: 'button', className: 'btn btn-danger btn-sm', onClick: () => executeRestore('replace') }, 'Replace all (backup first)')
        )
      )
    );
  }

  clear(container);
  container.appendChild(
    el(
      'div',
      null,
      el(
        'div',
        { className: 'page-header' },
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          el('a', { href: '#more', className: 'btn-icon', 'aria-label': 'Back to More' }, icon('arrow_back')),
          el('h1', { className: 'page-title' }, 'Settings')
        )
      ),
      // 1. Ledger & Cycle Settings (synced)
      el(
        'form',
        {
          className: 'card',
          style: { marginBottom: '12px' },
          onSubmit: async (e) => {
            e.preventDefault();
            const cycleStartDay = Math.min(28, Math.max(1, Number(sForm.cycleStartDay) || 1));
            const warnPct = Math.min(100, Math.max(10, Number(sForm.warnPct) || 80));
            const paceTolerancePct = Math.min(100, Math.max(0, Number(sForm.paceTolerancePct) || 10));
            const currency = sForm.currency.trim() || 'INR';
            const patch = {};
            if (cycleStartDay !== (settings.cycleStartDay || 1)) patch.cycleStartDay = cycleStartDay;
            if (warnPct !== (settings.warnPct ?? 80)) patch.warnPct = warnPct;
            if (paceTolerancePct !== (settings.paceTolerancePct ?? 10)) patch.paceTolerancePct = paceTolerancePct;
            if (sForm.defaultAccountId !== (settings.defaultAccountId || '')) patch.defaultAccountId = sForm.defaultAccountId;
            if (currency !== (settings.currency || 'INR')) patch.currency = currency;
            if (Object.keys(patch).length > 0) {
              await repo.updateSettings(patch);
            }
            showToast('Settings saved.');
            await ctx.rerender();
          },
        },
        el('h2', { style: { margin: '0 0 10px', fontSize: '0.96rem' } }, 'Budget & cycle'),
        el(
          'div',
          { className: 'filter-grid' },
          el('div', { className: 'field' }, el('label', null, 'Cycle start day (1–28)'), el('input', { type: 'number', min: '1', max: '28', className: 'input num', value: sForm.cycleStartDay, onInput: (e) => { sForm.cycleStartDay = e.target.value; } })),
          el('div', { className: 'field' }, el('label', null, 'Near-limit warning (%)'), el('input', { type: 'number', min: '10', max: '100', className: 'input num', value: sForm.warnPct, onInput: (e) => { sForm.warnPct = e.target.value; } })),
          el('div', { className: 'field' }, el('label', null, 'Pace tolerance (%)'), el('input', { type: 'number', min: '0', max: '100', className: 'input num', value: sForm.paceTolerancePct, onInput: (e) => { sForm.paceTolerancePct = e.target.value; } })),
          el(
            'div',
            { className: 'field' },
            el('label', null, 'Default account'),
            el('select', { className: 'select', onChange: (e) => { sForm.defaultAccountId = e.target.value; } }, accounts.map((a) => el('option', { value: a.id, selected: sForm.defaultAccountId === a.id }, a.name)))
          )
        ),
        el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '10px' } }, el('button', { type: 'submit', className: 'btn btn-primary' }, 'Save settings'))
      ),
      // 2. Device-only Preferences (Theme, App Lock, Notifications)
      el(
        'div',
        { className: 'card', style: { marginBottom: '12px' } },
        el('h2', { style: { margin: '0 0 10px', fontSize: '0.96rem' } }, 'This device (never synced)'),
        el(
          'div',
          { className: 'kv-row' },
          el('span', null, 'Theme'),
          el(
            'select',
            {
              className: 'select',
              style: { width: 'auto' },
              'aria-label': 'Theme',
              onChange: async (e) => {
                const next = e.target.value;
                await repo.setMeta('theme', next);
                ctx.applyTheme(next);
                showToast(`Theme set to ${next}.`);
              },
            },
            ['system', 'light', 'dark'].map((t) => el('option', { value: t, selected: theme === t }, t[0].toUpperCase() + t.slice(1)))
          )
        ),
        el(
          'div',
          { className: 'kv-row' },
          el(
            'div',
            null,
            el('div', { style: { fontWeight: '600' } }, 'Budget breach alerts'),
            el('div', { className: 'cycle-sub' }, 'Shows a browser notification when a saved expense crosses a limit. No background push.')
          ),
          el('input', {
            type: 'checkbox',
            checked: Boolean(notifEnabled),
            disabled: !isNotificationSupported(),
            'aria-label': 'Enable budget breach notifications',
            onChange: async (e) => {
              const res = await requestNotificationsOnToggle(repo, e.target.checked);
              if (e.target.checked && !res.enabled) {
                e.target.checked = false;
                showToast('Notification permission was not granted.');
              } else {
                showToast(res.enabled ? 'Limit-crossing alerts enabled.' : 'Limit-crossing alerts disabled.');
              }
            },
          })
        ),
        el(
          'div',
          { className: 'kv-row', style: { flexWrap: 'wrap' } },
          el(
            'div',
            null,
            el('div', { style: { fontWeight: '600' } }, 'App Lock PIN'),
            el('div', { className: 'cycle-sub' }, pinHash ? 'PIN lock is active on this device.' : 'Optional 4–8 digit PIN stored locally.')
          ),
          el(
            'form',
            {
              style: { display: 'flex', gap: '6px', alignItems: 'center' },
              onSubmit: async (e) => {
                e.preventDefault();
                if (newPin.length < 4) {
                  showToast('PIN must be at least 4 digits.');
                  return;
                }
                await repo.setMeta('appLockPinHash', await hashPin(newPin));
                showToast('App Lock PIN saved.');
                await ctx.rerender();
              },
            },
            el('input', { type: 'password', inputmode: 'numeric', className: 'input num', style: { width: '120px' }, placeholder: 'New PIN', onInput: (e) => { newPin = e.target.value.trim(); } }),
            el('button', { type: 'submit', className: 'btn btn-secondary btn-sm' }, pinHash ? 'Change' : 'Set PIN'),
            pinHash
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-ghost btn-sm',
                  onClick: async () => {
                    await repo.setMeta('appLockPinHash', null);
                    showToast('App Lock removed.');
                    await ctx.rerender();
                  },
                }, 'Remove')
              : null
          )
        )
      ),
      // 3. Backup, Restore & v1 Migration
      el(
        'div',
        { className: 'card', style: { marginBottom: '12px' } },
        el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Backup & restore'),
        el('div', { className: 'cycle-sub', style: { marginBottom: '10px' } }, lastBackupAt ? `Last JSON backup: ${lastBackupAt.slice(0, 10)}` : 'No JSON backup exported yet.'),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary',
              onClick: async () => {
                const backup = await exportBackup(repo);
                downloadJson(`unspent-${today}.backup.json`, backup);
                showToast('JSON backup exported.');
                await ctx.rerender();
              },
            },
            icon('download'),
            'Export JSON backup'
          ),
          el(
            'label',
            { className: 'btn btn-secondary', style: { cursor: 'pointer' } },
            icon('upload'),
            'Import v1/v2 JSON',
            el('input', {
              type: 'file',
              accept: '.json,application/json',
              className: 'sr-only',
              onChange: async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  const text = await file.text();
                  pendingImportJson = JSON.parse(text);
                  pendingPreview = previewImport(pendingImportJson);
                  renderImportPreview();
                } catch {
                  showToast('Could not parse JSON file.');
                }
              },
            })
          )
        ),
        el('div', { className: 'cycle-sub', style: { marginTop: '8px' } }, 'Local imports stay on this device and never auto-sync to the server.'),
        importPreviewBox
      ),
      // 4. Optional Cloud Sync
      el(
        'div',
        { className: 'card', style: { marginBottom: '12px' } },
        el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'User Account & Cloud Sync'),
        authPanel ? authPanel.element : el('div', { className: 'cycle-sub' }, 'Cloud sync unavailable.')
      ),
      // 5. About Unspent
      el(
        'div',
        { className: 'card', style: { marginBottom: '12px' } },
        el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'About Unspent'),
        el('div', { className: 'kv-row' }, el('span', null, 'App'), el('strong', null, 'Unspent')),
        el('div', { className: 'kv-row' }, el('span', null, 'Domain'), el('span', null, 'unspent.meghive.com')),
        el(
          'div',
          { className: 'kv-row' },
          el('span', null, 'Made by'),
          el('a', { href: 'https://meghive.com', target: '_blank', rel: 'noopener noreferrer', style: { fontWeight: '600' } }, 'meghive.com')
        )
      ),
      // 6. Danger Zone — Delete all data & factory reset
      el(
        'div',
        { className: 'card danger-zone-card' },
        el('h2', { style: { margin: '0 0 6px', fontSize: '0.96rem', color: 'var(--danger)' } }, 'Delete all data & factory reset'),
        el(
          'div',
          { className: 'cycle-sub', style: { marginBottom: '10px' } },
          'Clears all records, budgets, bills, goals, debts, rent, custom accounts, and custom categories, then restores default settings and blank records. An automatic JSON safety backup downloads first.'
        ),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger-soft btn-sm',
              onClick: async () => {
                const ok = await openConfirmDialog({
                  title: 'Factory reset this device?',
                  message: 'Deletes all local data and restores default settings with blank records. Cloud data will not be touched, and auto-sync will not upload this reset. A safety backup downloads first.',
                  confirmLabel: 'Reset this device',
                  danger: true,
                  requireTypedText: 'RESET',
                });
                if (!ok) return;
                try {
                  const safety = await exportBackup(repo, { includeDeleted: true, updateLastBackupMeta: false });
                  downloadJson(`unspent-pre-reset-${today}.backup.json`, safety);
                  const doReset = () => factoryResetLocal(repo);
                  if (ctx.cloud?.runWithoutAutoSync) {
                    await ctx.cloud.runWithoutAutoSync(doReset);
                  } else {
                    await doReset();
                  }
                  showToast('Device reset to default settings with blank records.');
                  await ctx.rerender();
                } catch (err) {
                  showToast(`Reset failed: ${err.message}`);
                }
              },
            },
            icon('restart_alt'),
            'Reset this device'
          ),
          isSignedIn
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-danger btn-sm',
                  onClick: async () => {
                    const ok = await openConfirmDialog({
                      title: 'Factory reset device AND cloud?',
                      message: 'Deletes all data on this device AND wipes your cloud Firestore documents under your account, restoring default settings with blank records. A safety backup downloads first.',
                      confirmLabel: 'Reset device & cloud',
                      danger: true,
                      requireTypedText: 'RESET ALL',
                    });
                    if (!ok) return;
                    try {
                      const safety = await exportBackup(repo, { includeDeleted: true, updateLastBackupMeta: false });
                      downloadJson(`unspent-pre-reset-all-${today}.backup.json`, safety);
                      await ctx.cloud.runWithoutAutoSync(async () => {
                        await ctx.cloud.resetCloud();
                        await factoryResetLocal(repo);
                      });
                      showToast('Device and cloud data wiped. Fresh defaults restored.');
                      await ctx.rerender();
                    } catch (err) {
                      showToast(`Cloud reset failed: ${err.message}`);
                    }
                  },
                },
                icon('delete_forever'),
                'Reset device & cloud'
              )
            : null
        )
      )
    )
  );
}

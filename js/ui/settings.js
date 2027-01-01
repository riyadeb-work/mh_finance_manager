/**
 * Settings screen (Sections 2, 4.6, 6, 8, 9).
 * - Cycle start day, warning threshold, pace tolerance, default account
 * - Device-only Theme and App Lock PIN (never synced)
 * - Opt-in limit-crossing notifications
 * - Backup & Restore (schema validation, preview, automatic safety backup, Merge / Replace)
 * - Optional Cloud Sync (Google / Email sign-in, Sync now, last sync time, Advanced Force Push/Pull)
 */

import { exportBackup, previewImport, restoreBackup } from '../data/backup.js';
import { detectV1LocalStorage, migrateV1Data } from '../data/migrate.js';
import {
  getCurrentCloudUser,
  runCloudSync,
  runForcePull,
  runForcePush,
  signInWithEmail,
  signInWithGoogle,
  signOutCloud,
  signUpWithEmail,
} from '../data/sync.js';
import { todayStr } from '../core/dates.js';
import { formatMoney } from '../core/money.js';
import { clear, el, icon } from './dom.js';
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
  const enc = new TextEncoder().encode(`mh-wallet-pin:${pin}`);
  const buf = await crypto.subtle.digest('SHA-256', enc);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function renderSettingsScreen(container, ctx) {
  const { repo } = ctx;
  const [settings, accounts, theme, pinHash, notifEnabled, lastSyncAt, lastBackupAt] = await Promise.all([
    repo.getSettings(),
    repo.list('accounts', { includeArchived: false }),
    repo.getMeta('theme', 'system'),
    repo.getMeta('appLockPinHash', null),
    repo.getMeta('notificationsEnabled', false),
    repo.getMeta('lastSyncAt', null),
    repo.getMeta('lastBackupAt', null),
  ]);

  const cloudUser = await getCurrentCloudUser();
  const v1Found = detectV1LocalStorage();
  const today = todayStr();

  const sForm = {
    cycleStartDay: String(settings.cycleStartDay || 1),
    warnPct: String(settings.warnPct ?? 80),
    paceTolerancePct: String(settings.paceTolerancePct ?? 10),
    defaultAccountId: settings.defaultAccountId || accounts[0]?.id || '',
    currency: settings.currency || 'INR',
  };

  let newPin = '';
  let email = '';
  let password = '';
  let pendingImportJson = null;
  let pendingPreview = null;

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
        const res = await restoreBackup(repo, pendingImportJson, {
          mode,
          onSafetyBackup: (safety) => {
            downloadJson(`mh-wallet-pre-restore-${today}.backup.json`, safety);
          },
        });
        pendingImportJson = null;
        pendingPreview = null;
        renderImportPreview();
        showToast(`Restored ${res.format.toUpperCase()} backup (${mode}). Safety backup downloaded.`);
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
            await repo.updateSettings({
              cycleStartDay,
              warnPct,
              paceTolerancePct,
              defaultAccountId: sForm.defaultAccountId,
              currency: sForm.currency.trim() || 'INR',
            });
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
                downloadJson(`mh-wallet-${today}.backup.json`, backup);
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
          ),
          v1Found
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-sm',
                  onClick: async () => {
                    try {
                      const res = await migrateV1Data(repo, v1Found.data, { mode: 'merge' });
                      showToast(`Imported ${res.report.migratedRecordCount} v1 records from localStorage.`);
                      await ctx.rerender();
                    } catch (err) {
                      showToast(`Migration error: ${err.message}`);
                    }
                  },
                },
                `Import v1 localStorage (${v1Found.data.records?.length || 0} records)`
              )
            : null
        ),
        importPreviewBox
      ),
      // 4. Optional Cloud Sync
      el(
        'div',
        { className: 'card' },
        el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Cloud sync (optional Firebase)'),
        el(
          'div',
          { className: 'cycle-sub', style: { marginBottom: '10px' } },
          cloudUser
            ? `Signed in as ${cloudUser.email || cloudUser.uid} · Last sync: ${lastSyncAt ? lastSyncAt.slice(0, 19).replace('T', ' ') : 'Never'}`
            : 'Offline-first mode. Configure firebase-config.js and sign in to sync across devices.'
        ),
        cloudUser
          ? [
              el(
                'div',
                { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-primary',
                    onClick: async () => {
                      try {
                        const r = await runCloudSync(repo);
                        showToast(`Synced: pushed ${r.pushedCount}, pulled ${r.pulledCount}.`);
                        await ctx.rerender();
                      } catch (err) {
                        showToast(`Sync failed: ${err.message}`);
                      }
                    },
                  },
                  icon('sync'),
                  'Sync now'
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-secondary',
                    onClick: async () => {
                      await signOutCloud();
                      showToast('Signed out.');
                      await ctx.rerender();
                    },
                  },
                  'Sign out'
                )
              ),
              el(
                'details',
                { className: 'details-box' },
                el('summary', null, 'Advanced sync recovery (Force Push / Force Pull)'),
                el(
                  'div',
                  { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', paddingTop: '8px' } },
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-danger btn-sm',
                      onClick: async () => {
                        const ok = await openConfirmDialog({
                          title: 'Force Push local data to cloud?',
                          message: 'Overwrites cloud documents with your local IndexedDB data. An automatic JSON backup will download first.',
                          confirmLabel: 'Force Push',
                          danger: true,
                          requireTypedText: 'FORCE PUSH',
                        });
                        if (!ok) return;
                        try {
                          const r = await runForcePush(repo, {
                            onSafetyBackup: (b) => downloadJson(`mh-wallet-pre-force-push-${today}.backup.json`, b),
                          });
                          showToast(`Force pushed ${r.pushedCount} items.`);
                          await ctx.rerender();
                        } catch (err) {
                          showToast(err.message);
                        }
                      },
                    },
                    'Force Push'
                  ),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-danger btn-sm',
                      onClick: async () => {
                        const ok = await openConfirmDialog({
                          title: 'Force Pull cloud data to this device?',
                          message: 'Replaces all local data with cloud data. An automatic JSON backup will download first.',
                          confirmLabel: 'Force Pull',
                          danger: true,
                          requireTypedText: 'FORCE PULL',
                        });
                        if (!ok) return;
                        try {
                          const r = await runForcePull(repo, {
                            onSafetyBackup: (b) => downloadJson(`mh-wallet-pre-force-pull-${today}.backup.json`, b),
                          });
                          showToast(`Force pulled ${r.pulledCount} items.`);
                          await ctx.rerender();
                        } catch (err) {
                          showToast(err.message);
                        }
                      },
                    },
                    'Force Pull'
                  )
                )
              ),
            ]
          : el(
              'div',
              null,
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary',
                  style: { marginBottom: '10px' },
                  onClick: async () => {
                    try {
                      await signInWithGoogle();
                      await runCloudSync(repo);
                      showToast('Signed in with Google and synced.');
                      await ctx.rerender();
                    } catch (err) {
                      showToast(err.message);
                    }
                  },
                },
                icon('login'),
                'Sign in with Google'
              ),
              el(
                'form',
                {
                  className: 'filter-grid',
                  onSubmit: async (e) => {
                    e.preventDefault();
                    try {
                      await signInWithEmail(email, password);
                      await runCloudSync(repo);
                      showToast('Signed in and synced.');
                      await ctx.rerender();
                    } catch (err) {
                      showToast(err.message);
                    }
                  },
                },
                el('input', { type: 'email', className: 'input', placeholder: 'Email', onInput: (e) => { email = e.target.value; } }),
                el('input', { type: 'password', className: 'input', placeholder: 'Password', onInput: (e) => { password = e.target.value; } }),
                el(
                  'div',
                  { style: { display: 'flex', gap: '6px' } },
                  el('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Sign in'),
                  el('button', {
                    type: 'button',
                    className: 'btn btn-secondary btn-sm',
                    onClick: async () => {
                      try {
                        await signUpWithEmail(email, password);
                        await runCloudSync(repo);
                        showToast('Account created and synced.');
                        await ctx.rerender();
                      } catch (err) {
                        showToast(err.message);
                      }
                    },
                  }, 'Create account')
                )
              )
            )
      )
    )
  );
}

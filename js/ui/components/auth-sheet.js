/**
 * Shared Firebase Account & Cloud Sync UI (modal sheet + inline Settings panel).
 * Matches legacy auth controls while preserving Unspent design tokens,
 * safe DOM creation (no innerHTML), dark mode, and backup-first Force Push / Force Pull.
 */

import { todayStr } from '../../core/dates.js';
import {
  formatCloudUser,
  formatSyncError,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from '../../data/sync.js';
import { clear, el, icon } from '../dom.js';
import { openConfirmDialog } from './dialog.js';
import { showToast } from './toast.js';
import { createPwaInstallRow } from '../pwa-install.js';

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

function formatSyncTime(iso) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Returns plain-language status copy and CSS indicator classes for a cloudState snapshot.
 * @param {object} cloudState
 */
export function syncStatusMeta(cloudState = {}) {
  const { user, status, lastSyncAt, projectId, autoSyncEnabled = true } = cloudState;
  const timeStr = formatSyncTime(lastSyncAt);

  if (!user) {
    return {
      label: projectId ? 'Cloud sync & backup' : 'Offline mode',
      dotClass: 'is-idle',
      iconName: 'cloud_off',
      spinning: false,
      detail: projectId
        ? `Offline-first mode · Connected to ${projectId}`
        : 'Offline-first mode. Configure firebase-config.js to sync across devices.',
    };
  }

  switch (status) {
    case 'syncing':
      return {
        label: 'Syncing...',
        dotClass: 'is-syncing',
        iconName: 'sync',
        spinning: true,
        detail: 'Syncing with cloud...',
      };
    case 'synced':
      return {
        label: autoSyncEnabled
          ? (timeStr ? `Synced (${timeStr})` : 'Synced')
          : 'Synced · Auto off',
        dotClass: 'is-ok',
        iconName: 'cloud_done',
        spinning: false,
        detail: timeStr
          ? `Last synced at ${timeStr}${autoSyncEnabled ? '' : ' · Auto-sync is off'}`
          : `All changes synced${autoSyncEnabled ? '' : ' · Auto-sync is off'}`,
      };
    case 'unsaved':
      return {
        label: autoSyncEnabled ? 'Unsynced edits' : 'Unsynced · Auto off',
        dotClass: 'is-warn',
        iconName: 'cloud_upload',
        spinning: false,
        detail: autoSyncEnabled
          ? 'Unsaved local changes — tap Sync All Now'
          : 'Auto-sync is off — tap Sync All Now to upload',
      };
    case 'error':
      return {
        label: 'Sync error',
        dotClass: 'is-danger',
        iconName: 'cloud_alert',
        spinning: false,
        detail: 'Sync failed — tap Sync All Now to retry',
      };
    default:
      return {
        label: autoSyncEnabled ? 'Cloud sync ready' : 'Auto-sync off',
        dotClass: 'is-ok',
        iconName: 'sync',
        spinning: false,
        detail: timeStr ? `Last synced at ${timeStr}` : 'Cloud sync ready',
      };
  }
}

/**
 * Renders the compact account/sync entry card (used on the More screen for mobile access).
 */
export function renderAccountSummaryCard(cloudState, onClick, extraClass = '') {
  const profile = formatCloudUser(cloudState?.user);
  const meta = syncStatusMeta(cloudState);
  const avatar = el(
    'span',
    { className: 'profile-avatar', 'aria-hidden': 'true' },
    profile ? profile.initial : icon('person')
  );

  return el(
    'button',
    {
      type: 'button',
      className: extraClass ? `account-card ${extraClass}` : 'account-card',
      'aria-label': 'Account and cloud sync',
      onClick,
    },
    avatar,
    el(
      'span',
      { className: 'profile-meta' },
      el('span', { className: 'profile-name' }, profile ? profile.name : 'Sign in / Sign up'),
      el(
        'span',
        { className: 'profile-status' },
        el('span', { className: `status-dot ${meta.dotClass}`, 'aria-hidden': 'true' }),
        el('span', null, meta.label)
      )
    ),
    icon('chevron_right', 'profile-chevron')
  );
}

/**
 * Builds a live-updating auth panel shared between the modal sheet and Settings screen.
 * Preserves typed input state when unrelated sync metadata updates occur.
 */
export function createAuthPanel(ctx, { showProjectLine = true, onAfterChange = null } = {}) {
  const { cloud, rerender, pwaInstall } = ctx;
  const panel = el('div', { className: 'auth-panel' });
  const alertBox = el('div', { className: 'auth-alert', role: 'status', hidden: true });
  const projectLine = showProjectLine
    ? el('div', { className: 'cycle-sub' })
    : null;
  const body = el('div', { className: 'auth-panel' });
  const installRow = pwaInstall ? createPwaInstallRow(pwaInstall) : null;

  panel.appendChild(alertBox);
  if (projectLine) panel.appendChild(projectLine);
  panel.appendChild(body);
  if (installRow) panel.appendChild(installRow.element);

  let renderedUid = '__init__';
  let busy = false;
  let draftName = '';
  let draftEmail = '';
  let draftPassword = '';
  let syncBtn = null;
  let syncStatusEl = null;
  let autoSyncCheckbox = null;

  function setAlert(message, tone = 'info') {
    if (!message) {
      alertBox.hidden = true;
      alertBox.textContent = '';
      alertBox.className = 'auth-alert';
      return;
    }
    alertBox.hidden = false;
    alertBox.textContent = message;
    alertBox.className = tone === 'danger'
      ? 'auth-alert is-danger'
      : tone === 'ok'
        ? 'auth-alert is-ok'
        : 'auth-alert';
  }

  function updateProjectText(state) {
    if (!projectLine) return;
    if (state.user) {
      projectLine.textContent = state.projectId
        ? `Connected to ${state.projectId}`
        : 'Signed in for cloud sync';
    } else {
      projectLine.textContent = state.projectId
        ? `Offline-first mode · Connected to ${state.projectId}`
        : 'Offline-first mode. Configure firebase-config.js to sign in and sync.';
    }
  }

  function updateLoggedInStatus(state) {
    if (!syncStatusEl || !syncBtn) return;
    const meta = syncStatusMeta(state);
    syncStatusEl.textContent = meta.detail;
    clear(syncBtn);
    syncBtn.appendChild(icon(meta.iconName, meta.spinning ? 'is-spinning' : ''));
    syncBtn.appendChild(
      document.createTextNode(state.status === 'syncing' ? 'Syncing...' : 'Sync All Now')
    );
    syncBtn.disabled = busy || state.status === 'syncing';
  }

  function setFormDisabled(rootEl, disabled) {
    for (const control of rootEl.querySelectorAll('button, input')) {
      control.disabled = disabled;
    }
  }

  async function notifyChanged() {
    if (typeof onAfterChange === 'function') await onAfterChange();
  }

  async function handleSignedIn(user, sourceLabel) {
    await cloud.onAuthSuccess(user);
    draftPassword = '';
    if (cloud.getState().autoSyncEnabled) {
      try {
        const r = await cloud.syncNow();
        const msg = `${sourceLabel} Synced (pushed ${r.pushedCount}, pulled ${r.pulledCount}).`;
        setAlert(msg, 'ok');
        showToast(msg);
      } catch (err) {
        const msg = `${sourceLabel} Sync pending: ${formatSyncError(err)}`;
        setAlert(msg, 'danger');
        showToast(msg);
      }
    } else {
      const msg = `${sourceLabel} Auto-sync is off — tap Sync All Now when ready.`;
      setAlert(msg, 'ok');
      showToast(msg);
    }
    await notifyChanged();
    if (typeof rerender === 'function') await rerender();
  }

  function makeAutoSyncRow(state) {
    autoSyncCheckbox = el('input', {
      type: 'checkbox',
      className: 'toggle-switch',
      checked: state.autoSyncEnabled !== false,
      'aria-label': 'Auto-sync changes to cloud',
      onChange: async (e) => {
        const enabled = e.target.checked;
        await cloud.setAutoSync(enabled);
        showToast(enabled ? 'Auto-sync turned on.' : 'Auto-sync turned off (manual sync only).');
      },
    });
    return el(
      'label',
      { className: 'toggle-row' },
      el(
        'span',
        null,
        el('strong', { style: { display: 'block', fontSize: '0.86rem' } }, 'Auto-sync'),
        el('span', { className: 'cycle-sub' }, 'Sync edits automatically when online. Local imports never auto-sync.')
      ),
      autoSyncCheckbox
    );
  }

  function renderLoggedOut(state) {
    const form = el('form', { className: 'auth-form' });
    const nameInput = el('input', {
      type: 'text',
      className: 'input',
      placeholder: 'e.g., Raj',
      autocomplete: 'name',
      value: draftName,
      onInput: (e) => { draftName = e.target.value; },
    });
    const emailInput = el('input', {
      type: 'email',
      className: 'input',
      placeholder: 'you@example.com',
      autocomplete: 'email',
      required: true,
      value: draftEmail,
      onInput: (e) => { draftEmail = e.target.value; },
    });
    const passInput = el('input', {
      type: 'password',
      className: 'input',
      placeholder: 'Min 6 characters',
      autocomplete: 'current-password',
      minLength: 6,
      required: true,
      value: draftPassword,
      onInput: (e) => { draftPassword = e.target.value; },
    });

    const runEmailAction = async (mode) => {
      if (busy) return;
      if (!form.reportValidity()) return;
      busy = true;
      setFormDisabled(body, true);
      setAlert(mode === 'signup' ? 'Creating account...' : 'Signing in...');
      try {
        const cleanEmail = draftEmail.trim();
        const user = mode === 'signup'
          ? await signUpWithEmail(cleanEmail, draftPassword, draftName)
          : await signInWithEmail(cleanEmail, draftPassword);
        busy = false;
        await handleSignedIn(user, mode === 'signup' ? 'Account created!' : 'Signed in!');
      } catch (err) {
        busy = false;
        setFormDisabled(body, false);
        setAlert(err.message || 'Authentication failed.', 'danger');
        showToast(err.message || 'Authentication failed.');
      }
    };

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      runEmailAction('login');
    });

    const googleBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary auth-google-btn',
        onClick: async () => {
          if (busy) return;
          busy = true;
          setFormDisabled(body, true);
          setAlert('Opening Google sign-in...');
          try {
            const user = await signInWithGoogle();
            busy = false;
            await handleSignedIn(user, 'Signed in with Google!');
          } catch (err) {
            busy = false;
            setFormDisabled(body, false);
            setAlert(err.message || 'Google sign-in failed.', 'danger');
            showToast(err.message || 'Google sign-in failed.');
          }
        },
      },
      icon('account_circle'),
      'Continue with Google'
    );

    const signInBtn = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Sign In');
    const signUpBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary',
        onClick: () => runEmailAction('signup'),
      },
      'Create Account'
    );

    form.appendChild(el('div', { className: 'field' }, el('label', null, 'Display Name (for new sign-up)'), nameInput));
    form.appendChild(el('div', { className: 'field' }, el('label', null, 'Email Address'), emailInput));
    form.appendChild(el('div', { className: 'field' }, el('label', null, 'Password'), passInput));
    form.appendChild(el('div', { className: 'auth-actions-grid' }, signInBtn, signUpBtn));

    clear(body);
    syncBtn = null;
    syncStatusEl = null;
    body.appendChild(googleBtn);
    body.appendChild(el('div', { className: 'auth-divider' }, 'Or Email / Password'));
    body.appendChild(form);
    body.appendChild(makeAutoSyncRow(state));
    if (!state.projectId) {
      setAlert('Missing firebase-config.js. Add your Firebase credentials to enable sign-in.', 'danger');
    }
  }

  function renderLoggedIn(state) {
    const profile = formatCloudUser(state.user);
    const today = todayStr();

    syncStatusEl = el('span', { className: 'auth-sync-sub' });
    syncBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary auth-btn-full',
      onClick: async () => {
        if (busy) return;
        busy = true;
        updateLoggedInStatus(cloud.getState());
        try {
          const r = await cloud.syncNow();
          const msg = `Synced: pushed ${r.pushedCount}, pulled ${r.pulledCount}.`;
          setAlert(msg, 'ok');
          showToast(msg);
          await notifyChanged();
          if (typeof rerender === 'function') await rerender();
        } catch (err) {
          const msg = `Sync failed: ${formatSyncError(err)}`;
          setAlert(msg, 'danger');
          showToast(msg);
        } finally {
          busy = false;
          updateLoggedInStatus(cloud.getState());
        }
      },
    });

    const forcePushBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        onClick: async () => {
          const ok = await openConfirmDialog({
            title: 'Force Push local data to cloud?',
            message: 'Overwrites cloud documents with your local IndexedDB data. An automatic JSON backup will download first.',
            confirmLabel: 'Force Push',
            danger: true,
            requireTypedText: 'FORCE PUSH',
          });
          if (!ok) return;
          busy = true;
          updateLoggedInStatus(cloud.getState());
          try {
            const r = await cloud.forcePush({
              onSafetyBackup: (b) => downloadJson(`unspent-pre-force-push-${today}.backup.json`, b),
            });
            const msg = `Force pushed ${r.pushedCount} items to cloud.`;
            setAlert(msg, 'ok');
            showToast(msg);
            await notifyChanged();
            if (typeof rerender === 'function') await rerender();
          } catch (err) {
            const msg = `Force push failed: ${formatSyncError(err)}`;
            setAlert(msg, 'danger');
            showToast(msg);
          } finally {
            busy = false;
            updateLoggedInStatus(cloud.getState());
          }
        },
      },
      icon('cloud_upload'),
      'Force Push'
    );

    const forcePullBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        onClick: async () => {
          const ok = await openConfirmDialog({
            title: 'Force Pull cloud data to this device?',
            message: 'Replaces all local data with cloud data. An automatic JSON backup will download first.',
            confirmLabel: 'Force Pull',
            danger: true,
            requireTypedText: 'FORCE PULL',
          });
          if (!ok) return;
          busy = true;
          updateLoggedInStatus(cloud.getState());
          try {
            const r = await cloud.forcePull({
              onSafetyBackup: (b) => downloadJson(`unspent-pre-force-pull-${today}.backup.json`, b),
            });
            const msg = `Force pulled ${r.pulledCount} items from cloud.`;
            setAlert(msg, 'ok');
            showToast(msg);
            await notifyChanged();
            if (typeof rerender === 'function') await rerender();
          } catch (err) {
            const msg = `Force pull failed: ${formatSyncError(err)}`;
            setAlert(msg, 'danger');
            showToast(msg);
          } finally {
            busy = false;
            updateLoggedInStatus(cloud.getState());
          }
        },
      },
      icon('cloud_download'),
      'Force Pull'
    );

    const signOutBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-danger-soft auth-btn-full',
        onClick: async () => {
          if (busy) return;
          busy = true;
          try {
            await cloud.signOut();
            setAlert('Signed out. Working in Local Offline mode.', 'ok');
            showToast('Signed out. Local copy kept.');
            await notifyChanged();
            if (typeof rerender === 'function') await rerender();
          } catch (err) {
            setAlert(err.message || 'Could not sign out.', 'danger');
            showToast(err.message || 'Could not sign out.');
          } finally {
            busy = false;
          }
        },
      },
      'Sign Out (Keep Local Copy)'
    );

    clear(body);
    body.appendChild(
      el(
        'div',
        { className: 'account-card is-static' },
        el('span', { className: 'profile-avatar is-lg', 'aria-hidden': 'true' }, profile.initial),
        el(
          'span',
          { className: 'profile-meta' },
          el('span', { className: 'profile-name' }, profile.name),
          profile.email ? el('span', { className: 'profile-email' }, profile.email) : null,
          syncStatusEl
        )
      )
    );
    body.appendChild(makeAutoSyncRow(state));
    body.appendChild(syncBtn);
    body.appendChild(el('div', { className: 'auth-actions-grid' }, forcePushBtn, forcePullBtn));
    body.appendChild(signOutBtn);
    updateLoggedInStatus(state);
  }

  function applyState(state) {
    updateProjectText(state);
    if (autoSyncCheckbox) {
      autoSyncCheckbox.checked = state.autoSyncEnabled !== false;
    }
    const nextUid = state.user?.uid || '';
    if (nextUid !== renderedUid) {
      renderedUid = nextUid;
      if (state.user) renderLoggedIn(state);
      else renderLoggedOut(state);
    } else if (state.user) {
      updateLoggedInStatus(state);
    }
  }

  applyState(cloud.getState());

  const unsubscribe = cloud.subscribe((nextState) => {
    if (!panel.isConnected) {
      unsubscribe();
      return;
    }
    applyState(nextState);
  });

  return {
    element: panel,
    destroy: () => {
      unsubscribe();
      installRow?.destroy();
    },
  };
}

/**
 * Opens the User Account & Cloud Sync modal sheet.
 */
export function openAuthSheet(ctx) {
  const root = document.getElementById('sheet-root');
  if (!root) return;

  const previousFocus = document.activeElement;
  clear(root);

  const initialState = ctx.cloud.getState();
  const subtitle = el(
    'div',
    { className: 'cycle-sub' },
    initialState.projectId ? `Connected to ${initialState.projectId}` : 'Offline-first mode'
  );

  const panel = createAuthPanel(ctx, { showProjectLine: false });

  const unsubSubtitle = ctx.cloud.subscribe((nextState) => {
    subtitle.textContent = nextState.projectId
      ? `Connected to ${nextState.projectId}`
      : 'Offline-first mode';
  });

  const finish = () => {
    document.removeEventListener('keydown', onKeyDown);
    unsubSubtitle();
    panel.destroy();
    clear(root);
    if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      finish();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const closeBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn-icon',
      'aria-label': 'Close account dialog',
      onClick: finish,
    },
    icon('close')
  );

  const backdrop = el(
    'div',
    {
      className: 'sheet-backdrop',
      onClick: (e) => {
        if (e.target === backdrop) finish();
      },
    },
    el(
      'div',
      {
        className: 'sheet',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'auth-sheet-title',
      },
      el(
        'div',
        { className: 'sheet-header' },
        el(
          'div',
          { className: 'auth-sheet-heading' },
          el('span', { className: 'auth-sheet-badge', 'aria-hidden': 'true' }, icon('cloud_sync')),
          el(
            'div',
            null,
            el('h2', { id: 'auth-sheet-title', className: 'sheet-title' }, 'User Account & Cloud Sync'),
            subtitle
          )
        ),
        closeBtn
      ),
      panel.element
    )
  );

  root.appendChild(backdrop);
  closeBtn.focus();
}

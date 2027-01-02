/**
 * PWA Install helper & UI for Unspent.
 * - Captures `beforeinstallprompt` and `appinstalled` early (before async DB/lock setup)
 * - Detects standalone / installed mode across Chromium, Safari, and iOS
 * - Shows a non-intrusive install popup when accessed via web (with 7-day device-only cooldown)
 * - Provides a reusable install row inside User Account & Cloud Sync (auth sheet & Settings)
 */

import { clear, el, icon } from './dom.js';
import { showToast } from './components/toast.js';

export const PWA_DISMISS_META_KEY = 'pwaInstallDismissedAt';
export const PWA_DISMISS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Returns true if the app is already running as an installed/standalone PWA or TWA.
 * @param {Window|undefined} [win=globalThis.window]
 * @returns {boolean}
 */
export function isStandaloneMode(win = globalThis.window) {
  if (!win) return false;
  try {
    if (win.navigator?.standalone === true) return true;
    if (typeof win.matchMedia === 'function') {
      if (win.matchMedia('(display-mode: standalone)').matches) return true;
      if (win.matchMedia('(display-mode: minimal-ui)').matches) return true;
      if (win.matchMedia('(display-mode: fullscreen)').matches) return true;
    }
    if (win.document?.referrer && win.document.referrer.startsWith('android-app://')) {
      return true;
    }
  } catch {
    // Ignore restricted matchMedia/referrer environments
  }
  return false;
}

/**
 * Detects the best manual install instructions profile for browsers without `beforeinstallprompt`.
 * @param {Navigator|undefined} [nav=globalThis.navigator]
 * @returns {'ios'|'safari-desktop'|'firefox'|'other'}
 */
export function detectInstallPlatform(nav = globalThis.navigator) {
  if (!nav) return 'other';
  const ua = String(nav.userAgent || '');
  const platform = String(nav.platform || '');
  const maxTouchPoints = Number(nav.maxTouchPoints || 0);

  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
  if (isIOS) return 'ios';

  const isFirefox = /Firefox|FxiOS/i.test(ua);
  if (isFirefox) return 'firefox';

  const isSafariDesktop = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Android/i.test(ua);
  if (isSafariDesktop) return 'safari-desktop';

  return 'other';
}

/**
 * Returns plain-language manual install guidance for a detected platform.
 * @param {'ios'|'safari-desktop'|'firefox'|'other'} platform
 * @returns {{ title: string, steps: string[] }}
 */
export function getInstallInstructions(platform) {
  switch (platform) {
    case 'ios':
      return {
        title: 'Install on iPhone or iPad',
        steps: [
          'Tap the Share button in your browser toolbar.',
          'Scroll down and tap "Add to Home Screen".',
          'Tap "Add" to launch Unspent like a native app.',
        ],
      };
    case 'safari-desktop':
      return {
        title: 'Install in Safari',
        steps: [
          'Open the File menu (or Share button) in Safari.',
          'Select "Add to Dock…".',
          'Click "Add" to keep Unspent on your Dock.',
        ],
      };
    case 'firefox':
      return {
        title: 'Install from your browser menu',
        steps: [
          'Open the browser menu (⋮ or ☰).',
          'Choose "Install" or "Add to Home screen" if available.',
        ],
      };
    default:
      return {
        title: 'Install from your browser',
        steps: [
          'Open your browser menu (⋮) or look for the install icon in the address bar.',
          'Choose "Install Unspent" or "Add to Home screen".',
        ],
      };
  }
}

/**
 * Pure check for whether the automatic web install popup should be shown right now.
 * @param {object} params
 * @param {boolean} params.isStandalone
 * @param {boolean} params.installed
 * @param {string|null|undefined} params.dismissedAt
 * @param {number} [params.nowMs=Date.now()]
 * @param {number} [params.cooldownMs=PWA_DISMISS_COOLDOWN_MS]
 * @returns {boolean}
 */
export function shouldShowAutoInstallPrompt({
  isStandalone,
  installed,
  dismissedAt,
  nowMs = Date.now(),
  cooldownMs = PWA_DISMISS_COOLDOWN_MS,
}) {
  if (isStandalone || installed) return false;
  if (dismissedAt) {
    const parsed = Date.parse(dismissedAt);
    if (Number.isFinite(parsed) && nowMs - parsed < cooldownMs) {
      return false;
    }
  }
  return true;
}

function isAnyOverlayOpen(doc) {
  if (!doc) return true;
  const sheetRoot = doc.getElementById('sheet-root');
  const dialogRoot = doc.getElementById('dialog-root');
  const lockRoot = doc.getElementById('lock-root');
  return Boolean(
    sheetRoot?.hasChildNodes() ||
    dialogRoot?.hasChildNodes() ||
    lockRoot?.hasChildNodes()
  );
}

/**
 * Creates a PWA install controller that captures browser events immediately
 * and manages both the auto web popup and Account install UI.
 * @param {Window|undefined} [win=globalThis.window]
 */
export function createPwaInstallController(win = globalThis.window) {
  let deferredPrompt = null;
  let installed = isStandaloneMode(win);
  let repo = null;
  let dismissedAt = null;
  let autoTimer = null;
  let autoShownThisSession = false;
  let activeDialog = null;
  const listeners = new Set();

  const platform = detectInstallPlatform(win?.navigator);

  function getState() {
    const standalone = isStandaloneMode(win);
    return {
      isStandalone: standalone,
      installed: installed || standalone,
      canPrompt: Boolean(deferredPrompt) && !(installed || standalone),
      platform,
    };
  }

  function notify() {
    const snapshot = getState();
    for (const fn of listeners) {
      try {
        fn(snapshot);
      } catch {
        // Listener errors must never break install flow
      }
    }
    if (activeDialog) {
      activeDialog.update(snapshot);
    }
  }

  function clearAutoTimer() {
    if (autoTimer) {
      win?.clearTimeout?.(autoTimer);
      autoTimer = null;
    }
  }

  async function recordDismissal() {
    const ts = new Date().toISOString();
    dismissedAt = ts;
    if (repo) {
      try {
        await repo.setMeta(PWA_DISMISS_META_KEY, ts);
      } catch {
        // Non-fatal
      }
    }
  }

  async function promptInstall({ fromAuto = false } = {}) {
    if (!deferredPrompt) {
      return { outcome: 'unavailable' };
    }
    const promptEvent = deferredPrompt;
    deferredPrompt = null;
    notify();

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice?.outcome === 'accepted') {
        installed = true;
        clearAutoTimer();
        closeDialog();
        showToast('Unspent installed on your device.');
        notify();
        return { outcome: 'accepted' };
      }
      if (fromAuto) {
        await recordDismissal();
      }
      notify();
      return { outcome: choice?.outcome || 'dismissed' };
    } catch {
      notify();
      return { outcome: 'dismissed' };
    }
  }

  function closeDialog() {
    if (!activeDialog) return;
    const dlg = activeDialog;
    activeDialog = null;
    dlg.close();
  }

  function openInstallDialog({ manual = false } = {}) {
    const doc = win?.document;
    const root = doc?.getElementById('dialog-root');
    if (!root) return false;
    if (getState().installed && !manual) return false;
    if (activeDialog) return true;
    if (!manual && isAnyOverlayOpen(doc)) return false;

    const previousFocus = doc.activeElement;
    clear(root);

    const actionsWrap = el('div', { className: 'pwa-install-actions' });
    const bodyWrap = el('div', { className: 'pwa-install-body' });

    let closed = false;
    const dismiss = async () => {
      if (closed) return;
      closed = true;
      activeDialog = null;
      doc.removeEventListener('keydown', onKeyDown);
      clear(root);
      if (!manual) {
        await recordDismissal();
      }
      if (previousFocus && typeof previousFocus.focus === 'function') {
        previousFocus.focus();
      }
    };

    const closeWithoutRecord = () => {
      if (closed) return;
      closed = true;
      activeDialog = null;
      doc.removeEventListener('keydown', onKeyDown);
      clear(root);
      if (previousFocus && typeof previousFocus.focus === 'function') {
        previousFocus.focus();
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        dismiss();
      }
    };
    doc.addEventListener('keydown', onKeyDown);

    const closeBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn-icon',
        'aria-label': 'Close install prompt',
        onClick: dismiss,
      },
      icon('close')
    );

    const renderContent = (state) => {
      clear(bodyWrap);
      clear(actionsWrap);

      if (state.installed) {
        bodyWrap.appendChild(
          el(
            'div',
            { className: 'pwa-installed-banner' },
            icon('check_circle'),
            el('span', null, 'Unspent is already installed on this device.')
          )
        );
        actionsWrap.appendChild(
          el('button', { type: 'button', className: 'btn btn-primary', onClick: closeWithoutRecord }, 'Done')
        );
        return;
      }

      bodyWrap.appendChild(
        el(
          'p',
          { className: 'pwa-install-copy' },
          'Install Unspent for faster launch, full-screen focus, and offline access on this device.'
        )
      );

      if (state.canPrompt) {
        actionsWrap.appendChild(
          el('button', { type: 'button', className: 'btn btn-secondary', onClick: dismiss }, 'Not now')
        );
        actionsWrap.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary',
              onClick: async () => {
                const res = await promptInstall({ fromAuto: !manual });
                if (res.outcome !== 'accepted') {
                  closeWithoutRecord();
                }
              },
            },
            icon('download'),
            'Install app'
          )
        );
      } else {
        const guide = getInstallInstructions(state.platform);
        bodyWrap.appendChild(
          el(
            'div',
            { className: 'pwa-steps-box' },
            el('div', { className: 'pwa-steps-title' }, guide.title),
            el(
              'ol',
              { className: 'pwa-steps-list' },
              guide.steps.map((step) => el('li', null, step))
            )
          )
        );
        actionsWrap.appendChild(
          el('button', { type: 'button', className: 'btn btn-primary', onClick: dismiss }, manual ? 'Got it' : 'Not now')
        );
      }
    };

    const backdrop = el(
      'div',
      {
        className: 'sheet-backdrop',
        onClick: (e) => {
          if (e.target === backdrop) dismiss();
        },
      },
      el(
        'div',
        {
          className: 'sheet pwa-install-sheet',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'pwa-install-title',
        },
        el(
          'div',
          { className: 'sheet-header' },
          el(
            'div',
            { className: 'pwa-install-heading' },
            el('img', {
              src: './app-icons/icon-192.png',
              alt: '',
              width: 40,
              height: 40,
              className: 'pwa-install-icon',
            }),
            el(
              'div',
              null,
              el('h2', { id: 'pwa-install-title', className: 'sheet-title' }, 'Install Unspent'),
              el('div', { className: 'cycle-sub' }, 'unspent.meghive.com')
            )
          ),
          closeBtn
        ),
        bodyWrap,
        actionsWrap
      )
    );

    activeDialog = {
      update: renderContent,
      close: closeWithoutRecord,
    };

    renderContent(getState());
    root.appendChild(backdrop);

    const primaryBtn = actionsWrap.querySelector('.btn-primary');
    if (primaryBtn) primaryBtn.focus();
    else closeBtn.focus();
    return true;
  }

  function scheduleAutoPrompt(delayMs) {
    clearAutoTimer();
    if (!repo || autoShownThisSession) return;
    const state = getState();
    if (!shouldShowAutoInstallPrompt({
      isStandalone: state.isStandalone,
      installed: state.installed,
      dismissedAt,
    })) {
      return;
    }

    autoTimer = win?.setTimeout?.(() => {
      autoTimer = null;
      if (autoShownThisSession) return;
      const latest = getState();
      if (!shouldShowAutoInstallPrompt({
        isStandalone: latest.isStandalone,
        installed: latest.installed,
        dismissedAt,
      })) {
        return;
      }
      if (isAnyOverlayOpen(win?.document)) {
        // Retry once later in case user opened a sheet right at boot
        return;
      }
      if (openInstallDialog({ manual: false })) {
        autoShownThisSession = true;
      }
    }, delayMs);
  }

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredPrompt = event;
      notify();
      // If repo is already attached and popup hasn't shown yet, prompt promptly
      if (repo && !autoShownThisSession && !activeDialog) {
        scheduleAutoPrompt(600);
      }
    });

    win.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      installed = true;
      clearAutoTimer();
      closeDialog();
      showToast('Unspent installed on your device.');
      notify();
    });
  }

  return {
    getState,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async attachRepo(nextRepo) {
      repo = nextRepo;
      try {
        dismissedAt = await repo.getMeta(PWA_DISMISS_META_KEY, null);
      } catch {
        dismissedAt = null;
      }
      notify();
      // Prompt quickly if beforeinstallprompt already arrived; otherwise allow brief time
      // for Chromium to fire it before falling back to browser instructions.
      scheduleAutoPrompt(deferredPrompt ? 700 : 2500);
    },
    promptInstall,
    openInstallDialog,
    closeDialog,
  };
}

/**
 * Builds a live-updating Install App row for the Account sheet and Settings panel.
 * @param {ReturnType<typeof createPwaInstallController>} pwaInstall
 * @returns {{ element: HTMLElement, destroy: () => void }}
 */
export function createPwaInstallRow(pwaInstall) {
  const container = el('div', { className: 'pwa-account-row' });

  function render(state) {
    clear(container);

    if (state.installed) {
      container.classList.add('is-installed');
      container.appendChild(
        el(
          'div',
          { className: 'pwa-account-meta' },
          icon('check_circle', 'pwa-account-status-icon'),
          el(
            'div',
            null,
            el('strong', { className: 'pwa-account-title' }, 'App installed'),
            el('span', { className: 'cycle-sub' }, 'Running Unspent as an installed app.')
          )
        )
      );
      return;
    }

    container.classList.remove('is-installed');
    container.appendChild(
      el(
        'div',
        { className: 'pwa-account-meta' },
        el('img', {
          src: './app-icons/icon-192.png',
          alt: '',
          width: 32,
          height: 32,
          className: 'pwa-install-icon is-sm',
        }),
        el(
          'div',
          null,
          el('strong', { className: 'pwa-account-title' }, 'Install Unspent app'),
          el('span', { className: 'cycle-sub' }, 'Faster launch, offline access & home screen icon.')
        )
      )
    );

    const actionBtn = el(
      'button',
      {
        type: 'button',
        className: state.canPrompt ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm',
        onClick: async () => {
          if (pwaInstall.getState().canPrompt) {
            await pwaInstall.promptInstall({ fromAuto: false });
          } else {
            pwaInstall.openInstallDialog({ manual: true });
          }
        },
      },
      icon('download'),
      state.canPrompt ? 'Install' : 'How to install'
    );
    container.appendChild(actionBtn);
  }

  render(pwaInstall.getState());
  const unsubscribe = pwaInstall.subscribe((nextState) => {
    if (!container.isConnected) {
      unsubscribe();
      return;
    }
    render(nextState);
  });

  return { element: container, destroy: unsubscribe };
}

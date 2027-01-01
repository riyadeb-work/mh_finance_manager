/**
 * Accessible toast notification component with optional Undo action.
 */

import { el } from '../dom.js';

let activeTimer = null;

/**
 * Shows a toast message at the bottom of the screen.
 * @param {string} message
 * @param {{ undoLabel?: string, onUndo?: () => Promise<void>|void, durationMs?: number }} [options]
 */
export function showToast(message, { undoLabel = 'Undo', onUndo = null, durationMs = 5500 } = {}) {
  const region = document.getElementById('toast-region');
  if (!region) return;

  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  while (region.firstChild) {
    region.removeChild(region.firstChild);
  }

  const dismiss = () => {
    if (toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
  };

  const undoBtn = onUndo
    ? el(
        'button',
        {
          type: 'button',
          className: 'toast-undo',
          onClick: async () => {
            if (activeTimer) clearTimeout(activeTimer);
            dismiss();
            await onUndo();
          },
        },
        undoLabel
      )
    : null;

  const toastEl = el(
    'div',
    { className: 'toast', role: 'status' },
    el('span', null, message),
    undoBtn
  );

  region.appendChild(toastEl);
  activeTimer = setTimeout(dismiss, durationMs);
}

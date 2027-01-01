/**
 * Accessible modal confirmation dialog (replaces window.confirm / window.prompt).
 */

import { clear, el } from '../dom.js';

/**
 * Opens an accessible confirmation dialog.
 * If requireTypedText is set, the confirm button stays disabled until the user types it.
 * @param {object} options
 * @param {string} options.title
 * @param {string} options.message
 * @param {string} [options.confirmLabel='Confirm']
 * @param {string} [options.cancelLabel='Cancel']
 * @param {boolean} [options.danger=false]
 * @param {string|null} [options.requireTypedText=null]
 * @returns {Promise<boolean>}
 */
export function openConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  requireTypedText = null,
}) {
  return new Promise((resolve) => {
    const root = document.getElementById('dialog-root');
    if (!root) {
      resolve(false);
      return;
    }

    const previousFocus = document.activeElement;
    clear(root);

    const finish = (result) => {
      document.removeEventListener('keydown', onKeyDown);
      clear(root);
      if (previousFocus && typeof previousFocus.focus === 'function') {
        previousFocus.focus();
      }
      resolve(result);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);

    const confirmBtn = el(
      'button',
      {
        type: 'button',
        className: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
        disabled: Boolean(requireTypedText),
        onClick: () => finish(true),
      },
      confirmLabel
    );

    let typeInput = null;
    if (requireTypedText) {
      typeInput = el('input', {
        type: 'text',
        className: 'input',
        placeholder: `Type ${requireTypedText} to confirm`,
        'aria-label': `Type ${requireTypedText} to confirm`,
        onInput: (e) => {
          confirmBtn.disabled = e.target.value.trim() !== requireTypedText;
        },
      });
    }

    const dialog = el(
      'div',
      {
        className: 'sheet-backdrop',
        onClick: (e) => {
          if (e.target === dialog) finish(false);
        },
      },
      el(
        'div',
        {
          className: 'sheet',
          role: 'alertdialog',
          'aria-modal': 'true',
          'aria-labelledby': 'confirm-dialog-title',
        },
        el('div', { className: 'sheet-header' }, el('h2', { id: 'confirm-dialog-title', className: 'sheet-title' }, title)),
        el('p', { style: { margin: '0 0 14px', color: 'var(--text-muted)' } }, message),
        typeInput ? el('div', { className: 'field', style: { marginBottom: '14px' } }, typeInput) : null,
        el(
          'div',
          { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
          el('button', { type: 'button', className: 'btn btn-secondary', onClick: () => finish(false) }, cancelLabel),
          confirmBtn
        )
      )
    );

    root.appendChild(dialog);
    if (typeInput) typeInput.focus();
    else confirmBtn.focus();
  });
}

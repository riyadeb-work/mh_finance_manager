/**
 * Safe DOM helpers for MH Wallet v2.
 * All text is inserted via textContent / createTextNode — never innerHTML.
 */

import { BUDGET_STATUS } from '../core/budget.js';

/**
 * Creates a DOM element safely.
 * @param {string} tag
 * @param {object} [attrs]
 * @param {...(Node|string|number|null|undefined|false)} children
 * @returns {HTMLElement}
 */
export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'className') {
        node.className = val;
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dk, dv] of Object.entries(val)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (key === 'style' && typeof val === 'object') {
        for (const [sk, sv] of Object.entries(val)) {
          if (sv !== undefined && sv !== null) node.style[sk] = String(sv);
        }
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key in node && key !== 'list' && key !== 'type' && key !== 'role') {
        node[key] = val;
      } else if (val === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }

  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }
  return node;
}

/**
 * Renders a Material Symbols Rounded icon safely.
 * @param {string} name
 * @param {string} [extraClass='']
 */
export function icon(name, extraClass = '') {
  return el('span', {
    className: extraClass ? `ms-icon ${extraClass}` : 'ms-icon',
    'aria-hidden': 'true',
  }, name || 'circle');
}

/**
 * Clears all child nodes from a container.
 * @param {Element} container
 */
export function clear(container) {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
}

/**
 * Maps budget status to colour tone, icon, and plain-language words (Section 6).
 * @param {string} status
 */
export function statusMeta(status) {
  switch (status) {
    case BUDGET_STATUS.OVER_CYCLE:
      return { tone: 'danger', iconName: 'error', label: 'Over cycle' };
    case BUDGET_STATUS.OVER_TODAY:
      return { tone: 'danger', iconName: 'warning', label: 'Over today' };
    case BUDGET_STATUS.AHEAD_OF_PACE:
      return { tone: 'warn', iconName: 'trending_up', label: 'Ahead of pace' };
    case BUDGET_STATUS.NEAR:
      return { tone: 'warn', iconName: 'schedule', label: 'Near limit' };
    default:
      return { tone: 'ok', iconName: 'check_circle', label: 'On track' };
  }
}

/**
 * Renders an accessible status chip with colour, icon, and words.
 * @param {string} status
 */
export function renderStatusChip(status) {
  const meta = statusMeta(status);
  return el(
    'span',
    { className: `status-chip is-${meta.tone}` },
    icon(meta.iconName),
    el('span', null, meta.label)
  );
}

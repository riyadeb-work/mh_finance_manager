/**
 * More navigation hub linking to Accounts, Plan, Budgets, Rent, Categories, and Settings.
 */

import { clear, el, icon } from './dom.js';
import { renderAccountSummaryCard } from './components/auth-sheet.js';

const MORE_ITEMS = [
  { href: '#budget-edit', title: 'Budgets', sub: 'Limits, pacing & rollover', iconName: 'donut_large' },
  { href: '#accounts', title: 'Accounts', sub: 'Banks, cash & credit cards', iconName: 'account_balance' },
  { href: '#plan', title: 'Plan', sub: 'Bills, goals & debts', iconName: 'event_repeat' },
  { href: '#rent', title: 'Rent & Lease', sub: 'Lease terms, HRA & quick log', iconName: 'home' },
  { href: '#categories', title: 'Categories', sub: 'Needs, wants, savings & income', iconName: 'category' },
  { href: '#settings', title: 'Settings', sub: 'Cycle, theme, backup & sync', iconName: 'settings' },
];

export async function renderMoreScreen(container, ctx) {
  const cloudState = ctx?.cloud?.getState ? ctx.cloud.getState() : { user: null, status: 'signed_out' };
  clear(container);
  container.appendChild(
    el(
      'div',
      null,
      el('div', { className: 'page-header' }, el('h1', { className: 'page-title' }, 'More')),
      ctx?.cloud?.openAuth
        ? renderAccountSummaryCard(cloudState, () => ctx.cloud.openAuth(), 'more-account-card')
        : null,
      el(
        'div',
        { className: 'more-grid' },
        MORE_ITEMS.map((item) =>
          el(
            'a',
            { href: item.href, className: 'more-tile' },
            icon(item.iconName),
            el('span', null, item.title),
            el('span', { className: 'cycle-sub', style: { fontWeight: '400' } }, item.sub)
          )
        )
      ),
      el(
        'footer',
        { className: 'brand-footer' },
        el('strong', null, 'Unspent'),
        el('span', { 'aria-hidden': 'true' }, '·'),
        el('span', null, 'unspent.meghive.com'),
        el('span', { 'aria-hidden': 'true' }, '·'),
        el(
          'span',
          null,
          'Made by ',
          el('a', { href: 'https://meghive.com', target: '_blank', rel: 'noopener noreferrer' }, 'meghive.com')
        )
      )
    )
  );
}

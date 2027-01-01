/**
 * Accounts screen (Section 4.6).
 * Add, edit, archive accounts; derived balances; credit cards show balance, limit,
 * utilisation %, and next statement/due dates computed from real month lengths.
 */

import { computeCreditCardDates } from '../core/recurrence.js';
import { formatDisplayDate, todayStr } from '../core/dates.js';
import { formatMoney, parseMoneyInput, toRupees } from '../core/money.js';
import { computeAccountBalance } from '../data/repo.js';
import { clear, el, icon } from './dom.js';
import { showToast } from './components/toast.js';

const ACCOUNT_TYPES = ['Bank', 'Cash', 'Credit', 'Savings', 'Investment'];

export async function renderAccountsScreen(container, ctx) {
  const { repo } = ctx;
  const [settings, accounts, records] = await Promise.all([
    repo.getSettings(),
    repo.list('accounts'),
    repo.list('records'),
  ]);

  const today = todayStr();
  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });
  let editingId = null;

  const form = {
    name: '',
    type: 'Bank',
    openingBalanceRaw: '0',
    color: '#0f766e',
    creditLimitRaw: '0',
    statementDay: '',
    dueDay: '',
  };

  function loadForEdit(acc) {
    editingId = acc.id;
    form.name = acc.name;
    form.type = acc.type;
    form.openingBalanceRaw = String(toRupees(acc.openingBalance || 0));
    form.color = acc.color || '#0f766e';
    form.creditLimitRaw = String(toRupees(acc.creditLimit || 0));
    form.statementDay = acc.statementDay ? String(acc.statementDay) : '';
    form.dueDay = acc.dueDay ? String(acc.dueDay) : '';
    render();
  }

  function resetForm() {
    editingId = null;
    Object.assign(form, { name: '', type: 'Bank', openingBalanceRaw: '0', color: '#0f766e', creditLimitRaw: '0', statementDay: '', dueDay: '' });
  }

  function render() {
    const activeAccounts = accounts.filter((a) => !a.archived);
    const archivedAccounts = accounts.filter((a) => a.archived);
    const netWorth = activeAccounts.reduce((s, a) => s + computeAccountBalance(a, records), 0);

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
            el('h1', { className: 'page-title' }, 'Accounts')
          ),
          el('strong', { className: 'num' }, `Net: ${fmt(netWorth)}`)
        ),
        el(
          'form',
          {
            className: 'card',
            style: { marginBottom: '12px' },
            onSubmit: async (e) => {
              e.preventDefault();
              if (!form.name.trim()) {
                showToast('Enter an account name.');
                return;
              }
              const openingBalance = parseMoneyInput(form.openingBalanceRaw) ?? 0;
              const creditLimit = form.type === 'Credit' ? (parseMoneyInput(form.creditLimitRaw) ?? 0) : 0;
              const stDay = form.type === 'Credit' && form.statementDay ? Number(form.statementDay) : null;
              const duDay = form.type === 'Credit' && form.dueDay ? Number(form.dueDay) : null;

              const existing = editingId ? accounts.find((a) => a.id === editingId) : null;
              await repo.save('accounts', {
                ...(existing || {}),
                name: form.name.trim(),
                type: form.type,
                openingBalance,
                color: form.color,
                creditLimit,
                statementDay: stDay,
                dueDay: duDay,
                archived: existing?.archived || false,
              });
              showToast(editingId ? 'Account updated.' : 'Account added.');
              resetForm();
              await ctx.rerender();
            },
          },
          el('h2', { style: { margin: '0 0 10px', fontSize: '0.98rem' } }, editingId ? 'Edit account' : 'Add account'),
          el(
            'div',
            { className: 'filter-grid' },
            el('div', { className: 'field' }, el('label', { htmlFor: 'acc-name' }, 'Name'), el('input', { id: 'acc-name', type: 'text', className: 'input', value: form.name, placeholder: 'e.g. HDFC Savings', onInput: (e) => { form.name = e.target.value; } })),
            el(
              'div',
              { className: 'field' },
              el('label', { htmlFor: 'acc-type' }, 'Type'),
              el(
                'select',
                { id: 'acc-type', className: 'select', onChange: (e) => { form.type = e.target.value; render(); } },
                ACCOUNT_TYPES.map((t) => el('option', { value: t, selected: form.type === t }, t))
              )
            ),
            el('div', { className: 'field' }, el('label', { htmlFor: 'acc-open' }, 'Opening balance (₹)'), el('input', { id: 'acc-open', type: 'number', step: '0.01', className: 'input num', value: form.openingBalanceRaw, onInput: (e) => { form.openingBalanceRaw = e.target.value; } })),
            form.type === 'Credit'
              ? [
                  el('div', { className: 'field' }, el('label', { htmlFor: 'acc-limit' }, 'Credit limit (₹)'), el('input', { id: 'acc-limit', type: 'number', step: '1', className: 'input num', value: form.creditLimitRaw, onInput: (e) => { form.creditLimitRaw = e.target.value; } })),
                  el('div', { className: 'field' }, el('label', { htmlFor: 'acc-stmt' }, 'Statement day (1–31)'), el('input', { id: 'acc-stmt', type: 'number', min: '1', max: '31', className: 'input num', value: form.statementDay, onInput: (e) => { form.statementDay = e.target.value; } })),
                  el('div', { className: 'field' }, el('label', { htmlFor: 'acc-due' }, 'Due day (1–31)'), el('input', { id: 'acc-due', type: 'number', min: '1', max: '31', className: 'input num', value: form.dueDay, onInput: (e) => { form.dueDay = e.target.value; } })),
                ]
              : null
          ),
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' } },
            editingId ? el('button', { type: 'button', className: 'btn btn-secondary', onClick: () => { resetForm(); render(); } }, 'Cancel') : null,
            el('button', { type: 'submit', className: 'btn btn-primary' }, editingId ? 'Update' : 'Add account')
          )
        ),
        activeAccounts.map((acc) => {
          const bal = computeAccountBalance(acc, records);
          const isCC = acc.type === 'Credit';
          const used = isCC && bal < 0 ? -bal : 0;
          const utilPct = isCC && acc.creditLimit > 0 ? Math.round((used * 100) / acc.creditLimit) : 0;
          const ccDates = isCC ? computeCreditCardDates(acc.statementDay, acc.dueDay, today) : null;

          return el(
            'div',
            { className: 'card', style: { marginBottom: '10px' } },
            el(
              'div',
              { className: 'hero-top' },
              el(
                'div',
                null,
                el('div', { style: { fontWeight: '700' } }, acc.name),
                el('div', { className: 'cycle-sub' }, acc.type)
              ),
              el(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                el('strong', { className: 'num', style: { fontSize: '1.05rem' } }, fmt(bal)),
                el('button', { type: 'button', className: 'btn-icon', 'aria-label': `Edit ${acc.name}`, onClick: () => loadForEdit(acc) }, icon('edit')),
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-icon',
                    'aria-label': `Archive ${acc.name}`,
                    onClick: async () => {
                      await repo.save('accounts', { ...acc, archived: true });
                      showToast(`Archived ${acc.name}.`, {
                        onUndo: async () => {
                          await repo.save('accounts', { ...acc, archived: false });
                          await ctx.rerender();
                        },
                      });
                      await ctx.rerender();
                    },
                  },
                  icon('archive')
                )
              )
            ),
            isCC
              ? el(
                  'div',
                  { style: { marginTop: '8px' } },
                  el('div', { className: 'budget-card-meta num' }, el('span', null, `Used ${fmt(used)} of ${fmt(acc.creditLimit || 0)}`), el('span', null, `${utilPct}% utilisation`)),
                  el('div', { className: 'progress-track', style: { marginBottom: '6px' } }, el('div', { className: `progress-fill ${utilPct >= 75 ? 'is-danger' : utilPct >= 30 ? 'is-warn' : ''}`, style: { width: `${Math.min(100, utilPct)}%` } })),
                  el(
                    'div',
                    { className: 'cycle-sub num' },
                    [
                      ccDates.nextStatementDate ? `Next statement: ${formatDisplayDate(ccDates.nextStatementDate, settings.locale)}` : null,
                      ccDates.nextDueDate ? `Next due: ${formatDisplayDate(ccDates.nextDueDate, settings.locale)}` : null,
                    ].filter(Boolean).join(' · ') || 'Set statement & due day to track billing dates'
                  )
                )
              : null
          );
        }),
        archivedAccounts.length > 0
          ? el(
              'details',
              { className: 'card details-box' },
              el('summary', null, `Archived accounts (${archivedAccounts.length})`),
              archivedAccounts.map((acc) =>
                el(
                  'div',
                  { className: 'kv-row' },
                  el('span', null, `${acc.name} (${acc.type})`),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-secondary btn-sm',
                      onClick: async () => {
                        await repo.save('accounts', { ...acc, archived: false });
                        showToast(`Restored ${acc.name}.`);
                        await ctx.rerender();
                      },
                    },
                    'Unarchive'
                  )
                )
              )
            )
          : null
      )
    );
  }

  render();
}

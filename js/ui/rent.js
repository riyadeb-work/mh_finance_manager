/**
 * Rent & Lease screen (Section 4.6).
 * Lease details, checklist items, and Quick Log Rent once per cycle with repeat warning.
 */

import { getCycleForDate } from '../core/cycle.js';
import { findRentRecordInCycle } from '../core/recurrence.js';
import { todayStr } from '../core/dates.js';
import { formatMoney, parseMoneyInput, toRupees } from '../core/money.js';
import { generateId } from '../data/repo.js';
import { clear, el, icon } from './dom.js';
import { openConfirmDialog } from './components/dialog.js';
import { showToast } from './components/toast.js';

export async function renderRentScreen(container, ctx) {
  const { repo } = ctx;
  const [settings, rentList, accounts, categories, records] = await Promise.all([
    repo.getSettings(),
    repo.list('rent'),
    repo.list('accounts', { includeArchived: false }),
    repo.list('categories', { includeArchived: false }),
    repo.list('records'),
  ]);

  const today = todayStr();
  const cycle = getCycleForDate(today, settings.cycleStartDay, settings.locale);
  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });
  const rentCat = categories.find((c) => c.type === 'expense' && c.name.toLowerCase().includes('rent')) || categories.find((c) => c.type === 'expense');

  const existing = rentList[0] || {
    id: 'main',
    monthlyRent: 0,
    maintenance: 0,
    securityDeposit: 0,
    accountId: accounts[0]?.id || '',
    landlordName: '',
    landlordPan: '',
    leaseStart: '',
    leaseEnd: '',
    escalationPct: 0,
    checklist: [],
  };

  const form = {
    monthlyRentRaw: String(toRupees(existing.monthlyRent || 0)),
    maintenanceRaw: String(toRupees(existing.maintenance || 0)),
    securityDepositRaw: String(toRupees(existing.securityDeposit || 0)),
    accountId: existing.accountId || accounts[0]?.id || '',
    landlordName: existing.landlordName || '',
    landlordPan: existing.landlordPan || '',
    leaseStart: existing.leaseStart || '',
    leaseEnd: existing.leaseEnd || '',
    escalationPct: String(existing.escalationPct || 0),
    newItemTitle: '',
    newItemCostRaw: '0',
  };

  const alreadyLogged = findRentRecordInCycle(cycle, records, rentCat?.id || null);
  const totalMonthly = (existing.monthlyRent || 0) + (existing.maintenance || 0);

  async function handleQuickLogRent() {
    if (totalMonthly <= 0) {
      showToast('Save your monthly rent amount first.');
      return;
    }
    if (alreadyLogged) {
      const proceed = await openConfirmDialog({
        title: 'Rent already logged this cycle',
        message: `A rent payment of ${fmt(alreadyLogged.amount)} was already logged on ${alreadyLogged.date} in ${cycle.label}. Log another payment anyway?`,
        confirmLabel: 'Log again',
        danger: true,
      });
      if (!proceed) return;
    }

    const saved = await repo.save('records', {
      type: 'expense',
      amount: totalMonthly,
      accountId: existing.accountId || accounts[0]?.id || '',
      toAccountId: null,
      categoryId: rentCat?.id || null,
      date: today,
      payee: existing.landlordName || 'Landlord',
      note: `Rent + maintenance (${cycle.label})`,
      tags: ['rent'],
      plannedId: null,
    });
    showToast(`Logged rent ${fmt(totalMonthly)}.`, {
      onUndo: async () => { await repo.softDelete('records', saved.id); await ctx.rerender(); },
    });
    await ctx.rerender();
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
          el('h1', { className: 'page-title' }, 'Rent & Lease')
        ),
        el(
          'button',
          { type: 'button', className: 'btn btn-primary btn-sm', onClick: handleQuickLogRent },
          icon('bolt'),
          alreadyLogged ? 'Log rent again' : `Quick log ${totalMonthly > 0 ? fmt(totalMonthly) : 'rent'}`
        )
      ),
      alreadyLogged
        ? el(
            'div',
            { className: 'preview-bar', style: { marginBottom: '12px' } },
            icon('check_circle'),
            el('span', null, `Rent logged for ${cycle.label}: ${fmt(alreadyLogged.amount)} on ${alreadyLogged.date}`)
          )
        : null,
      el(
        'form',
        {
          className: 'card',
          style: { marginBottom: '12px' },
          onSubmit: async (e) => {
            e.preventDefault();
            await repo.save('rent', {
              ...existing,
              id: 'main',
              monthlyRent: parseMoneyInput(form.monthlyRentRaw) ?? 0,
              maintenance: parseMoneyInput(form.maintenanceRaw) ?? 0,
              securityDeposit: parseMoneyInput(form.securityDepositRaw) ?? 0,
              accountId: form.accountId || null,
              landlordName: form.landlordName.trim(),
              landlordPan: form.landlordPan.trim().toUpperCase(),
              leaseStart: form.leaseStart || null,
              leaseEnd: form.leaseEnd || null,
              escalationPct: Number(form.escalationPct) || 0,
            });
            showToast('Lease details saved.');
            await ctx.rerender();
          },
        },
        el('h2', { style: { margin: '0 0 10px', fontSize: '0.96rem' } }, 'Lease terms'),
        el(
          'div',
          { className: 'filter-grid' },
          el('div', { className: 'field' }, el('label', null, 'Monthly rent (₹)'), el('input', { type: 'number', className: 'input num', value: form.monthlyRentRaw, onInput: (e) => { form.monthlyRentRaw = e.target.value; } })),
          el('div', { className: 'field' }, el('label', null, 'Maintenance (₹)'), el('input', { type: 'number', className: 'input num', value: form.maintenanceRaw, onInput: (e) => { form.maintenanceRaw = e.target.value; } })),
          el('div', { className: 'field' }, el('label', null, 'Security deposit (₹)'), el('input', { type: 'number', className: 'input num', value: form.securityDepositRaw, onInput: (e) => { form.securityDepositRaw = e.target.value; } })),
          el(
            'div',
            { className: 'field' },
            el('label', null, 'Payment account'),
            el('select', { className: 'select', onChange: (e) => { form.accountId = e.target.value; } }, accounts.map((a) => el('option', { value: a.id, selected: form.accountId === a.id }, a.name)))
          ),
          el('div', { className: 'field' }, el('label', null, 'Landlord name'), el('input', { type: 'text', className: 'input', value: form.landlordName, onInput: (e) => { form.landlordName = e.target.value; } })),
          el('div', { className: 'field' }, el('label', null, 'Landlord PAN (HRA)'), el('input', { type: 'text', className: 'input', value: form.landlordPan, placeholder: 'ABCDE1234F', onInput: (e) => { form.landlordPan = e.target.value; } })),
          el('div', { className: 'field' }, el('label', null, 'Lease start'), el('input', { type: 'date', className: 'input num', value: form.leaseStart, onChange: (e) => { form.leaseStart = e.target.value; } })),
          el('div', { className: 'field' }, el('label', null, 'Lease end'), el('input', { type: 'date', className: 'input num', value: form.leaseEnd, onChange: (e) => { form.leaseEnd = e.target.value; } })),
          el('div', { className: 'field' }, el('label', null, 'Annual escalation (%)'), el('input', { type: 'number', step: '0.5', className: 'input num', value: form.escalationPct, onInput: (e) => { form.escalationPct = e.target.value; } }))
        ),
        el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '12px' } }, el('button', { type: 'submit', className: 'btn btn-primary' }, 'Save lease'))
      ),
      el(
        'div',
        { className: 'card' },
        el('h2', { style: { margin: '0 0 10px', fontSize: '0.96rem' } }, 'Move-in / lease checklist'),
        (existing.checklist || []).map((item) =>
          el(
            'div',
            { className: 'kv-row' },
            el(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' } },
              el('input', {
                type: 'checkbox',
                checked: Boolean(item.done),
                onChange: async (e) => {
                  const next = (existing.checklist || []).map((x) => (x.id === item.id ? { ...x, done: e.target.checked } : x));
                  await repo.save('rent', { ...existing, id: 'main', checklist: next });
                  await ctx.rerender();
                },
              }),
              el('span', { style: { textDecoration: item.done ? 'line-through' : 'none' } }, item.title)
            ),
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              item.cost > 0 ? el('span', { className: 'num cycle-sub' }, fmt(item.cost)) : null,
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn-icon',
                  'aria-label': `Remove ${item.title}`,
                  onClick: async () => {
                    const next = (existing.checklist || []).filter((x) => x.id !== item.id);
                    await repo.save('rent', { ...existing, id: 'main', checklist: next });
                    await ctx.rerender();
                  },
                },
                icon('close')
              )
            )
          )
        ),
        el(
          'form',
          {
            style: { display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' },
            onSubmit: async (e) => {
              e.preventDefault();
              if (!form.newItemTitle.trim()) return;
              const next = [
                ...(existing.checklist || []),
                { id: generateId(), title: form.newItemTitle.trim(), cost: parseMoneyInput(form.newItemCostRaw) ?? 0, done: false },
              ];
              await repo.save('rent', { ...existing, id: 'main', checklist: next });
              await ctx.rerender();
            },
          },
          el('input', { type: 'text', className: 'input', style: { flex: '2', minWidth: '150px' }, placeholder: 'Checklist item', onInput: (e) => { form.newItemTitle = e.target.value; } }),
          el('input', { type: 'number', className: 'input num', style: { flex: '1', minWidth: '90px' }, placeholder: 'Cost (₹)', onInput: (e) => { form.newItemCostRaw = e.target.value; } }),
          el('button', { type: 'submit', className: 'btn btn-secondary' }, 'Add')
        )
      )
    )
  );
}

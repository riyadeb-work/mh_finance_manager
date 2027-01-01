/**
 * Plan screen (Section 4.6): Planned Bills, Goals, and Debts.
 * - Bills keep anchorDay and clamp to month end; marking paid asks actual date & amount
 *   and never logs the same due item twice.
 * - Goals track target & contributions.
 * - Debts track lent/borrowed, partial payments, and settled status.
 */

import { getNextDueDate, isBillOccurrenceAlreadyLogged } from '../core/recurrence.js';
import { formatDisplayDate, isValidDateStr, parseDate, todayStr } from '../core/dates.js';
import { formatMoney, parseMoneyInput, toRupees } from '../core/money.js';
import { generateId } from '../data/repo.js';
import { clear, el, icon } from './dom.js';
import { showToast } from './components/toast.js';

export async function renderPlanScreen(container, ctx) {
  const { repo } = ctx;
  const [settings, planned, goals, debts, accounts, categories, records] = await Promise.all([
    repo.getSettings(),
    repo.list('planned'),
    repo.list('goals'),
    repo.list('debts'),
    repo.list('accounts', { includeArchived: false }),
    repo.list('categories', { includeArchived: false }),
    repo.list('records'),
  ]);

  const today = todayStr();
  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });
  const expenseCats = categories.filter((c) => c.type === 'expense');

  let activeTab = 'bills';
  let payingBillId = null;

  const billForm = {
    title: '',
    amountRaw: '',
    dueDate: today,
    accountId: accounts[0]?.id || '',
    categoryId: expenseCats[0]?.id || '',
    recurrence: 'monthly',
  };

  const goalForm = { name: '', targetRaw: '' };
  const debtForm = { person: '', direction: 'lent', amountRaw: '', note: '' };

  function render() {
    clear(container);

    const tabs = el(
      'div',
      { className: 'segmented', style: { marginBottom: '12px' } },
      [
        ['bills', `Bills (${planned.filter((p) => p.status !== 'paid').length})`],
        ['goals', `Goals (${goals.length})`],
        ['debts', `Debts (${debts.filter((d) => !d.settled).length})`],
      ].map(([id, label]) =>
        el(
          'button',
          {
            type: 'button',
            className: `segmented-btn ${activeTab === id ? 'is-active' : ''}`,
            onClick: () => { activeTab = id; render(); },
          },
          label
        )
      )
    );

    const content = el('div');

    if (activeTab === 'bills') {
      content.appendChild(
        el(
          'form',
          {
            className: 'card',
            style: { marginBottom: '12px' },
            onSubmit: async (e) => {
              e.preventDefault();
              const amt = parseMoneyInput(billForm.amountRaw);
              if (!billForm.title.trim() || !amt || amt <= 0 || !isValidDateStr(billForm.dueDate)) {
                showToast('Enter title, amount, and valid due date.');
                return;
              }
              await repo.save('planned', {
                title: billForm.title.trim(),
                amount: amt,
                dueDate: billForm.dueDate,
                anchorDay: parseDate(billForm.dueDate).day,
                accountId: billForm.accountId || null,
                categoryId: billForm.categoryId || null,
                recurrence: billForm.recurrence,
                status: 'upcoming',
              });
              showToast('Planned bill added.');
              await ctx.rerender();
            },
          },
          el('h2', { style: { margin: '0 0 10px', fontSize: '0.96rem' } }, 'Add recurring or one-off bill'),
          el(
            'div',
            { className: 'filter-grid' },
            el('div', { className: 'field' }, el('label', null, 'Title'), el('input', { type: 'text', className: 'input', placeholder: 'e.g. Broadband', value: billForm.title, onInput: (e) => { billForm.title = e.target.value; } })),
            el('div', { className: 'field' }, el('label', null, 'Amount (₹)'), el('input', { type: 'number', step: '0.01', className: 'input num', value: billForm.amountRaw, onInput: (e) => { billForm.amountRaw = e.target.value; } })),
            el('div', { className: 'field' }, el('label', null, 'Due date'), el('input', { type: 'date', className: 'input num', value: billForm.dueDate, onChange: (e) => { billForm.dueDate = e.target.value; } })),
            el(
              'div',
              { className: 'field' },
              el('label', null, 'Recurrence'),
              el(
                'select',
                { className: 'select', onChange: (e) => { billForm.recurrence = e.target.value; } },
                ['once', 'weekly', 'monthly', 'quarterly', 'yearly'].map((r) => el('option', { value: r, selected: billForm.recurrence === r }, r))
              )
            ),
            el(
              'div',
              { className: 'field' },
              el('label', null, 'Account'),
              el('select', { className: 'select', onChange: (e) => { billForm.accountId = e.target.value; } }, accounts.map((a) => el('option', { value: a.id, selected: billForm.accountId === a.id }, a.name)))
            ),
            el(
              'div',
              { className: 'field' },
              el('label', null, 'Category'),
              el('select', { className: 'select', onChange: (e) => { billForm.categoryId = e.target.value; } }, expenseCats.map((c) => el('option', { value: c.id, selected: billForm.categoryId === c.id }, c.name)))
            )
          ),
          el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '10px' } }, el('button', { type: 'submit', className: 'btn btn-primary' }, 'Add bill'))
        )
      );

      const sortedBills = [...planned].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      for (const bill of sortedBills) {
        const isPaying = payingBillId === bill.id;
        let payDate = today;
        let payAmountRaw = String(toRupees(bill.amount));

        content.appendChild(
          el(
            'div',
            { className: 'card', style: { marginBottom: '10px' } },
            el(
              'div',
              { className: 'hero-top' },
              el(
                'div',
                null,
                el('div', { style: { fontWeight: '700' } }, bill.title),
                el('div', { className: 'cycle-sub num' }, `Due ${formatDisplayDate(bill.dueDate, settings.locale)} · ${bill.recurrence} · ${bill.status}`)
              ),
              el(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                el('strong', { className: 'num' }, fmt(bill.amount)),
                bill.status !== 'paid'
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn-secondary btn-sm',
                        onClick: () => { payingBillId = isPaying ? null : bill.id; render(); },
                      },
                      isPaying ? 'Close' : 'Mark paid'
                    )
                  : null,
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-icon',
                    'aria-label': `Delete ${bill.title}`,
                    onClick: async () => {
                      await repo.softDelete('planned', bill.id);
                      showToast(`Deleted "${bill.title}".`, {
                        onUndo: async () => { await repo.restore('planned', bill.id); await ctx.rerender(); },
                      });
                      await ctx.rerender();
                    },
                  },
                  icon('delete')
                )
              )
            ),
            isPaying
              ? el(
                  'form',
                  {
                    style: { marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--border)' },
                    onSubmit: async (e) => {
                      e.preventDefault();
                      if (isBillOccurrenceAlreadyLogged(bill.id, bill.dueDate, records)) {
                        showToast('This bill due date is already logged.');
                        return;
                      }
                      const actualAmt = parseMoneyInput(payAmountRaw);
                      if (!actualAmt || actualAmt <= 0 || !isValidDateStr(payDate)) {
                        showToast('Enter valid payment date and amount.');
                        return;
                      }

                      await repo.save('records', {
                        type: 'expense',
                        amount: actualAmt,
                        accountId: bill.accountId || accounts[0]?.id || '',
                        toAccountId: null,
                        categoryId: bill.categoryId || expenseCats[0]?.id || null,
                        date: payDate,
                        payee: bill.title,
                        note: `Planned bill (${bill.dueDate})`,
                        tags: ['bill'],
                        plannedId: bill.id,
                        plannedOccurrenceKey: `${bill.id}@${bill.dueDate}`,
                      });

                      const nextDue = getNextDueDate(bill.dueDate, bill.recurrence, bill.anchorDay);
                      if (nextDue) {
                        await repo.save('planned', { ...bill, dueDate: nextDue, status: 'upcoming' });
                        showToast(`Logged ${bill.title}. Next due: ${nextDue}.`);
                      } else {
                        await repo.save('planned', { ...bill, status: 'paid' });
                        showToast(`Logged ${bill.title} and marked paid.`);
                      }
                      payingBillId = null;
                      await ctx.rerender();
                    },
                  },
                  el(
                    'div',
                    { className: 'filter-grid' },
                    el('div', { className: 'field' }, el('label', null, 'Actual paid date'), el('input', { type: 'date', className: 'input num', value: payDate, onChange: (e) => { payDate = e.target.value; } })),
                    el('div', { className: 'field' }, el('label', null, 'Actual amount (₹)'), el('input', { type: 'number', step: '0.01', className: 'input num', value: payAmountRaw, onInput: (e) => { payAmountRaw = e.target.value; } }))
                  ),
                  el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '8px' } }, el('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Confirm payment'))
                )
              : null
          )
        );
      }
    } else if (activeTab === 'goals') {
      content.appendChild(
        el(
          'form',
          {
            className: 'card',
            style: { marginBottom: '12px' },
            onSubmit: async (e) => {
              e.preventDefault();
              const target = parseMoneyInput(goalForm.targetRaw);
              if (!goalForm.name.trim() || !target || target <= 0) {
                showToast('Enter goal name and target amount.');
                return;
              }
              await repo.save('goals', { name: goalForm.name.trim(), target, contributions: [] });
              showToast('Goal added.');
              await ctx.rerender();
            },
          },
          el('h2', { style: { margin: '0 0 10px', fontSize: '0.96rem' } }, 'Add savings goal'),
          el(
            'div',
            { className: 'filter-grid' },
            el('div', { className: 'field' }, el('label', null, 'Goal name'), el('input', { type: 'text', className: 'input', value: goalForm.name, placeholder: 'e.g. Emergency Fund', onInput: (e) => { goalForm.name = e.target.value; } })),
            el('div', { className: 'field' }, el('label', null, 'Target (₹)'), el('input', { type: 'number', step: '1', className: 'input num', value: goalForm.targetRaw, onInput: (e) => { goalForm.targetRaw = e.target.value; } }))
          ),
          el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '10px' } }, el('button', { type: 'submit', className: 'btn btn-primary' }, 'Add goal'))
        )
      );

      for (const goal of goals) {
        const saved = (goal.contributions || []).reduce((s, c) => s + (c.amount || 0), 0);
        const pct = goal.target > 0 ? Math.min(100, Math.round((saved * 100) / goal.target)) : 0;
        let contribRaw = '';
        content.appendChild(
          el(
            'div',
            { className: 'card', style: { marginBottom: '10px' } },
            el(
              'div',
              { className: 'hero-top', style: { marginBottom: '6px' } },
              el('strong', null, goal.name),
              el('span', { className: 'num' }, `${fmt(saved)} / ${fmt(goal.target)} (${pct}%)`)
            ),
            el('div', { className: 'progress-track', style: { marginBottom: '10px' } }, el('div', { className: 'progress-fill', style: { width: `${pct}%` } })),
            el(
              'form',
              {
                style: { display: 'flex', gap: '8px' },
                onSubmit: async (e) => {
                  e.preventDefault();
                  const amt = parseMoneyInput(contribRaw);
                  if (!amt || amt <= 0) return;
                  const nextContribs = [...(goal.contributions || []), { id: generateId(), amount: amt, date: today, note: '' }];
                  await repo.save('goals', { ...goal, contributions: nextContribs });
                  showToast(`Added ${fmt(amt)} to ${goal.name}.`);
                  await ctx.rerender();
                },
              },
              el('input', { type: 'number', step: '0.01', className: 'input num', placeholder: 'Add contribution (₹)', onInput: (e) => { contribRaw = e.target.value; } }),
              el('button', { type: 'submit', className: 'btn btn-secondary' }, 'Add'),
              el('button', {
                type: 'button',
                className: 'btn-icon',
                'aria-label': `Delete ${goal.name}`,
                onClick: async () => {
                  await repo.softDelete('goals', goal.id);
                  showToast(`Deleted "${goal.name}".`, { onUndo: async () => { await repo.restore('goals', goal.id); await ctx.rerender(); } });
                  await ctx.rerender();
                },
              }, icon('delete'))
            )
          )
        );
      }
    } else {
      content.appendChild(
        el(
          'form',
          {
            className: 'card',
            style: { marginBottom: '12px' },
            onSubmit: async (e) => {
              e.preventDefault();
              const amt = parseMoneyInput(debtForm.amountRaw);
              if (!debtForm.person.trim() || !amt || amt <= 0) {
                showToast('Enter person name and amount.');
                return;
              }
              await repo.save('debts', {
                person: debtForm.person.trim(),
                direction: debtForm.direction,
                amount: amt,
                payments: [],
                note: debtForm.note.trim(),
                settled: false,
              });
              showToast('Debt recorded.');
              await ctx.rerender();
            },
          },
          el('h2', { style: { margin: '0 0 10px', fontSize: '0.96rem' } }, 'Add debt / IOU'),
          el(
            'div',
            { className: 'filter-grid' },
            el('div', { className: 'field' }, el('label', null, 'Person'), el('input', { type: 'text', className: 'input', value: debtForm.person, onInput: (e) => { debtForm.person = e.target.value; } })),
            el(
              'div',
              { className: 'field' },
              el('label', null, 'Direction'),
              el('select', { className: 'select', onChange: (e) => { debtForm.direction = e.target.value; } }, [
                el('option', { value: 'lent', selected: debtForm.direction === 'lent' }, 'Lent (they owe me)'),
                el('option', { value: 'borrowed', selected: debtForm.direction === 'borrowed' }, 'Borrowed (I owe them)'),
              ])
            ),
            el('div', { className: 'field' }, el('label', null, 'Amount (₹)'), el('input', { type: 'number', step: '0.01', className: 'input num', value: debtForm.amountRaw, onInput: (e) => { debtForm.amountRaw = e.target.value; } })),
            el('div', { className: 'field' }, el('label', null, 'Note'), el('input', { type: 'text', className: 'input', value: debtForm.note, onInput: (e) => { debtForm.note = e.target.value; } }))
          ),
          el('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '10px' } }, el('button', { type: 'submit', className: 'btn btn-primary' }, 'Add debt'))
        )
      );

      for (const debt of debts) {
        const paid = (debt.payments || []).reduce((s, p) => s + (p.amount || 0), 0);
        const remaining = debt.settled ? 0 : Math.max(0, debt.amount - paid);
        let payRaw = '';

        content.appendChild(
          el(
            'div',
            { className: 'card', style: { marginBottom: '10px' } },
            el(
              'div',
              { className: 'hero-top' },
              el(
                'div',
                null,
                el('strong', null, `${debt.person} · ${debt.direction === 'lent' ? 'Lent' : 'Borrowed'}`),
                el('div', { className: 'cycle-sub' }, debt.note || (debt.settled ? 'Settled' : 'Open'))
              ),
              el('strong', { className: 'num' }, debt.settled ? 'Settled' : `${fmt(remaining)} left of ${fmt(debt.amount)}`)
            ),
            !debt.settled
              ? el(
                  'form',
                  {
                    style: { display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' },
                    onSubmit: async (e) => {
                      e.preventDefault();
                      const pAmt = parseMoneyInput(payRaw);
                      if (!pAmt || pAmt <= 0) return;
                      const nextPayments = [...(debt.payments || []), { id: generateId(), amount: pAmt, date: today }];
                      const totalPaid = nextPayments.reduce((s, p) => s + p.amount, 0);
                      await repo.save('debts', { ...debt, payments: nextPayments, settled: totalPaid >= debt.amount });
                      showToast(`Recorded ${fmt(pAmt)} payment.`);
                      await ctx.rerender();
                    },
                  },
                  el('input', { type: 'number', step: '0.01', className: 'input num', style: { flex: '1', minWidth: '140px' }, placeholder: 'Record payment (₹)', onInput: (e) => { payRaw = e.target.value; } }),
                  el('button', { type: 'submit', className: 'btn btn-secondary' }, 'Log payment'),
                  el('button', {
                    type: 'button',
                    className: 'btn btn-primary btn-sm',
                    onClick: async () => {
                      await repo.save('debts', { ...debt, settled: true });
                      showToast(`Marked ${debt.person} settled.`);
                      await ctx.rerender();
                    },
                  }, 'Settle')
                )
              : null
          )
        );
      }
    }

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
            el('h1', { className: 'page-title' }, 'Plan')
          )
        ),
        tabs,
        content
      )
    );
  }

  render();
}

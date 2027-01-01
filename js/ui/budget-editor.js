/**
 * Budget Editor screen (Section 4.4).
 * - Create & edit budgets: name, icon, multi-select categories (enforcing 1 budget per category),
 *   mode (daily/monthly) with live conversion ('₹500/day = ₹15,500 this cycle'),
 *   pacing (daily/cycle), rollover (spread/none), carryOver, whole cycle vs start from today
 * - Suggest limit from median of last 3 full cycles
 * - Reorder and archive budgets
 * - Show total of all active budget limits against expected monthly income
 */

import {
  applyBudgetVersionEdit,
  evaluateAllBudgets,
  getBudgetVersionForCycle,
  suggestBudgetLimit,
  validateCategoryAssignment,
} from '../core/budget.js';
import { getCycleForDate, getRecentCycles } from '../core/cycle.js';
import { compareDates, todayStr } from '../core/dates.js';
import { formatMoney, parseMoneyInput, toRupees } from '../core/money.js';
import { navigate } from '../router.js';
import { clear, el, icon } from './dom.js';
import { openConfirmDialog } from './components/dialog.js';
import { showToast } from './components/toast.js';

const BUDGET_ICONS = [
  'restaurant', 'shopping_cart', 'directions_car', 'shopping_bag',
  'receipt_long', 'home', 'movie', 'medical_services',
  'flight', 'subscriptions', 'spa', 'account_balance_wallet',
];

function computeExpectedIncome(records, today, cycleStartDay) {
  const pastCycles = getRecentCycles(today, cycleStartDay, 3, false);
  const totals = pastCycles.map((c) => {
    let sum = 0;
    for (const r of records) {
      if (r.type === 'income' && compareDates(r.date, c.startDate) >= 0 && compareDates(r.date, c.endDate) <= 0) {
        sum += r.amount;
      }
    }
    return sum;
  });
  totals.sort((a, b) => a - b);
  if (totals[1] > 0) return totals[1];

  // Fallback to current cycle income if no history yet
  const cur = getCycleForDate(today, cycleStartDay);
  let curSum = 0;
  for (const r of records) {
    if (r.type === 'income' && compareDates(r.date, cur.startDate) >= 0 && compareDates(r.date, cur.endDate) <= 0) {
      curSum += r.amount;
    }
  }
  return curSum;
}

export async function renderBudgetEditorScreen(container, ctx, editId = null) {
  const { repo, parsed } = ctx;
  const [settings, budgets, categories, records] = await Promise.all([
    repo.getSettings(),
    repo.list('budgets'),
    repo.list('categories', { includeArchived: false }),
    repo.list('records'),
  ]);

  const today = todayStr();
  const cycle = getCycleForDate(today, settings.cycleStartDay, settings.locale);
  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });
  const expenseCats = categories.filter((c) => c.type === 'expense');

  const editingBudget = editId ? budgets.find((b) => b.id === editId) : null;
  const editingVersion = editingBudget ? getBudgetVersionForCycle(editingBudget, cycle) || editingBudget.versions.at(-1) : null;
  const preselectCatId = parsed?.query?.get('categoryId') || null;
  const preselectCat = preselectCatId ? expenseCats.find((c) => c.id === preselectCatId) : null;

  const form = {
    name: editingBudget?.name || preselectCat?.name || '',
    icon: editingBudget?.icon || preselectCat?.icon || 'restaurant',
    color: editingBudget?.color || preselectCat?.color || '#0f766e',
    categoryIds: editingVersion
      ? [...(editingVersion.categoryIds || [])]
      : preselectCat
        ? [preselectCat.id]
        : [],
    mode: editingVersion?.mode || 'daily',
    amountRaw: editingVersion ? String(toRupees(editingVersion.amount)) : '',
    pacing: editingVersion?.pacing || 'daily',
    rollover: editingVersion?.rollover || 'spread',
    carryOver: Boolean(editingVersion?.carryOver),
    startScope: editingVersion?.startDate && editingVersion.startDate > cycle.startDate ? 'today' : 'cycle',
  };

  // Determine categories locked by OTHER active budgets
  const lockedByBudget = new Map();
  for (const b of budgets) {
    if (editingBudget && b.id === editingBudget.id) continue;
    const v = getBudgetVersionForCycle(b, cycle);
    if (!v) continue;
    for (const cid of v.categoryIds || []) {
      lockedByBudget.set(cid, b.name);
    }
  }

  const conversionHint = el('div', { className: 'cycle-sub num', style: { marginTop: '4px', fontWeight: '600' } });
  const suggestionBox = el('div', { style: { marginTop: '8px' } });

  function updateConversionAndSuggestion() {
    const p = parseMoneyInput(form.amountRaw);
    if (p && p > 0) {
      if (form.mode === 'daily') {
        conversionHint.textContent = `${fmt(p)}/day = ${fmt(p * cycle.days)} this cycle (${cycle.days} days)`;
      } else {
        const perDay = Math.floor(p / (cycle.days * 100)) * 100;
        conversionHint.textContent = `${fmt(p)} this cycle ≈ ${fmt(perDay)}/day (${cycle.days} days)`;
      }
    } else {
      conversionHint.textContent = `Current cycle has ${cycle.days} days (${cycle.label}).`;
    }

    clear(suggestionBox);
    if (form.categoryIds.length > 0) {
      const med = suggestBudgetLimit(form.categoryIds, records, today, settings.cycleStartDay);
      if (med > 0) {
        const suggestedForMode = form.mode === 'daily'
          ? Math.max(100, Math.round(med / (cycle.days * 100)) * 100)
          : med;
        suggestionBox.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'chip',
              onClick: () => {
                form.amountRaw = String(toRupees(suggestedForMode));
                amountInput.value = form.amountRaw;
                updateConversionAndSuggestion();
              },
            },
            icon('auto_awesome'),
            el('span', { className: 'num' }, `Use 3-cycle median: ${fmt(suggestedForMode)}${form.mode === 'daily' ? '/day' : '/cycle'}`)
          )
        );
      }
    }
  }

  const nameInput = el('input', {
    id: 'be-name',
    type: 'text',
    className: 'input',
    placeholder: 'e.g. Food, Commute, Rent',
    value: form.name,
    onInput: (e) => { form.name = e.target.value; },
  });

  const amountInput = el('input', {
    id: 'be-amount',
    type: 'number',
    step: '0.01',
    min: '0',
    className: 'input num',
    placeholder: form.mode === 'daily' ? '500' : '15000',
    value: form.amountRaw,
    onInput: (e) => {
      form.amountRaw = e.target.value;
      updateConversionAndSuggestion();
    },
  });

  const iconRow = el('div', { className: 'chip-row' });
  function renderIcons() {
    clear(iconRow);
    for (const ic of BUDGET_ICONS) {
      iconRow.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip ${form.icon === ic ? 'is-selected' : ''}`,
            'aria-label': `Icon ${ic}`,
            onClick: () => {
              form.icon = ic;
              renderIcons();
            },
          },
          icon(ic)
        )
      );
    }
  }
  renderIcons();

  const catRow = el('div', { className: 'chip-row' });
  function renderCategoryPicker() {
    clear(catRow);
    for (const cat of expenseCats) {
      const lockedBy = lockedByBudget.get(cat.id);
      const selected = form.categoryIds.includes(cat.id);
      catRow.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip ${selected ? 'is-selected' : ''}`,
            disabled: Boolean(lockedBy),
            title: lockedBy ? `Already in "${lockedBy}" budget` : cat.name,
            onClick: () => {
              if (selected) {
                form.categoryIds = form.categoryIds.filter((id) => id !== cat.id);
              } else {
                form.categoryIds.push(cat.id);
                if (!form.name.trim()) {
                  form.name = cat.name;
                  nameInput.value = cat.name;
                }
              }
              renderCategoryPicker();
              updateConversionAndSuggestion();
            },
          },
          icon(cat.icon),
          el('span', null, lockedBy ? `${cat.name} (${lockedBy})` : cat.name)
        )
      );
    }
  }
  renderCategoryPicker();

  async function handleSubmit(e) {
    e.preventDefault();
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      showToast('Enter a budget name.');
      nameInput.focus();
      return;
    }
    if (form.categoryIds.length === 0) {
      showToast('Select at least one expense category.');
      return;
    }
    const amountPaise = parseMoneyInput(form.amountRaw);
    if (!amountPaise || amountPaise <= 0) {
      showToast('Enter a valid limit greater than zero.');
      amountInput.focus();
      return;
    }

    const check = validateCategoryAssignment(budgets, form.categoryIds, editingBudget?.id || null, cycle);
    if (!check.valid) {
      showToast(`Category already belongs to "${check.conflicts[0].budgetName}".`);
      return;
    }

    const versionFields = {
      effectiveFrom: cycle.startDate,
      startDate: form.startScope === 'today' ? today : null,
      categoryIds: [...form.categoryIds],
      mode: form.mode,
      amount: amountPaise,
      pacing: form.pacing,
      rollover: form.rollover,
      carryOver: form.carryOver,
    };

    if (editingBudget) {
      const nextVersions = applyBudgetVersionEdit(editingBudget.versions, versionFields, cycle.startDate);
      await repo.save('budgets', {
        ...editingBudget,
        name: trimmedName,
        icon: form.icon,
        color: form.color,
        versions: nextVersions,
      });
      showToast(`Updated "${trimmedName}" from this cycle onward.`);
    } else {
      await repo.save('budgets', {
        name: trimmedName,
        icon: form.icon,
        color: form.color,
        order: budgets.length,
        archivedFrom: null,
        versions: [versionFields],
      });
      showToast(`Created "${trimmedName}" budget.`);
    }

    navigate('#budget-edit');
    await ctx.rerender();
  }

  // Total limits vs expected income
  const activeEval = evaluateAllBudgets(budgets, cycle, records, today, settings);
  const totalBudgeted = activeEval.cycleSummary.limit;
  const expectedIncome = computeExpectedIncome(records, today, settings.cycleStartDay);

  // Active budgets list (ordered)
  const activeBudgets = budgets
    .filter((b) => getBudgetVersionForCycle(b, cycle) !== null)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  async function moveBudget(idx, delta) {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= activeBudgets.length) return;
    const copy = [...activeBudgets];
    const [moved] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, moved);
    await repo.saveMany('budgets', copy.map((b, i) => ({ ...b, order: i })));
    await ctx.rerender();
  }

  updateConversionAndSuggestion();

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
          el('a', { href: '#home', className: 'btn-icon', 'aria-label': 'Back to Home' }, icon('arrow_back')),
          el('h1', { className: 'page-title' }, editingBudget ? `Edit ${editingBudget.name}` : 'Budgets')
        ),
        editingBudget
          ? el('a', { href: '#budget-edit', className: 'btn btn-secondary btn-sm' }, 'New budget')
          : null
      ),
      // Income vs total limits summary
      el(
        'div',
        { className: 'stat-grid' },
        el(
          'div',
          { className: 'stat-box' },
          el('div', { className: 'stat-label' }, 'Total limits this cycle'),
          el('div', { className: 'stat-value num' }, fmt(totalBudgeted))
        ),
        el(
          'div',
          { className: 'stat-box' },
          el('div', { className: 'stat-label' }, 'Expected income'),
          el(
            'div',
            { className: 'stat-value num' },
            expectedIncome > 0 ? fmt(expectedIncome) : '—'
          ),
          expectedIncome > 0
            ? el('div', { className: 'cycle-sub num' }, `${Math.round((totalBudgeted * 100) / expectedIncome)}% allocated`)
            : el('div', { className: 'cycle-sub' }, 'Add income records to compare')
        )
      ),
      // Form card
      el(
        'form',
        { className: 'card', onSubmit: handleSubmit },
        el('h2', { style: { margin: '0 0 12px', fontSize: '1rem' } }, editingBudget ? 'Edit budget (past cycles unchanged)' : 'Create budget'),
        el(
          'div',
          { className: 'filter-grid' },
          el('div', { className: 'field' }, el('label', { htmlFor: 'be-name' }, 'Name'), nameInput),
          el(
            'div',
            { className: 'field' },
            el('label', { htmlFor: 'be-mode' }, 'Mode'),
            el(
              'select',
              {
                id: 'be-mode',
                className: 'select',
                onChange: (e) => {
                  form.mode = e.target.value;
                  amountInput.placeholder = form.mode === 'daily' ? '500' : '15000';
                  updateConversionAndSuggestion();
                },
              },
              el('option', { value: 'daily', selected: form.mode === 'daily' }, 'Daily rate (scales with cycle length)'),
              el('option', { value: 'monthly', selected: form.mode === 'monthly' }, 'Fixed monthly cycle limit')
            )
          ),
          el(
            'div',
            { className: 'field' },
            el('label', { htmlFor: 'be-amount' }, 'Amount (₹)'),
            amountInput,
            conversionHint
          ),
          el(
            'div',
            { className: 'field' },
            el('label', { htmlFor: 'be-pacing' }, 'Pacing'),
            el(
              'select',
              {
                id: 'be-pacing',
                className: 'select',
                onChange: (e) => { form.pacing = e.target.value; },
              },
              el('option', { value: 'daily', selected: form.pacing === 'daily' }, 'Daily allowance & pace alerts'),
              el('option', { value: 'cycle', selected: form.pacing === 'cycle' }, 'Cycle bar only (rent, EMI, bills)')
            )
          ),
          el(
            'div',
            { className: 'field' },
            el('label', { htmlFor: 'be-rollover' }, 'Daily rollover'),
            el(
              'select',
              {
                id: 'be-rollover',
                className: 'select',
                onChange: (e) => { form.rollover = e.target.value; },
              },
              el('option', { value: 'spread', selected: form.rollover === 'spread' }, 'Spread unused/overspend across remaining days'),
              el('option', { value: 'none', selected: form.rollover === 'none' }, 'Fixed daily cap (no rollover)')
            )
          ),
          el(
            'div',
            { className: 'field' },
            el('label', { htmlFor: 'be-scope' }, 'Count spending from'),
            el(
              'select',
              {
                id: 'be-scope',
                className: 'select',
                onChange: (e) => { form.startScope = e.target.value; },
              },
              el('option', { value: 'cycle', selected: form.startScope === 'cycle' }, `Whole cycle (from ${cycle.startDate})`),
              el('option', { value: 'today', selected: form.startScope === 'today' }, `Start from today (${today})`)
            )
          )
        ),
        suggestionBox,
        el(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', minHeight: '44px', fontSize: '0.88rem' } },
          el('input', {
            type: 'checkbox',
            checked: form.carryOver,
            onChange: (e) => { form.carryOver = e.target.checked; },
          }),
          'Carry over unused positive balance into the next cycle'
        ),
        el('div', { style: { fontSize: '0.82rem', fontWeight: '600', color: 'var(--text-muted)', margin: '10px 0 6px' } }, 'Categories (one active budget per category)'),
        catRow,
        el('div', { style: { fontSize: '0.82rem', fontWeight: '600', color: 'var(--text-muted)', margin: '12px 0 6px' } }, 'Icon'),
        iconRow,
        el(
          'div',
          { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' } },
          editingBudget
            ? el('a', { href: '#budget-edit', className: 'btn btn-secondary' }, 'Cancel')
            : null,
          el('button', { type: 'submit', className: 'btn btn-primary' }, editingBudget ? 'Save changes' : 'Create budget')
        )
      ),
      // Active budgets management list
      activeBudgets.length > 0
        ? [
            el('div', { className: 'section-heading' }, el('span', null, 'Active budgets (reorder or archive)')),
            el(
              'div',
              { className: 'card' },
              activeBudgets.map((b, idx) => {
                const v = getBudgetVersionForCycle(b, cycle);
                return el(
                  'div',
                  { className: 'kv-row' },
                  el(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                    icon(b.icon),
                    el(
                      'div',
                      null,
                      el('div', { style: { fontWeight: '600' } }, b.name),
                      el(
                        'div',
                        { className: 'cycle-sub num' },
                        `${fmt(v.amount)}${v.mode === 'daily' ? '/day' : '/cycle'} · ${v.pacing}`
                      )
                    )
                  ),
                  el(
                    'div',
                    { style: { display: 'flex', gap: '2px' } },
                    el('button', { type: 'button', className: 'btn-icon', 'aria-label': `Move ${b.name} up`, disabled: idx === 0, onClick: () => moveBudget(idx, -1) }, icon('arrow_upward')),
                    el('button', { type: 'button', className: 'btn-icon', 'aria-label': `Move ${b.name} down`, disabled: idx === activeBudgets.length - 1, onClick: () => moveBudget(idx, 1) }, icon('arrow_downward')),
                    el('a', { href: `#budget-edit/${encodeURIComponent(b.id)}`, className: 'btn-icon', 'aria-label': `Edit ${b.name}` }, icon('edit')),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'btn-icon',
                        'aria-label': `Archive ${b.name}`,
                        onClick: async () => {
                          const ok = await openConfirmDialog({
                            title: `Archive "${b.name}"?`,
                            message: 'Past cycles keep their budget history. This budget will no longer apply from the current cycle onward.',
                            confirmLabel: 'Archive',
                            danger: true,
                          });
                          if (!ok) return;
                          await repo.save('budgets', { ...b, archivedFrom: cycle.startDate });
                          showToast(`Archived "${b.name}".`, {
                            onUndo: async () => {
                              await repo.save('budgets', { ...b, archivedFrom: null });
                              await ctx.rerender();
                            },
                          });
                          await ctx.rerender();
                        },
                      },
                      icon('archive')
                    )
                  )
                );
              })
            ),
          ]
        : null
    )
  );
}

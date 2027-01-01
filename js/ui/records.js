/**
 * Records screen (Section 4.5).
 * - Grouped by day with day totals
 * - Search + filters (cycle, date range, account, category, type, tag, amount)
 * - Edit, duplicate, delete with Undo toast
 * - Paginated rendering for long lists
 */

import { getCycleForDate, getRecentCycles } from '../core/cycle.js';
import { formatDisplayDate, isValidDateStr, todayStr } from '../core/dates.js';
import { formatMoney, parseMoneyInput } from '../core/money.js';
import { clear, el, icon } from './dom.js';
import { openAddRecordSheet } from './components/add-sheet.js';
import { openConfirmDialog } from './components/dialog.js';
import { showToast } from './components/toast.js';

const PAGE_SIZE = 40;

export async function renderRecordsScreen(container, ctx) {
  const { repo } = ctx;
  const [settings, accounts, categories, records] = await Promise.all([
    repo.getSettings(),
    repo.list('accounts'),
    repo.list('categories'),
    repo.list('records'),
  ]);

  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const today = todayStr();
  const currentCycle = getCycleForDate(today, settings.cycleStartDay, settings.locale);
  const recentCycles = getRecentCycles(today, settings.cycleStartDay, 6, true, settings.locale).reverse();

  const filters = {
    search: '',
    cycleId: 'all',
    dateFrom: '',
    dateTo: '',
    accountId: 'all',
    categoryId: 'all',
    type: 'all',
    tag: '',
    minAmount: '',
    maxAmount: '',
    showFilters: false,
    visibleCount: PAGE_SIZE,
  };

  const cycleOptionsMap = new Map([[currentCycle.id, currentCycle]]);
  for (const c of recentCycles) cycleOptionsMap.set(c.id, c);
  for (const r of records) {
    if (!isValidDateStr(r.date)) continue;
    const rc = getCycleForDate(r.date, settings.cycleStartDay, settings.locale);
    if (!cycleOptionsMap.has(rc.id)) cycleOptionsMap.set(rc.id, rc);
  }
  const availableCycles = [...cycleOptionsMap.values()].sort((a, b) => b.startDate.localeCompare(a.startDate));

  let selectionMode = false;
  let selectCycleId = currentCycle.id;
  const selectedIds = new Set();

  // Collect all distinct tags for datalist
  const allTags = [...new Set(records.flatMap((r) => r.tags || []))].sort();

  const listRoot = el('div');
  const filterPanel = el('div');
  const selectionBar = el('div');
  const summaryBar = el('div', { style: { fontSize: '0.84rem', color: 'var(--text-muted)', marginBottom: '10px' } });

  function getFilteredRecords() {
    const q = filters.search.trim().toLowerCase();
    const tagQ = filters.tag.trim().toLowerCase();
    const minP = parseMoneyInput(filters.minAmount);
    const maxP = parseMoneyInput(filters.maxAmount);
    const selectedCycle = filters.cycleId !== 'all'
      ? recentCycles.find((c) => c.id === filters.cycleId)
      : null;

    return records
      .filter((r) => {
        if (selectedCycle && (r.date < selectedCycle.startDate || r.date > selectedCycle.endDate)) return false;
        if (isValidDateStr(filters.dateFrom) && r.date < filters.dateFrom) return false;
        if (isValidDateStr(filters.dateTo) && r.date > filters.dateTo) return false;
        if (filters.accountId !== 'all' && r.accountId !== filters.accountId && r.toAccountId !== filters.accountId) return false;
        if (filters.categoryId !== 'all' && r.categoryId !== filters.categoryId) return false;
        if (filters.type !== 'all' && r.type !== filters.type) return false;
        if (tagQ && !(r.tags || []).some((t) => t.toLowerCase().includes(tagQ))) return false;
        if (minP !== null && r.amount < minP) return false;
        if (maxP !== null && r.amount > maxP) return false;

        if (q) {
          const catName = (categoryMap.get(r.categoryId)?.name || '').toLowerCase();
          const accName = (accountMap.get(r.accountId)?.name || '').toLowerCase();
          const toAccName = (accountMap.get(r.toAccountId)?.name || '').toLowerCase();
          const hay = `${r.payee || ''} ${r.note || ''} ${(r.tags || []).join(' ')} ${catName} ${accName} ${toAccName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      });
  }

  function renderFilterPanel() {
    clear(filterPanel);
    if (!filters.showFilters) return;

    const card = el(
      'div',
      { className: 'card', style: { marginBottom: '12px' } },
      el(
        'div',
        { className: 'filter-grid' },
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-cycle' }, 'Cycle'),
          el(
            'select',
            {
              id: 'f-cycle',
              className: 'select',
              onChange: (e) => {
                filters.cycleId = e.target.value;
                filters.visibleCount = PAGE_SIZE;
                renderList();
              },
            },
            el('option', { value: 'all', selected: filters.cycleId === 'all' }, 'All cycles'),
            recentCycles.map((c) =>
              el('option', { value: c.id, selected: filters.cycleId === c.id }, c.id === currentCycle.id ? `${c.label} (Current)` : c.label)
            )
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-type' }, 'Type'),
          el(
            'select',
            {
              id: 'f-type',
              className: 'select',
              onChange: (e) => {
                filters.type = e.target.value;
                filters.visibleCount = PAGE_SIZE;
                renderList();
              },
            },
            ['all', 'expense', 'income', 'transfer', 'refund'].map((t) =>
              el('option', { value: t, selected: filters.type === t }, t === 'all' ? 'All types' : t[0].toUpperCase() + t.slice(1))
            )
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-account' }, 'Account'),
          el(
            'select',
            {
              id: 'f-account',
              className: 'select',
              onChange: (e) => {
                filters.accountId = e.target.value;
                filters.visibleCount = PAGE_SIZE;
                renderList();
              },
            },
            el('option', { value: 'all', selected: filters.accountId === 'all' }, 'All accounts'),
            accounts.map((a) => el('option', { value: a.id, selected: filters.accountId === a.id }, a.name))
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-category' }, 'Category'),
          el(
            'select',
            {
              id: 'f-category',
              className: 'select',
              onChange: (e) => {
                filters.categoryId = e.target.value;
                filters.visibleCount = PAGE_SIZE;
                renderList();
              },
            },
            el('option', { value: 'all', selected: filters.categoryId === 'all' }, 'All categories'),
            categories.map((c) => el('option', { value: c.id, selected: filters.categoryId === c.id }, c.name))
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-from' }, 'From date'),
          el('input', {
            id: 'f-from',
            type: 'date',
            className: 'input num',
            value: filters.dateFrom,
            onChange: (e) => { filters.dateFrom = e.target.value; renderList(); },
          })
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-to' }, 'To date'),
          el('input', {
            id: 'f-to',
            type: 'date',
            className: 'input num',
            value: filters.dateTo,
            onChange: (e) => { filters.dateTo = e.target.value; renderList(); },
          })
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-tag' }, 'Tag'),
          el('input', {
            id: 'f-tag',
            type: 'text',
            className: 'input',
            list: 'records-tag-list',
            placeholder: 'Filter by tag',
            value: filters.tag,
            onInput: (e) => { filters.tag = e.target.value; renderList(); },
          }),
          el('datalist', { id: 'records-tag-list' }, allTags.map((t) => el('option', { value: t })))
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-min' }, 'Min amount (₹)'),
          el('input', {
            id: 'f-min',
            type: 'number',
            className: 'input num',
            placeholder: '0',
            value: filters.minAmount,
            onInput: (e) => { filters.minAmount = e.target.value; renderList(); },
          })
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'f-max' }, 'Max amount (₹)'),
          el('input', {
            id: 'f-max',
            type: 'number',
            className: 'input num',
            placeholder: 'Any',
            value: filters.maxAmount,
            onInput: (e) => { filters.maxAmount = e.target.value; renderList(); },
          })
        )
      ),
      el(
        'div',
        { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '10px' } },
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            onClick: () => {
              Object.assign(filters, {
                search: '',
                cycleId: 'all',
                dateFrom: '',
                dateTo: '',
                accountId: 'all',
                categoryId: 'all',
                type: 'all',
                tag: '',
                minAmount: '',
                maxAmount: '',
                visibleCount: PAGE_SIZE,
              });
              searchInput.value = '';
              renderFilterPanel();
              renderList();
            },
          },
          'Clear filters'
        )
      )
    );
    filterPanel.appendChild(card);
  }

  function renderSelectionBar() {
    clear(selectionBar);
    if (!selectionMode) return;

    const filtered = getFilteredRecords();
    const chosenCycle = availableCycles.find((c) => c.id === selectCycleId) || currentCycle;
    const cycleMatches = records.filter((r) => r.date && r.date >= chosenCycle.startDate && r.date <= chosenCycle.endDate);
    const selCount = selectedIds.size;

    const cycleSelect = el(
      'select',
      {
        className: 'select records-month-input',
        'aria-label': 'Billing cycle to select',
        onChange: (e) => {
          selectCycleId = e.target.value;
          renderSelectionBar();
        },
      },
      availableCycles.map((c) =>
        el('option', { value: c.id, selected: c.id === chosenCycle.id }, c.id === currentCycle.id ? `${c.label} (Current)` : c.label)
      )
    );

    selectionBar.appendChild(
      el(
        'div',
        { className: 'card records-select-bar' },
        el(
          'div',
          { className: 'records-select-row' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              disabled: filtered.length === 0,
              onClick: () => {
                for (const r of filtered) selectedIds.add(r.id);
                renderSelectionBar();
                renderList();
                showToast(`Selected ${selectedIds.size} record${selectedIds.size === 1 ? '' : 's'}.`);
              },
            },
            `Select all (${filtered.length})`
          ),
          el(
            'div',
            { className: 'records-month-select' },
            cycleSelect,
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                disabled: cycleMatches.length === 0,
                onClick: () => {
                  for (const r of cycleMatches) selectedIds.add(r.id);
                  renderSelectionBar();
                  renderList();
                  showToast(`Selected ${cycleMatches.length} record${cycleMatches.length === 1 ? '' : 's'} from ${chosenCycle.label}.`);
                },
              },
              `Select cycle (${cycleMatches.length})`
            )
          )
        ),
        el(
          'div',
          { className: 'records-select-row records-select-actions' },
          el('span', { className: 'cycle-sub num' }, `${selCount} selected`),
          el(
            'div',
            { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                disabled: selCount === 0,
                onClick: () => {
                  selectedIds.clear();
                  renderSelectionBar();
                  renderList();
                },
              },
              'Clear'
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger btn-sm',
                disabled: selCount === 0,
                onClick: async () => {
                  const ids = [...selectedIds];
                  const ok = await openConfirmDialog({
                    title: `Delete ${ids.length} selected record${ids.length === 1 ? '' : 's'}?`,
                    message: 'They will be removed from your ledger and budgets. You can undo right after deleting.',
                    confirmLabel: `Delete (${ids.length})`,
                    danger: true,
                  });
                  if (!ok) return;
                  for (const id of ids) {
                    await repo.softDelete('records', id);
                  }
                  selectedIds.clear();
                  selectionMode = false;
                  await ctx.rerender();
                  showToast(`Deleted ${ids.length} record${ids.length === 1 ? '' : 's'}.`, {
                    durationMs: 8000,
                    onUndo: async () => {
                      for (const id of ids) {
                        await repo.restore('records', id);
                      }
                      await ctx.rerender();
                    },
                  });
                },
              },
              icon('delete'),
              `Delete (${selCount})`
            )
          )
        )
      )
    );
  }

  function renderList() {
    clear(listRoot);
    const filtered = getFilteredRecords();

    let totalExp = 0;
    let totalInc = 0;
    for (const r of filtered) {
      if (r.type === 'expense') totalExp += r.amount;
      else if (r.type === 'refund') totalExp -= r.amount;
      else if (r.type === 'income') totalInc += r.amount;
    }

    summaryBar.textContent = `${filtered.length} record${filtered.length === 1 ? '' : 's'} · Spent ${formatMoney(totalExp, settings)} · Income ${formatMoney(totalInc, settings)}`;

    if (filtered.length === 0) {
      listRoot.appendChild(
        el(
          'div',
          { className: 'card empty-state' },
          icon('receipt_long'),
          el('div', { style: { fontWeight: '600', color: 'var(--text)' } }, 'No records match'),
          el('p', { style: { margin: '6px 0 14px' } }, 'Add your first expense or adjust the active filters.'),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary',
              onClick: () => openAddRecordSheet({ repo, onSaved: () => ctx.rerender() }),
            },
            icon('add'),
            'Add record'
          )
        )
      );
      return;
    }

    const pageItems = filtered.slice(0, filters.visibleCount);
    const groups = new Map();
    for (const r of pageItems) {
      if (!groups.has(r.date)) groups.set(r.date, []);
      groups.get(r.date).push(r);
    }

    for (const [dateStr, dayRecords] of groups.entries()) {
      let dayNetExpense = 0;
      for (const r of dayRecords) {
        if (r.type === 'expense') dayNetExpense += r.amount;
        else if (r.type === 'refund') dayNetExpense -= r.amount;
      }

      const dayLabel =
        dateStr === today
          ? `Today · ${formatDisplayDate(dateStr, settings.locale, { day: 'numeric', month: 'short' })}`
          : formatDisplayDate(dateStr, settings.locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

      const allDaySelected = selectionMode && dayRecords.length > 0 && dayRecords.every((r) => selectedIds.has(r.id));
      const rows = dayRecords.map((rec) => {
        const cat = categoryMap.get(rec.categoryId);
        const acc = accountMap.get(rec.accountId);
        const toAcc = accountMap.get(rec.toAccountId);

        const title =
          rec.type === 'transfer'
            ? `${acc?.name || 'Account'} → ${toAcc?.name || 'Account'}`
            : rec.payee || cat?.name || 'Uncategorised';

        const subParts = [];
        if (rec.type !== 'transfer' && rec.payee && cat?.name) subParts.push(cat.name);
        if (acc?.name && rec.type !== 'transfer') subParts.push(acc.name);
        if (rec.note) subParts.push(rec.note);
        if (rec.tags?.length) subParts.push(rec.tags.map((t) => `#${t}`).join(' '));

        const prefix = rec.type === 'expense' ? '-' : rec.type === 'income' || rec.type === 'refund' ? '+' : '';
        const amountText = `${prefix}${formatMoney(rec.amount, settings)}`;
        const isSelected = selectedIds.has(rec.id);

        return el(
          'div',
          {
            className: `record-row ${selectionMode ? 'is-selectable' : ''} ${isSelected ? 'is-selected' : ''}`,
            onClick: selectionMode
              ? (e) => {
                  if (e.target.closest('button, input')) return;
                  if (selectedIds.has(rec.id)) selectedIds.delete(rec.id);
                  else selectedIds.add(rec.id);
                  renderSelectionBar();
                  renderList();
                }
              : null,
          },
          selectionMode
            ? el('input', {
                type: 'checkbox',
                className: 'record-checkbox',
                checked: isSelected,
                'aria-label': `Select ${title} ${amountText}`,
                onChange: (e) => {
                  if (e.target.checked) selectedIds.add(rec.id);
                  else selectedIds.delete(rec.id);
                  renderSelectionBar();
                  renderList();
                },
              })
            : null,
          el('div', { className: 'record-icon' }, icon(rec.type === 'transfer' ? 'swap_horiz' : cat?.icon || 'receipt_long')),
          el(
            'div',
            { className: 'record-meta' },
            el('div', { className: 'record-title' }, title),
            el('div', { className: 'record-sub' }, subParts.join(' · ') || rec.type)
          ),
          el(
            'div',
            { className: 'record-right' },
            el('div', { className: `record-amount num is-${rec.type}` }, amountText),
            el(
              'div',
              { className: 'record-actions' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn-icon',
                  'aria-label': `Edit ${title}`,
                  title: 'Edit',
                  onClick: () => openAddRecordSheet({ repo, onSaved: () => ctx.rerender() }, { record: rec }),
                },
                icon('edit')
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn-icon',
                  'aria-label': `Duplicate ${title}`,
                  title: 'Duplicate',
                  onClick: () => openAddRecordSheet({ repo, onSaved: () => ctx.rerender() }, { duplicateFrom: rec }),
                },
                icon('content_copy')
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn-icon',
                  'aria-label': `Delete ${title}`,
                  title: 'Delete',
                  onClick: async () => {
                    await repo.softDelete('records', rec.id);
                    await ctx.rerender();
                    showToast(`Deleted ${formatMoney(rec.amount, settings)}`, {
                      onUndo: async () => {
                        await repo.restore('records', rec.id);
                        await ctx.rerender();
                      },
                    });
                  },
                },
                icon('delete')
              )
            )
          )
        );
      });

      listRoot.appendChild(
        el(
          'section',
          { className: 'day-group' },
          el(
            'div',
            { className: 'day-header' },
            el(
              'label',
              { className: selectionMode ? 'day-header-label' : '' },
              selectionMode
                ? el('input', {
                    type: 'checkbox',
                    className: 'record-checkbox',
                    checked: allDaySelected,
                    'aria-label': `Select all records on ${dayLabel}`,
                    onChange: (e) => {
                      for (const r of dayRecords) {
                        if (e.target.checked) selectedIds.add(r.id);
                        else selectedIds.delete(r.id);
                      }
                      renderSelectionBar();
                      renderList();
                    },
                  })
                : null,
              el('span', null, dayLabel)
            ),
            el('span', { className: 'num' }, dayNetExpense !== 0 ? formatMoney(dayNetExpense, settings) : '')
          ),
          el('div', { className: 'record-list' }, rows)
        )
      );
    }

    if (filtered.length > filters.visibleCount) {
      listRoot.appendChild(
        el(
          'div',
          { style: { textAlign: 'center', marginTop: '12px' } },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary',
              onClick: () => {
                filters.visibleCount += PAGE_SIZE;
                renderList();
              },
            },
            `Load more (${filtered.length - filters.visibleCount} remaining)`
          )
        )
      );
    }
  }

  const selectToggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      'aria-pressed': 'false',
      onClick: () => {
        selectionMode = !selectionMode;
        if (!selectionMode) selectedIds.clear();
        selectToggleBtn.setAttribute('aria-pressed', String(selectionMode));
        selectToggleBtn.textContent = selectionMode ? 'Done' : 'Select';
        renderSelectionBar();
        renderList();
      },
    },
    'Select'
  );

  const searchInput = el('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Search payee, note, category, tag…',
    'aria-label': 'Search records',
    onInput: (e) => {
      filters.search = e.target.value;
      filters.visibleCount = PAGE_SIZE;
      renderSelectionBar();
      renderList();
    },
  });

  const filterToggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary',
      'aria-expanded': 'false',
      onClick: () => {
        filters.showFilters = !filters.showFilters;
        filterToggleBtn.setAttribute('aria-expanded', String(filters.showFilters));
        renderFilterPanel();
      },
    },
    icon('tune'),
    'Filters'
  );

  clear(container);
  container.appendChild(
    el(
      'div',
      null,
      el(
        'div',
        { className: 'page-header' },
        el('h1', { className: 'page-title' }, 'Records'),
        el(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
          selectToggleBtn,
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => openAddRecordSheet({ repo, onSaved: () => ctx.rerender() }),
            },
            icon('add'),
            'Add'
          )
        )
      ),
      el(
        'div',
        { style: { display: 'flex', gap: '8px', marginBottom: '10px' } },
        searchInput,
        filterToggleBtn
      ),
      filterPanel,
      selectionBar,
      summaryBar,
      listRoot
    )
  );

  renderList();
}

/**
 * Add / Edit / Duplicate Record Bottom Sheet (Section 4.2).
 * - Amount keypad focused first
 * - Recent category chips + full searchable grid (3-tap fast entry)
 * - Account defaults to last used
 * - Date defaults to today with Yesterday shortcut
 * - Payee suggestions that auto-preselect the payee's usual category
 * - Live budget impact preview (turns red when breaking a limit; Save stays enabled)
 * - Duplicate warning (same amount, category, date)
 * - Toast with Undo after save
 */

import { previewRecordImpact } from '../../core/budget.js';
import { getCycleForDate } from '../../core/cycle.js';
import { addDays, isValidDateStr, todayStr } from '../../core/dates.js';
import { formatMoney, parseMoneyInput, toRupees } from '../../core/money.js';
import { findLikelyDuplicateRecord } from '../../data/repo.js';
import { clear, el, icon } from '../dom.js';
import { showToast } from './toast.js';

const RECORD_TYPES = [
  { id: 'expense', label: 'Expense' },
  { id: 'income', label: 'Income' },
  { id: 'transfer', label: 'Transfer' },
  { id: 'refund', label: 'Refund' },
];

/**
 * Derives up to 6 most recently used category IDs for a given record type.
 */
function getRecentCategoryIds(records, categories, recType) {
  const catType = recType === 'income' ? 'income' : 'expense';
  const validIds = new Set(
    categories.filter((c) => !c.archived && c.type === catType).map((c) => c.id)
  );
  const sorted = [...records].sort((a, b) => (b.date + (b.createdAt || '')).localeCompare(a.date + (a.createdAt || '')));
  const seen = [];
  for (const r of sorted) {
    if (r.categoryId && validIds.has(r.categoryId) && !seen.includes(r.categoryId)) {
      seen.push(r.categoryId);
      if (seen.length >= 6) break;
    }
  }
  return seen;
}

/**
 * Builds payee -> most frequent categoryId map for smart autocomplete.
 */
function buildPayeeDirectory(records) {
  const stats = new Map();
  for (const r of records) {
    const payee = (r.payee || '').trim();
    if (!payee) continue;
    const key = payee.toLowerCase();
    let entry = stats.get(key);
    if (!entry) {
      entry = { name: payee, count: 0, catCounts: new Map() };
      stats.set(key, entry);
    }
    entry.count += 1;
    if (r.categoryId) {
      entry.catCounts.set(r.categoryId, (entry.catCounts.get(r.categoryId) || 0) + 1);
    }
  }

  return [...stats.values()]
    .sort((a, b) => b.count - a.count)
    .map((entry) => {
      let topCat = null;
      let topN = 0;
      for (const [cid, n] of entry.catCounts.entries()) {
        if (n > topN) {
          topN = n;
          topCat = cid;
        }
      }
      return { name: entry.name, topCategoryId: topCat };
    });
}

/**
 * Opens the Add/Edit Record bottom sheet.
 * @param {object} ctx - { repo, onSaved }
 * @param {object} [options] - { record?, duplicateFrom?, initialType?, initialCategoryId? }
 */
export async function openAddRecordSheet(ctx, options = {}) {
  const root = document.getElementById('sheet-root');
  if (!root) return;

  const { repo } = ctx;
  const [settings, accounts, categories, records, budgets, lastUsedAccountId] = await Promise.all([
    repo.getSettings(),
    repo.list('accounts', { includeArchived: false }),
    repo.list('categories', { includeArchived: false }),
    repo.list('records'),
    repo.list('budgets'),
    repo.getMeta('lastUsedAccountId'),
  ]);

  const today = todayStr();
  const yesterday = addDays(today, -1);
  const editing = options.record || null;
  const source = editing || options.duplicateFrom || null;

  const defaultAccount =
    accounts.find((a) => a.id === (source?.accountId || lastUsedAccountId || settings.defaultAccountId))?.id ||
    accounts[0]?.id ||
    '';

  const state = {
    type: source?.type || options.initialType || 'expense',
    amountRaw: source ? String(toRupees(source.amount)) : '',
    categoryId: source?.categoryId || options.initialCategoryId || '',
    categorySearch: '',
    accountId: defaultAccount,
    toAccountId: source?.toAccountId || accounts.find((a) => a.id !== defaultAccount)?.id || defaultAccount,
    date: editing ? editing.date : today,
    payee: source?.payee || '',
    note: source?.note || '',
    tagsRaw: Array.isArray(source?.tags) ? source.tags.join(', ') : '',
    showKeypad: !editing,
    userPickedCategory: Boolean(source?.categoryId || options.initialCategoryId),
  };

  const payeeDirectory = buildPayeeDirectory(records);
  const previousFocus = document.activeElement;

  const close = () => {
    document.removeEventListener('keydown', onKeyDown);
    clear(root);
    if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const previewContainer = el('div');
  const dupContainer = el('div');
  const categorySection = el('div');
  const accountSection = el('div');
  const amountInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    className: 'amount-input',
    placeholder: '0',
    value: state.amountRaw,
    'aria-label': 'Amount',
    onInput: (e) => {
      state.amountRaw = e.target.value;
      updateLiveFeedback();
    },
  });

  function getActiveCategories() {
    const targetType = state.type === 'income' ? 'income' : 'expense';
    return categories.filter((c) => c.type === targetType);
  }

  function ensureCategoryValid() {
    if (state.type === 'transfer') {
      state.categoryId = '';
      return;
    }
    const list = getActiveCategories();
    if (!list.some((c) => c.id === state.categoryId)) {
      const recent = getRecentCategoryIds(records, categories, state.type);
      state.categoryId = recent[0] || list[0]?.id || '';
    }
  }

  function updateLiveFeedback() {
    clear(previewContainer);
    clear(dupContainer);

    const amountPaise = parseMoneyInput(state.amountRaw);
    if (!amountPaise || amountPaise <= 0 || !isValidDateStr(state.date)) return;

    // 1. Live budget preview
    if ((state.type === 'expense' || state.type === 'refund') && state.categoryId) {
      const cycle = getCycleForDate(state.date, settings.cycleStartDay, settings.locale);
      const impact = previewRecordImpact(
        budgets,
        cycle,
        records,
        {
          id: editing?.id,
          type: state.type,
          amount: amountPaise,
          categoryId: state.categoryId,
          date: state.date,
        },
        today,
        settings
      );

      if (impact) {
        const after = impact.after;
        const leftCycleFmt = formatMoney(after.leftThisCycle, { currency: settings.currency, locale: settings.locale });
        let msg;
        if (after.pacing === 'daily' && after.leftToday !== null) {
          const leftTodayFmt = formatMoney(after.leftToday, { currency: settings.currency, locale: settings.locale });
          msg = `After this (${impact.budgetName}): ${leftTodayFmt} left today, ${leftCycleFmt} left this cycle`;
        } else {
          msg = `After this (${impact.budgetName}): ${leftCycleFmt} left this cycle`;
        }
        const tone = impact.breaksLimit ? 'is-danger' : after.status === 'NEAR' || after.status === 'AHEAD_OF_PACE' ? 'is-warn' : '';
        previewContainer.appendChild(
          el(
            'div',
            { className: `preview-bar ${tone}`, role: 'status' },
            icon(impact.breaksLimit ? 'warning' : 'check_circle'),
            el('span', { className: 'num' }, msg)
          )
        );
      }
    }

    // 2. Duplicate warning (same amount, category, date)
    const dup = findLikelyDuplicateRecord(
      {
        id: editing?.id,
        type: state.type,
        amount: amountPaise,
        categoryId: state.type === 'transfer' ? null : state.categoryId,
        date: state.date,
      },
      records
    );
    if (dup) {
      dupContainer.appendChild(
        el(
          'div',
          { className: 'preview-bar is-warn', role: 'alert' },
          icon('content_copy'),
          el('span', null, `Possible duplicate: a ${formatMoney(dup.amount, settings)} entry already exists on ${dup.date}.`)
        )
      );
    }
  }

  function renderCategories() {
    clear(categorySection);
    if (state.type === 'transfer') return;

    ensureCategoryValid();
    const activeCats = getActiveCategories();
    const recentIds = getRecentCategoryIds(records, categories, state.type);
    const recentCats = recentIds.map((id) => activeCats.find((c) => c.id === id)).filter(Boolean);

    if (recentCats.length > 0) {
      categorySection.appendChild(
        el(
          'div',
          { style: { marginBottom: '8px' } },
          el('div', { style: { fontSize: '0.76rem', color: 'var(--text-muted)', marginBottom: '6px', fontWeight: '600' } }, 'Recent categories'),
          el(
            'div',
            { className: 'chip-row' },
            recentCats.map((cat) =>
              el(
                'button',
                {
                  type: 'button',
                  className: `chip ${state.categoryId === cat.id ? 'is-selected' : ''}`,
                  onClick: () => {
                    state.categoryId = cat.id;
                    state.userPickedCategory = true;
                    renderCategories();
                    updateLiveFeedback();
                  },
                },
                icon(cat.icon),
                el('span', null, cat.name)
              )
            )
          )
        )
      );
    }

    const searchInput = el('input', {
      type: 'search',
      className: 'input',
      placeholder: 'Search categories…',
      value: state.categorySearch,
      'aria-label': 'Search categories',
      style: { marginBottom: '8px' },
      onInput: (e) => {
        state.categorySearch = e.target.value;
        renderGrid();
      },
    });

    const gridWrap = el('div', { className: 'category-grid' });

    function renderGrid() {
      clear(gridWrap);
      const q = state.categorySearch.trim().toLowerCase();
      const filtered = q
        ? activeCats.filter((c) => c.name.toLowerCase().includes(q))
        : activeCats;

      for (const cat of filtered) {
        gridWrap.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `cat-tile ${state.categoryId === cat.id ? 'is-selected' : ''}`,
              onClick: () => {
                state.categoryId = cat.id;
                state.userPickedCategory = true;
                renderCategories();
                updateLiveFeedback();
              },
            },
            icon(cat.icon),
            el('span', null, cat.name)
          )
        );
      }
    }

    renderGrid();
    categorySection.appendChild(searchInput);
    categorySection.appendChild(gridWrap);
  }

  function renderAccounts() {
    clear(accountSection);
    const fromSelect = el(
      'select',
      {
        className: 'select',
        id: 'add-account-select',
        onChange: (e) => {
          state.accountId = e.target.value;
        },
      },
      accounts.map((a) => el('option', { value: a.id, selected: a.id === state.accountId }, `${a.name} (${a.type})`))
    );

    const row = el(
      'div',
      { className: 'filter-grid', style: { marginTop: '10px' } },
      el('div', { className: 'field' }, el('label', { htmlFor: 'add-account-select' }, state.type === 'transfer' ? 'From account' : 'Account'), fromSelect)
    );

    if (state.type === 'transfer') {
      const toSelect = el(
        'select',
        {
          className: 'select',
          id: 'add-to-account-select',
          onChange: (e) => {
            state.toAccountId = e.target.value;
          },
        },
        accounts.map((a) => el('option', { value: a.id, selected: a.id === state.toAccountId }, `${a.name} (${a.type})`))
      );
      row.appendChild(
        el('div', { className: 'field' }, el('label', { htmlFor: 'add-to-account-select' }, 'To account'), toSelect)
      );
    }

    accountSection.appendChild(row);
  }

  function handleKeypadPress(key) {
    if (key === 'BACK') {
      state.amountRaw = state.amountRaw.slice(0, -1);
    } else if (key === 'CLR') {
      state.amountRaw = '';
    } else if (key === '.') {
      if (!state.amountRaw.includes('.')) {
        state.amountRaw = (state.amountRaw || '0') + '.';
      }
    } else {
      // Limit to 2 decimal places
      const dotIdx = state.amountRaw.indexOf('.');
      if (dotIdx >= 0 && state.amountRaw.length - dotIdx > 2) return;
      state.amountRaw += key;
    }
    amountInput.value = state.amountRaw;
    updateLiveFeedback();
  }

  async function handleSave(e) {
    if (e) e.preventDefault();
    const amountPaise = parseMoneyInput(state.amountRaw);
    if (!amountPaise || amountPaise <= 0) {
      showToast('Enter a valid amount greater than zero.');
      amountInput.focus();
      return;
    }
    if (!isValidDateStr(state.date)) {
      showToast('Enter a valid date.');
      return;
    }
    if (state.type === 'transfer' && state.accountId === state.toAccountId) {
      showToast('Choose two different accounts for a transfer.');
      return;
    }

    const tags = state.tagsRaw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const payload = {
      ...(editing ? { id: editing.id } : {}),
      type: state.type,
      amount: amountPaise,
      accountId: state.accountId,
      toAccountId: state.type === 'transfer' ? state.toAccountId : null,
      categoryId: state.type === 'transfer' ? null : state.categoryId,
      date: state.date,
      payee: state.payee.trim(),
      note: state.note.trim(),
      tags,
      plannedId: editing?.plannedId || null,
    };

    const previousSnapshot = editing ? { ...editing } : null;
    const saved = await repo.save('records', payload);
    await repo.setMeta('lastUsedAccountId', state.accountId);
    close();

    if (typeof ctx.onSaved === 'function') {
      await ctx.onSaved(saved);
    }

    const amtLabel = formatMoney(saved.amount, settings);
    showToast(editing ? `Updated ${amtLabel}` : `Saved ${amtLabel}`, {
      onUndo: async () => {
        if (previousSnapshot) {
          await repo.save('records', previousSnapshot);
        } else {
          await repo.softDelete('records', saved.id);
        }
        if (typeof ctx.onSaved === 'function') {
          await ctx.onSaved(null);
        }
      },
    });
  }

  // Build segmented type bar
  const typeBar = el('div', { className: 'segmented', role: 'tablist', 'aria-label': 'Record type' });
  function renderTypeBar() {
    clear(typeBar);
    for (const t of RECORD_TYPES) {
      typeBar.appendChild(
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(state.type === t.id),
            className: `segmented-btn ${state.type === t.id ? 'is-active' : ''}`,
            onClick: () => {
              state.type = t.id;
              renderTypeBar();
              renderCategories();
              renderAccounts();
              updateLiveFeedback();
            },
          },
          t.label
        )
      );
    }
  }
  renderTypeBar();

  // Keypad
  const keypadKeys = ['1', '2', '3', 'BACK', '4', '5', '6', 'CLR', '7', '8', '9', '.', '0', '00', 'SAVE'];
  const keypadEl = el(
    'div',
    { className: 'keypad', 'aria-label': 'Amount keypad' },
    keypadKeys.map((k) => {
      if (k === 'SAVE') {
        return el(
          'button',
          {
            type: 'button',
            className: 'keypad-key is-accent',
            style: { gridColumn: 'span 2' },
            onClick: handleSave,
          },
          editing ? 'Update' : 'Save'
        );
      }
      return el(
        'button',
        {
          type: 'button',
          className: 'keypad-key',
          'aria-label': k === 'BACK' ? 'Backspace' : k === 'CLR' ? 'Clear amount' : k,
          onClick: () => handleKeypadPress(k),
        },
        k === 'BACK' ? icon('backspace') : k
      );
    })
  );

  // Date & quick shortcuts
  const dateInput = el('input', {
    type: 'date',
    id: 'add-date-input',
    className: 'input num',
    value: state.date,
    onChange: (e) => {
      state.date = e.target.value;
      updateDatePills();
      updateLiveFeedback();
    },
  });

  const todayPill = el('button', {
    type: 'button',
    className: 'chip',
    onClick: () => {
      state.date = today;
      dateInput.value = today;
      updateDatePills();
      updateLiveFeedback();
    },
  }, 'Today');

  const yesterdayPill = el('button', {
    type: 'button',
    className: 'chip',
    onClick: () => {
      state.date = yesterday;
      dateInput.value = yesterday;
      updateDatePills();
      updateLiveFeedback();
    },
  }, 'Yesterday');

  function updateDatePills() {
    todayPill.classList.toggle('is-selected', state.date === today);
    yesterdayPill.classList.toggle('is-selected', state.date === yesterday);
  }
  updateDatePills();

  // Payee input with datalist + smart category preselection
  const payeeListId = 'mh-payee-suggestions';
  const payeeDatalist = el(
    'datalist',
    { id: payeeListId },
    payeeDirectory.slice(0, 40).map((p) => el('option', { value: p.name }))
  );

  const payeeInput = el('input', {
    type: 'text',
    id: 'add-payee-input',
    className: 'input',
    list: payeeListId,
    placeholder: 'e.g. Swiggy, Metro, Reliance Fresh',
    value: state.payee,
    onInput: (e) => {
      state.payee = e.target.value;
      const match = payeeDirectory.find((p) => p.name.toLowerCase() === state.payee.trim().toLowerCase());
      if (match?.topCategoryId && !state.userPickedCategory && state.type !== 'transfer') {
        const activeCats = getActiveCategories();
        if (activeCats.some((c) => c.id === match.topCategoryId)) {
          state.categoryId = match.topCategoryId;
          renderCategories();
          updateLiveFeedback();
        }
      }
    },
  });

  const noteInput = el('input', {
    type: 'text',
    id: 'add-note-input',
    className: 'input',
    placeholder: 'Optional note',
    value: state.note,
    onInput: (e) => { state.note = e.target.value; },
  });

  const tagsInput = el('input', {
    type: 'text',
    id: 'add-tags-input',
    className: 'input',
    placeholder: 'Comma-separated tags (optional)',
    value: state.tagsRaw,
    onInput: (e) => { state.tagsRaw = e.target.value; },
  });

  renderCategories();
  renderAccounts();
  updateLiveFeedback();

  const sheetForm = el(
    'form',
    { onSubmit: handleSave },
    typeBar,
    el(
      'div',
      { className: 'amount-display-wrap' },
      el('span', { className: 'amount-currency' }, settings.currency === 'INR' ? '₹' : settings.currency),
      amountInput
    ),
    previewContainer,
    dupContainer,
    keypadEl,
    categorySection,
    accountSection,
    el(
      'div',
      { className: 'filter-grid', style: { marginTop: '10px' } },
      el(
        'div',
        { className: 'field' },
        el('label', { htmlFor: 'add-date-input' }, 'Date'),
        dateInput,
        el('div', { className: 'chip-row', style: { marginTop: '4px' } }, todayPill, yesterdayPill)
      ),
      el(
        'div',
        { className: 'field' },
        el('label', { htmlFor: 'add-payee-input' }, 'Payee'),
        payeeInput,
        payeeDatalist
      )
    ),
    el(
      'div',
      { className: 'filter-grid', style: { marginTop: '10px' } },
      el('div', { className: 'field' }, el('label', { htmlFor: 'add-note-input' }, 'Note'), noteInput),
      el('div', { className: 'field' }, el('label', { htmlFor: 'add-tags-input' }, 'Tags'), tagsInput)
    ),
    el(
      'div',
      { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' } },
      el('button', { type: 'button', className: 'btn btn-secondary', onClick: close }, 'Cancel'),
      el('button', { type: 'submit', className: 'btn btn-primary' }, editing ? 'Update record' : 'Save record')
    )
  );

  const backdrop = el(
    'div',
    {
      className: 'sheet-backdrop',
      onClick: (e) => {
        if (e.target === backdrop) close();
      },
    },
    el(
      'div',
      {
        className: 'sheet',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'add-sheet-title',
      },
      el(
        'div',
        { className: 'sheet-header' },
        el(
          'h2',
          { id: 'add-sheet-title', className: 'sheet-title' },
          editing ? 'Edit record' : options.duplicateFrom ? 'Duplicate record' : 'Add record'
        ),
        el(
          'button',
          { type: 'button', className: 'btn-icon', 'aria-label': 'Close', onClick: close },
          icon('close')
        )
      ),
      sheetForm
    )
  );

  clear(root);
  root.appendChild(backdrop);
  amountInput.focus();
}

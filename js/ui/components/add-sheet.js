/**
 * Add / Edit / Duplicate Record screen.
 * - Mobile (< 720px): fixed full-screen view (100dvh, zero scroll, height-adaptive paged category grid)
 * - Desktop (>= 720px): centered modal dialog with full form, recent chips, and Cancel / Save footer
 * - Amount keypad, payee-to-category autocomplete, live budget preview, duplicate warning, Undo toast
 */

import { previewRecordImpact } from '../../core/budget.js';
import { getCycleForDate } from '../../core/cycle.js';
import { addDays, isValidDateStr, todayStr } from '../../core/dates.js';
import { formatMoney, parseMoneyInput, toRupees } from '../../core/money.js';
import { findLikelyDuplicateRecord, sortCategories } from '../../data/repo.js';
import { clear, el, icon } from '../dom.js';
import { showToast } from './toast.js';

const RECORD_TYPES = [
  { id: 'expense', label: 'Expense' },
  { id: 'income', label: 'Income' },
  { id: 'transfer', label: 'Transfer' },
  { id: 'refund', label: 'Refund' },
];

const MOBILE_COLS = 4;
const MOBILE_GRID_GAP = 6;
const MOBILE_TARGET_ROW_H = 60;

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
 * Opens the Add/Edit Record screen (full-screen fixed on mobile, modal sheet on desktop).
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

  const mobileMql = window.matchMedia('(max-width: 719px)');
  let isMobile = mobileMql.matches;

  const state = {
    type: source?.type || options.initialType || 'expense',
    amountRaw: source ? String(toRupees(source.amount)) : '',
    categoryId: source?.categoryId || options.initialCategoryId || '',
    categorySearch: '',
    categoryPage: 0,
    mobileRows: 3,
    showDetails: false,
    accountId: defaultAccount,
    toAccountId: source?.toAccountId || accounts.find((a) => a.id !== defaultAccount)?.id || defaultAccount,
    date: editing ? editing.date : today,
    payee: source?.payee || '',
    note: source?.note || '',
    tagsRaw: Array.isArray(source?.tags) ? source.tags.join(', ') : '',
    userPickedCategory: Boolean(source?.categoryId || options.initialCategoryId),
  };

  const payeeDirectory = buildPayeeDirectory(records);
  const previousFocus = document.activeElement;
  let resizeObserver = null;
  let sheetEl = null;

  const onMediaChange = () => {
    isMobile = mobileMql.matches;
    syncMobileViewClasses();
    renderCategories();
    if (isMobile) {
      requestAnimationFrame(measureMobileGrid);
    }
  };

  const onWindowResize = () => {
    if (isMobile) measureMobileGrid();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  const close = () => {
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onWindowResize);
    if (typeof mobileMql.removeEventListener === 'function') {
      mobileMql.removeEventListener('change', onMediaChange);
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    document.body.classList.remove('has-fullscreen-sheet');
    clear(root);
    if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
    }
  };

  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onWindowResize);
  if (typeof mobileMql.addEventListener === 'function') {
    mobileMql.addEventListener('change', onMediaChange);
  }
  document.body.classList.add('has-fullscreen-sheet');

  const previewContainer = el('div', { className: 'add-feedback-slot' });
  const dupContainer = el('div', { className: 'add-feedback-slot' });
  const recentSection = el('div', { className: 'add-recent-desktop' });
  const categoryPane = el('div', { className: 'add-cat-pane' });
  const detailsPane = el('div', { className: 'add-details-pane' });
  const mobileMetaBar = el('div', { className: 'add-meta-bar' });
  const desktopAccountSection = el('div', { className: 'add-desktop-only' });
  const desktopDatePayee = el('div', { className: 'add-desktop-only' });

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

  function hasDetailsValues() {
    return Boolean(state.payee.trim() || state.tagsRaw.trim());
  }

  function getActiveCategories() {
    const targetType = state.type === 'income' ? 'income' : 'expense';
    return sortCategories(categories.filter((c) => c.type === targetType));
  }

  function getOrderedCategories() {
    const activeCats = getActiveCategories();
    const recentIds = getRecentCategoryIds(records, categories, state.type);
    const recentSet = new Set(recentIds);
    const recentOrdered = recentIds
      .map((id) => activeCats.find((c) => c.id === id))
      .filter(Boolean);
    const rest = activeCats.filter((c) => !recentSet.has(c.id));
    return [...recentOrdered, ...rest];
  }

  function getFilteredCategories() {
    const ordered = getOrderedCategories();
    const q = state.categorySearch.trim().toLowerCase();
    return q ? ordered.filter((c) => c.name.toLowerCase().includes(q)) : ordered;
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

  function syncCategoryPageToSelection() {
    if (!isMobile || state.type === 'transfer') return;
    const filtered = getFilteredCategories();
    const pageSize = Math.max(MOBILE_COLS, state.mobileRows * MOBILE_COLS);
    const idx = filtered.findIndex((c) => c.id === state.categoryId);
    if (idx >= 0) {
      state.categoryPage = Math.floor(idx / pageSize);
    } else {
      state.categoryPage = 0;
    }
  }

  function syncMobileViewClasses() {
    if (!sheetEl) return;
    const showDetailsMode = state.type === 'transfer' || state.showDetails;
    sheetEl.classList.toggle('is-details-mode', showDetailsMode);
    sheetEl.classList.toggle('is-transfer-mode', state.type === 'transfer');
    const dot = mobileMetaBar.querySelector('.add-details-dot');
    if (dot) dot.hidden = !hasDetailsValues();
  }

  function updateLiveFeedback() {
    clear(previewContainer);
    clear(dupContainer);

    const amountPaise = parseMoneyInput(state.amountRaw);
    if (!amountPaise || amountPaise <= 0 || !isValidDateStr(state.date)) return;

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
        const msg =
          after.pacing === 'daily' && after.leftToday !== null
            ? `After this (${impact.budgetName}): ${formatMoney(after.leftToday, { currency: settings.currency, locale: settings.locale })} left today · ${leftCycleFmt} cycle`
            : `After this (${impact.budgetName}): ${leftCycleFmt} left this cycle`;
        const tone = impact.breaksLimit ? 'is-danger' : after.status === 'NEAR' || after.status === 'AHEAD_OF_PACE' ? 'is-warn' : '';
        previewContainer.appendChild(
          el(
            'div',
            { className: `preview-bar add-preview-bar ${tone}`, role: 'status' },
            icon(impact.breaksLimit ? 'warning' : 'check_circle'),
            el('span', { className: 'num add-preview-text' }, msg)
          )
        );
      }
    }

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
          { className: 'preview-bar add-preview-bar is-warn', role: 'alert' },
          icon('content_copy'),
          el('span', { className: 'add-preview-text' }, `Possible duplicate on ${dup.date} (${formatMoney(dup.amount, settings)})`)
        )
      );
    }
  }

  // Shared category toolbar + grid nodes so typing in search never loses input focus
  const catSearchInput = el('input', {
    type: 'search',
    className: 'input add-cat-search',
    placeholder: 'Search categories…',
    value: state.categorySearch,
    'aria-label': 'Search categories',
    onInput: (e) => {
      state.categorySearch = e.target.value;
      state.categoryPage = 0;
      renderCategoryGrid();
    },
  });

  const pagerLabel = el('span', { className: 'add-pager-label num' });
  const prevPageBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn-icon add-pager-btn',
      'aria-label': 'Previous categories page',
      onClick: () => {
        if (state.categoryPage > 0) {
          state.categoryPage -= 1;
          renderCategoryGrid();
        }
      },
    },
    icon('chevron_left')
  );
  const nextPageBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn-icon add-pager-btn',
      'aria-label': 'Next categories page',
      onClick: () => {
        state.categoryPage += 1;
        renderCategoryGrid();
      },
    },
    icon('chevron_right')
  );
  const pagerWrap = el('div', { className: 'add-cat-pager' }, prevPageBtn, pagerLabel, nextPageBtn);
  const gridWrap = el('div', { className: 'category-grid add-cat-grid' });

  function renderCategoryGrid() {
    clear(gridWrap);
    const filtered = getFilteredCategories();

    if (!isMobile) {
      pagerWrap.hidden = true;
      gridWrap.style.gridTemplateRows = '';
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
                renderRecentChips();
                renderCategoryGrid();
                updateLiveFeedback();
              },
            },
            icon(cat.icon),
            el('span', { className: 'cat-tile-label' }, cat.name)
          )
        );
      }
      return;
    }

    const rows = Math.max(1, state.mobileRows);
    const pageSize = rows * MOBILE_COLS;
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (state.categoryPage >= totalPages) state.categoryPage = totalPages - 1;
    if (state.categoryPage < 0) state.categoryPage = 0;

    const start = state.categoryPage * pageSize;
    const visible = filtered.slice(start, start + pageSize);
    gridWrap.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;

    pagerWrap.hidden = totalPages <= 1;
    pagerLabel.textContent = `${state.categoryPage + 1}/${totalPages}`;
    prevPageBtn.disabled = state.categoryPage <= 0;
    nextPageBtn.disabled = state.categoryPage >= totalPages - 1;

    if (visible.length === 0) {
      gridWrap.style.gridTemplateRows = '';
      gridWrap.appendChild(
        el('div', { className: 'add-cat-empty' }, 'No matching categories.')
      );
      return;
    }

    for (const cat of visible) {
      gridWrap.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `cat-tile ${state.categoryId === cat.id ? 'is-selected' : ''}`,
            onClick: () => {
              state.categoryId = cat.id;
              state.userPickedCategory = true;
              renderRecentChips();
              renderCategoryGrid();
              updateLiveFeedback();
            },
          },
          icon(cat.icon),
          el('span', { className: 'cat-tile-label' }, cat.name)
        )
      );
    }
  }

  function measureMobileGrid() {
    if (!isMobile || state.type === 'transfer' || state.showDetails) return;
    if (!gridWrap.isConnected) return;
    const availH = gridWrap.clientHeight;
    if (availH < 44) return;
    const nextRows = Math.max(1, Math.min(5, Math.floor((availH + MOBILE_GRID_GAP) / (MOBILE_TARGET_ROW_H + MOBILE_GRID_GAP))));
    if (nextRows !== state.mobileRows) {
      state.mobileRows = nextRows;
      syncCategoryPageToSelection();
      renderCategoryGrid();
    }
  }

  function renderRecentChips() {
    clear(recentSection);
    if (state.type === 'transfer') return;
    const activeCats = getActiveCategories();
    const recentIds = getRecentCategoryIds(records, categories, state.type);
    const recentCats = recentIds.map((id) => activeCats.find((c) => c.id === id)).filter(Boolean);
    if (recentCats.length === 0) return;

    recentSection.appendChild(
      el(
        'div',
        { style: { marginBottom: '8px' } },
        el('div', { className: 'add-recent-label' }, 'Recent categories'),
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
                  renderRecentChips();
                  renderCategoryGrid();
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

  function renderCategories() {
    if (state.type === 'transfer') {
      categoryPane.hidden = true;
      recentSection.hidden = true;
      return;
    }
    categoryPane.hidden = false;
    recentSection.hidden = false;
    ensureCategoryValid();
    renderRecentChips();
    renderCategoryGrid();
  }

  function makeAccountSelect(id, selectedId, onChange) {
    return el(
      'select',
      { className: 'select', id, onChange },
      accounts.map((a) => el('option', { value: a.id, selected: a.id === selectedId }, `${a.name} (${a.type})`))
    );
  }

  function renderAccounts() {
    clear(desktopAccountSection);
    clear(mobileMetaBar);

    const fromSelectDesktop = makeAccountSelect('add-account-select', state.accountId, (e) => {
      state.accountId = e.target.value;
      renderMobileMeta();
    });
    const row = el(
      'div',
      { className: 'filter-grid', style: { marginTop: '10px' } },
      el('div', { className: 'field' }, el('label', { htmlFor: 'add-account-select' }, state.type === 'transfer' ? 'From account' : 'Account'), fromSelectDesktop)
    );
    if (state.type === 'transfer') {
      const toSelectDesktop = makeAccountSelect('add-to-account-select', state.toAccountId, (e) => {
        state.toAccountId = e.target.value;
        renderMobileMeta();
      });
      row.appendChild(
        el('div', { className: 'field' }, el('label', { htmlFor: 'add-to-account-select' }, 'To account'), toSelectDesktop)
      );
    }
    desktopAccountSection.appendChild(row);
    renderMobileMeta();
  }

  // Date controls (shared mobile & desktop via synchronized values)
  const mobileDateInput = el('input', {
    type: 'date',
    className: 'input num add-meta-date',
    value: state.date,
    'aria-label': 'Date',
    onChange: (e) => {
      state.date = e.target.value;
      dateInput.value = state.date;
      updateDatePills();
      updateLiveFeedback();
    },
  });

  const dateInput = el('input', {
    type: 'date',
    id: 'add-date-input',
    className: 'input num',
    value: state.date,
    onChange: (e) => {
      state.date = e.target.value;
      mobileDateInput.value = state.date;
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
      mobileDateInput.value = today;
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
      mobileDateInput.value = yesterday;
      updateDatePills();
      updateLiveFeedback();
    },
  }, 'Yesterday');

  function updateDatePills() {
    todayPill.classList.toggle('is-selected', state.date === today);
    yesterdayPill.classList.toggle('is-selected', state.date === yesterday);
  }
  updateDatePills();

  function renderMobileMeta() {
    clear(mobileMetaBar);
    const mobileFrom = el(
      'select',
      {
        className: 'select add-meta-select',
        'aria-label': state.type === 'transfer' ? 'From account' : 'Account',
        onChange: (e) => {
          state.accountId = e.target.value;
          const desktopSel = desktopAccountSection.querySelector('#add-account-select');
          if (desktopSel) desktopSel.value = state.accountId;
        },
      },
      accounts.map((a) => el('option', { value: a.id, selected: a.id === state.accountId }, a.name))
    );

    mobileMetaBar.classList.toggle('is-transfer', state.type === 'transfer');
    mobileMetaBar.appendChild(mobileFrom);

    if (state.type === 'transfer') {
      const mobileTo = el(
        'select',
        {
          className: 'select add-meta-select',
          'aria-label': 'To account',
          onChange: (e) => {
            state.toAccountId = e.target.value;
            const desktopTo = desktopAccountSection.querySelector('#add-to-account-select');
            if (desktopTo) desktopTo.value = state.toAccountId;
          },
        },
        accounts.map((a) => el('option', { value: a.id, selected: a.id === state.toAccountId }, `→ ${a.name}`))
      );
      mobileMetaBar.appendChild(mobileTo);
      mobileMetaBar.appendChild(mobileDateInput);
    } else {
      mobileMetaBar.appendChild(mobileDateInput);
      const toggleBtn = el(
        'button',
        {
          type: 'button',
          className: `btn btn-secondary add-details-btn ${state.showDetails ? 'is-active' : ''}`,
          'aria-pressed': String(state.showDetails),
          onClick: () => {
            state.showDetails = !state.showDetails;
            syncMobileViewClasses();
            renderMobileMeta();
            if (!state.showDetails) {
              requestAnimationFrame(measureMobileGrid);
            }
          },
        },
        icon(state.showDetails ? 'grid_view' : 'tune'),
        el('span', null, state.showDetails ? 'Cats' : 'Details'),
        el('span', { className: 'status-dot is-ok add-details-dot', hidden: !hasDetailsValues(), 'aria-hidden': 'true' })
      );
      mobileMetaBar.appendChild(toggleBtn);
    }
  }

  // Payee input with datalist + smart category preselection
  const payeeListId = 'unspent-payee-suggestions';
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
          syncCategoryPageToSelection();
          renderRecentChips();
          renderCategoryGrid();
          updateLiveFeedback();
        }
      }
      syncMobileViewClasses();
    },
  });

  const noteInput = el('input', {
    type: 'text',
    id: 'add-note-input',
    className: 'input add-front-note-input',
    placeholder: 'Add note (optional)',
    'aria-label': 'Note',
    value: state.note,
    onInput: (e) => {
      state.note = e.target.value;
      syncMobileViewClasses();
    },
  });

  const frontNoteWrap = el(
    'div',
    { className: 'add-front-note' },
    icon('edit_note', 'add-front-note-icon'),
    noteInput
  );

  const tagsInput = el('input', {
    type: 'text',
    id: 'add-tags-input',
    className: 'input',
    placeholder: 'Comma-separated tags (optional)',
    value: state.tagsRaw,
    onInput: (e) => {
      state.tagsRaw = e.target.value;
      syncMobileViewClasses();
    },
  });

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
      if (!isMobile) amountInput.focus();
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

  // Segmented type bar
  const typeBar = el('div', { className: 'segmented add-type-bar', role: 'tablist', 'aria-label': 'Record type' });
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
              if (state.type === 'transfer') state.showDetails = false;
              state.categoryPage = 0;
              renderTypeBar();
              renderCategories();
              renderAccounts();
              syncMobileViewClasses();
              updateLiveFeedback();
              if (isMobile) requestAnimationFrame(measureMobileGrid);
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
    { className: 'keypad add-keypad', 'aria-label': 'Amount keypad' },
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

  // Assemble category pane & details pane
  categoryPane.appendChild(el('div', { className: 'add-cat-toolbar' }, catSearchInput, pagerWrap));
  categoryPane.appendChild(gridWrap);

  detailsPane.appendChild(
    el(
      'div',
      { className: 'add-details-grid' },
      el(
        'div',
        { className: 'field add-date-desktop-wrap' },
        el('label', { htmlFor: 'add-date-input' }, 'Date'),
        dateInput,
        el('div', { className: 'chip-row add-date-pills' }, todayPill, yesterdayPill)
      ),
      el(
        'div',
        { className: 'field add-date-mobile-pills' },
        el('label', null, 'Quick date'),
        el('div', { className: 'chip-row' },
          el('button', {
            type: 'button',
            className: `chip ${state.date === today ? 'is-selected' : ''}`,
            onClick: () => {
              state.date = today;
              dateInput.value = today;
              mobileDateInput.value = today;
              updateDatePills();
              updateLiveFeedback();
              renderMobileQuickDates();
            },
          }, 'Today'),
          el('button', {
            type: 'button',
            className: `chip ${state.date === yesterday ? 'is-selected' : ''}`,
            onClick: () => {
              state.date = yesterday;
              dateInput.value = yesterday;
              mobileDateInput.value = yesterday;
              updateDatePills();
              updateLiveFeedback();
              renderMobileQuickDates();
            },
          }, 'Yesterday')
        )
      ),
      el(
        'div',
        { className: 'field' },
        el('label', { htmlFor: 'add-payee-input' }, 'Payee'),
        payeeInput,
        payeeDatalist
      ),
      el('div', { className: 'field' }, el('label', { htmlFor: 'add-tags-input' }, 'Tags'), tagsInput)
    )
  );

  const mobileQuickDatesWrap = detailsPane.querySelector('.add-date-mobile-pills .chip-row');
  function renderMobileQuickDates() {
    if (!mobileQuickDatesWrap) return;
    const btns = mobileQuickDatesWrap.querySelectorAll('.chip');
    if (btns[0]) btns[0].classList.toggle('is-selected', state.date === today);
    if (btns[1]) btns[1].classList.toggle('is-selected', state.date === yesterday);
  }

  const middleZone = el('div', { className: 'add-middle' }, recentSection, categoryPane, desktopAccountSection, detailsPane);

  const sheetForm = el(
    'form',
    { className: 'add-form', onSubmit: handleSave },
    typeBar,
    el(
      'div',
      { className: 'amount-display-wrap add-amount-wrap' },
      el('span', { className: 'amount-currency' }, settings.currency === 'INR' ? '₹' : settings.currency),
      amountInput
    ),
    previewContainer,
    dupContainer,
    mobileMetaBar,
    frontNoteWrap,
    middleZone,
    keypadEl,
    el(
      'div',
      { className: 'add-desktop-footer' },
      el('button', { type: 'button', className: 'btn btn-secondary', onClick: close }, 'Cancel'),
      el('button', { type: 'submit', className: 'btn btn-primary' }, editing ? 'Update record' : 'Save record')
    )
  );

  sheetEl = el(
    'div',
    {
      className: 'sheet is-fullscreen',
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
  );

  // Hide built-in keypad while typing text fields on mobile so keyboard doesn't crush the viewport
  const textFocusTargets = [catSearchInput, payeeInput, noteInput, tagsInput];
  for (const inp of textFocusTargets) {
    inp.addEventListener('focus', () => {
      if (isMobile) sheetEl.classList.add('is-typing');
    });
    inp.addEventListener('blur', () => {
      setTimeout(() => {
        if (!textFocusTargets.includes(document.activeElement)) {
          sheetEl.classList.remove('is-typing');
          if (isMobile) requestAnimationFrame(measureMobileGrid);
        }
      }, 120);
    });
  }

  const backdrop = el(
    'div',
    {
      className: 'sheet-backdrop is-fullscreen',
      onClick: (e) => {
        if (e.target === backdrop && !isMobile) close();
      },
    },
    sheetEl
  );

  renderCategories();
  renderAccounts();
  syncMobileViewClasses();
  updateLiveFeedback();

  clear(root);
  root.appendChild(backdrop);

  if (isMobile) {
    requestAnimationFrame(() => {
      measureMobileGrid();
      syncCategoryPageToSelection();
      renderCategoryGrid();
    });
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => measureMobileGrid());
      resizeObserver.observe(middleZone);
    }
  } else {
    amountInput.focus();
  }
}

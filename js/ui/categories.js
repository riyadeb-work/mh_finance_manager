/**
 * Categories management screen: add, edit, archive, sort, and arrange order.
 * Supports both touch/keyboard Up & Down buttons and drag-and-drop handles.
 */

import { forceDeleteCategory, sortCategories } from '../data/repo.js';
import { clear, el, icon } from './dom.js';
import { openConfirmDialog } from './components/dialog.js';
import { showToast } from './components/toast.js';

const ICONS = [
  'restaurant', 'shopping_cart', 'directions_car', 'receipt_long', 'home',
  'medical_services', 'school', 'shopping_bag', 'movie', 'flight',
  'subscriptions', 'spa', 'redeem', 'trending_up', 'savings',
  'payments', 'work', 'account_balance', 'card_giftcard', 'add_card',
  'more_horiz', 'label',
];

const GROUP_RANK = { needs: 0, wants: 1, savings: 2, income: 3 };

function compareByPreset(a, b, preset) {
  switch (preset) {
    case 'name_asc':
      return String(a.name || '').localeCompare(String(b.name || ''));
    case 'name_desc':
      return String(b.name || '').localeCompare(String(a.name || ''));
    case 'group': {
      const ga = GROUP_RANK[a.group] ?? 9;
      const gb = GROUP_RANK[b.group] ?? 9;
      if (ga !== gb) return ga - gb;
      return String(a.name || '').localeCompare(String(b.name || ''));
    }
    case 'type': {
      if (a.type !== b.type) return a.type === 'expense' ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''));
    }
    default:
      return 0;
  }
}

export async function renderCategoriesScreen(container, ctx) {
  const { repo } = ctx;
  const [rawCategories, records] = await Promise.all([
    repo.list('categories'),
    repo.list('records'),
  ]);
  let categories = sortCategories(rawCategories);

  const countRecordsForCat = (catId) => records.filter((r) => r.categoryId === catId).length;

  function promptReassignAndDelete(cat, usedCount, replacements) {
    return new Promise((resolve) => {
      const root = document.getElementById('dialog-root');
      if (!root) {
        resolve({ confirmed: false, reassignToId: null });
        return;
      }

      let chosen = replacements[0]?.id || '';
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
          finish({ confirmed: false, reassignToId: null });
        }
      };
      document.addEventListener('keydown', onKeyDown);

      const selectEl = el(
        'select',
        {
          id: 'del-cat-reassign',
          className: 'select',
          onChange: (e) => { chosen = e.target.value; },
        },
        replacements.map((r) => el('option', { value: r.id, selected: chosen === r.id }, r.name)),
        el('option', { value: '', selected: chosen === '' }, 'Leave uncategorised')
      );

      const backdrop = el(
        'div',
        {
          className: 'sheet-backdrop',
          onClick: (e) => {
            if (e.target === backdrop) finish({ confirmed: false, reassignToId: null });
          },
        },
        el(
          'div',
          {
            className: 'sheet',
            role: 'alertdialog',
            'aria-modal': 'true',
            'aria-labelledby': 'del-cat-title',
          },
          el('div', { className: 'sheet-header' }, el('h2', { id: 'del-cat-title', className: 'sheet-title' }, `Delete "${cat.name}"?`)),
          el(
            'p',
            { style: { margin: '0 0 12px', color: 'var(--text-muted)' } },
            `${usedCount} record${usedCount === 1 ? '' : 's'} currently use this category. Choose where to move them before deleting.`
          ),
          el('div', { className: 'field', style: { marginBottom: '14px' } }, el('label', { htmlFor: 'del-cat-reassign' }, 'Reassign records to'), selectEl),
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
            el('button', { type: 'button', className: 'btn btn-secondary', onClick: () => finish({ confirmed: false, reassignToId: null }) }, 'Cancel'),
            el('button', { type: 'button', className: 'btn btn-danger', onClick: () => finish({ confirmed: true, reassignToId: chosen || null }) }, 'Delete category')
          )
        )
      );

      root.appendChild(backdrop);
      selectEl.focus();
    });
  }

  async function handleDeleteCategory(cat) {
    const usedCount = countRecordsForCat(cat.id);
    let reassignToId = null;

    if (usedCount === 0) {
      const ok = await openConfirmDialog({
        title: `Delete "${cat.name}"?`,
        message: 'This category is not used by any active records and will be deleted.',
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
    } else {
      const replacements = sortCategories(
        categories.filter((c) => !c.archived && c.id !== cat.id && c.type === cat.type)
      );
      const result = await promptReassignAndDelete(cat, usedCount, replacements);
      if (!result.confirmed) return;
      reassignToId = result.reassignToId;
    }

    const res = await forceDeleteCategory(repo, cat.id, { reassignToId });
    if (!res) return;
    showToast(
      res.reassignedRecordsCount > 0
        ? `Deleted "${cat.name}" (moved ${res.reassignedRecordsCount} record${res.reassignedRecordsCount === 1 ? '' : 's'}).`
        : `Deleted "${cat.name}".`,
      {
        durationMs: 8000,
        onUndo: async () => {
          await repo.restore('categories', cat.id);
          if (res.previousRecords.length > 0) {
            await repo.saveMany('records', res.previousRecords);
          }
          if (res.previousPlanned.length > 0) {
            await repo.saveMany('planned', res.previousPlanned);
          }
          if (res.previousBudgets.length > 0) {
            await repo.saveMany('budgets', res.previousBudgets);
          }
          await ctx.rerender();
        },
      }
    );
    await ctx.rerender();
  }

  let editingId = null;
  let filterType = 'all';
  let sortPreset = 'name_asc';
  let dragId = null;
  const form = { name: '', type: 'expense', group: 'wants', icon: 'label', color: '#0f766e' };

  async function persistActiveOrder(orderedActive) {
    const updated = orderedActive.map((cat, idx) => ({ ...cat, sortOrder: idx }));
    await repo.saveMany('categories', updated);
    const updatedMap = new Map(updated.map((c) => [c.id, c]));
    categories = sortCategories(categories.map((c) => updatedMap.get(c.id) || c));
  }

  async function moveRelative(activeList, sourceId, targetId) {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const next = [...activeList];
    const fromIdx = next.findIndex((c) => c.id === sourceId);
    const toIdx = next.findIndex((c) => c.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    await persistActiveOrder(next);
    showToast(`Moved "${moved.name}".`);
    render();
  }

  function render() {
    const activeAll = sortCategories(categories.filter((c) => !c.archived));
    const visibleActive = filterType === 'all'
      ? activeAll
      : activeAll.filter((c) => c.type === filterType);
    const archived = categories.filter((c) => c.archived);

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
            el('h1', { className: 'page-title' }, 'Categories')
          )
        ),
        // Add / Edit form
        el(
          'form',
          {
            className: 'card',
            style: { marginBottom: '12px' },
            onSubmit: async (e) => {
              e.preventDefault();
              if (!form.name.trim()) {
                showToast('Enter a category name.');
                return;
              }
              const existing = editingId ? categories.find((c) => c.id === editingId) : null;
              await repo.save('categories', {
                ...(existing || {}),
                name: form.name.trim(),
                type: form.type,
                group: form.type === 'income' ? 'income' : form.group,
                icon: form.icon,
                color: form.color,
                archived: existing?.archived || false,
                sortOrder: existing && Number.isFinite(existing.sortOrder) ? existing.sortOrder : activeAll.length,
              });
              showToast(editingId ? 'Category updated.' : 'Category added.');
              editingId = null;
              await ctx.rerender();
            },
          },
          el('h2', { style: { margin: '0 0 10px', fontSize: '0.96rem' } }, editingId ? 'Edit category' : 'Add category'),
          el(
            'div',
            { className: 'filter-grid' },
            el('div', { className: 'field' }, el('label', null, 'Name'), el('input', { type: 'text', className: 'input', value: form.name, onInput: (e) => { form.name = e.target.value; } })),
            el(
              'div',
              { className: 'field' },
              el('label', null, 'Type'),
              el('select', { className: 'select', onChange: (e) => { form.type = e.target.value; if (form.type === 'income') form.group = 'income'; render(); } }, [
                el('option', { value: 'expense', selected: form.type === 'expense' }, 'Expense'),
                el('option', { value: 'income', selected: form.type === 'income' }, 'Income'),
              ])
            ),
            form.type === 'expense'
              ? el(
                  'div',
                  { className: 'field' },
                  el('label', null, '50/30/20 group'),
                  el('select', { className: 'select', onChange: (e) => { form.group = e.target.value; } }, [
                    el('option', { value: 'needs', selected: form.group === 'needs' }, 'Needs'),
                    el('option', { value: 'wants', selected: form.group === 'wants' }, 'Wants'),
                    el('option', { value: 'savings', selected: form.group === 'savings' }, 'Savings'),
                  ])
                )
              : null,
            el(
              'div',
              { className: 'field' },
              el('label', null, 'Icon'),
              el('select', { className: 'select', onChange: (e) => { form.icon = e.target.value; } }, ICONS.map((ic) => el('option', { value: ic, selected: form.icon === ic }, ic)))
            )
          ),
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '10px' } },
            editingId ? el('button', { type: 'button', className: 'btn btn-secondary', onClick: () => { editingId = null; render(); } }, 'Cancel') : null,
            el('button', { type: 'submit', className: 'btn btn-primary' }, editingId ? 'Update' : 'Add category')
          )
        ),
        // Sort & Filter toolbar
        el(
          'div',
          { className: 'card cat-toolbar-card' },
          el(
            'div',
            { className: 'segmented', role: 'tablist', 'aria-label': 'Filter categories by type' },
            [
              { id: 'all', label: `All (${activeAll.length})` },
              { id: 'expense', label: 'Expense' },
              { id: 'income', label: 'Income' },
            ].map((tab) =>
              el(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': String(filterType === tab.id),
                  className: `segmented-btn ${filterType === tab.id ? 'is-active' : ''}`,
                  onClick: () => {
                    filterType = tab.id;
                    render();
                  },
                },
                tab.label
              )
            )
          ),
          el(
            'div',
            { className: 'cat-sort-row' },
            el(
              'select',
              {
                className: 'select',
                'aria-label': 'Sort preset',
                onChange: (e) => { sortPreset = e.target.value; },
              },
              [
                { id: 'name_asc', label: 'Sort: Name (A–Z)' },
                { id: 'name_desc', label: 'Sort: Name (Z–A)' },
                { id: 'group', label: 'Sort: 50/30/20 group' },
                { id: 'type', label: 'Sort: Type (Expense first)' },
              ].map((p) => el('option', { value: p.id, selected: sortPreset === p.id }, p.label))
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                onClick: async () => {
                  const sorted = [...activeAll].sort((a, b) => compareByPreset(a, b, sortPreset));
                  await persistActiveOrder(sorted);
                  showToast('Category order updated.');
                  render();
                },
              },
              icon('sort'),
              'Apply sort'
            )
          ),
          el('div', { className: 'cycle-sub' }, 'Drag the handle or use ↑ / ↓ buttons to arrange order. Your order syncs across screens and devices.')
        ),
        // Active category list
        el(
          'div',
          { className: 'card' },
          visibleActive.map((cat, idx) => {
            const prevVisible = idx > 0 ? visibleActive[idx - 1] : null;
            const nextVisible = idx < visibleActive.length - 1 ? visibleActive[idx + 1] : null;

            const rowEl = el(
              'div',
              {
                className: 'kv-row cat-arrange-row',
                draggable: true,
                onDragstart: (e) => {
                  dragId = cat.id;
                  rowEl.classList.add('is-dragging');
                  if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', cat.id);
                  }
                },
                onDragend: () => {
                  dragId = null;
                  rowEl.classList.remove('is-dragging');
                  for (const elNode of container.querySelectorAll('.is-drop-target')) {
                    elNode.classList.remove('is-drop-target');
                  }
                },
                onDragover: (e) => {
                  e.preventDefault();
                  if (dragId && dragId !== cat.id) rowEl.classList.add('is-drop-target');
                },
                onDragleave: () => {
                  rowEl.classList.remove('is-drop-target');
                },
                onDrop: async (e) => {
                  e.preventDefault();
                  rowEl.classList.remove('is-drop-target');
                  const sourceId = dragId || e.dataTransfer?.getData('text/plain');
                  dragId = null;
                  await moveRelative(activeAll, sourceId, cat.id);
                },
              },
              el(
                'div',
                { className: 'cat-row-main' },
                el('span', { className: 'cat-drag-handle', title: 'Drag to reorder', 'aria-hidden': 'true' }, icon('drag_indicator')),
                icon(cat.icon),
                el(
                  'div',
                  { style: { minWidth: '0' } },
                  el('div', { className: 'home-row-title' }, cat.name),
                  el('div', { className: 'cycle-sub' }, `${cat.type} · ${cat.group}`)
                )
              ),
              el(
                'div',
                { className: 'cat-row-controls' },
                el('button', {
                  type: 'button',
                  className: 'btn-icon',
                  disabled: !prevVisible,
                  'aria-label': `Move ${cat.name} up`,
                  title: 'Move up',
                  onClick: () => prevVisible && moveRelative(activeAll, cat.id, prevVisible.id),
                }, icon('arrow_upward')),
                el('button', {
                  type: 'button',
                  className: 'btn-icon',
                  disabled: !nextVisible,
                  'aria-label': `Move ${cat.name} down`,
                  title: 'Move down',
                  onClick: () => nextVisible && moveRelative(activeAll, cat.id, nextVisible.id),
                }, icon('arrow_downward')),
                el('button', {
                  type: 'button',
                  className: 'btn-icon',
                  'aria-label': `Edit ${cat.name}`,
                  title: 'Edit',
                  onClick: () => {
                    editingId = cat.id;
                    Object.assign(form, { name: cat.name, type: cat.type, group: cat.group, icon: cat.icon, color: cat.color });
                    render();
                  },
                }, icon('edit')),
                el('button', {
                  type: 'button',
                  className: 'btn-icon',
                  'aria-label': `Archive ${cat.name}`,
                  title: 'Archive',
                  onClick: async () => {
                    await repo.save('categories', { ...cat, archived: true });
                    showToast(`Archived ${cat.name}.`, {
                      onUndo: async () => { await repo.save('categories', { ...cat, archived: false }); await ctx.rerender(); },
                    });
                    await ctx.rerender();
                  },
                }, icon('archive')),
                el('button', {
                  type: 'button',
                  className: 'btn-icon',
                  style: { color: 'var(--danger)' },
                  'aria-label': `Delete ${cat.name}`,
                  title: 'Delete',
                  onClick: () => handleDeleteCategory(cat),
                }, icon('delete'))
              )
            );
            return rowEl;
          })
        ),
        archived.length > 0
          ? el(
              'details',
              { className: 'card details-box', style: { marginTop: '12px' } },
              el('summary', null, `Archived categories (${archived.length})`),
              archived.map((cat) =>
                el(
                  'div',
                  { className: 'kv-row' },
                  el('span', null, cat.name),
                  el(
                    'div',
                    { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
                    el('button', {
                      type: 'button',
                      className: 'btn btn-secondary btn-sm',
                      onClick: async () => {
                        await repo.save('categories', { ...cat, archived: false });
                        await ctx.rerender();
                      },
                    }, 'Unarchive'),
                    el('button', {
                      type: 'button',
                      className: 'btn btn-danger-soft btn-sm',
                      'aria-label': `Delete ${cat.name}`,
                      onClick: () => handleDeleteCategory(cat),
                    }, icon('delete'), 'Delete')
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

/**
 * Categories management screen (Section 4.6): add, edit, archive.
 */

import { clear, el, icon } from './dom.js';
import { showToast } from './components/toast.js';

const ICONS = ['restaurant', 'shopping_cart', 'directions_car', 'receipt_long', 'home', 'medical_services', 'school', 'shopping_bag', 'movie', 'flight', 'subscriptions', 'spa', 'redeem', 'trending_up', 'savings', 'payments', 'work', 'label'];

export async function renderCategoriesScreen(container, ctx) {
  const { repo } = ctx;
  const categories = await repo.list('categories');

  let editingId = null;
  const form = { name: '', type: 'expense', group: 'wants', icon: 'label', color: '#0f766e' };

  function render() {
    const active = categories.filter((c) => !c.archived);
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
        el(
          'div',
          { className: 'card' },
          active.map((cat) =>
            el(
              'div',
              { className: 'kv-row' },
              el(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                icon(cat.icon),
                el(
                  'div',
                  null,
                  el('div', { style: { fontWeight: '600' } }, cat.name),
                  el('div', { className: 'cycle-sub' }, `${cat.type} · ${cat.group}`)
                )
              ),
              el(
                'div',
                { style: { display: 'flex', gap: '2px' } },
                el('button', {
                  type: 'button',
                  className: 'btn-icon',
                  'aria-label': `Edit ${cat.name}`,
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
                  onClick: async () => {
                    await repo.save('categories', { ...cat, archived: true });
                    showToast(`Archived ${cat.name}.`, {
                      onUndo: async () => { await repo.save('categories', { ...cat, archived: false }); await ctx.rerender(); },
                    });
                    await ctx.rerender();
                  },
                }, icon('archive'))
              )
            )
          )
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
                  el('button', {
                    type: 'button',
                    className: 'btn btn-secondary btn-sm',
                    onClick: async () => {
                      await repo.save('categories', { ...cat, archived: false });
                      await ctx.rerender();
                    },
                  }, 'Unarchive')
                )
              )
            )
          : null
      )
    );
  }

  render();
}

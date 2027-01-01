/**
 * Home screen (Section 4.1) — the warning screen, readable in 3 seconds at 360px.
 * Top to bottom:
 *   a) Cycle label, date range, day i of N, previous/next
 *   b) Hero 'Today': spent of allowance, large left-today figure, bar (daily-paced totals)
 *   c) Alert strip: over or ahead-of-pace budgets, worst first, plain sentences (hidden if none)
 *   d) This cycle: total spent of total limit, bar with expected marker, forecast
 *   e) Budgeted categories: cards sorted by severity then user order
 *   f) Not budgeted: other expense categories with spending this cycle + 'Set limit'; unused collapsed
 *   g) Upcoming bills (next 7 days), accounts and balances, recent records
 *   Empty-budget state: setup card with 3-cycle median suggestions instead of b–e
 */

import {
  BUDGET_STATUS,
  evaluateAllBudgets,
  suggestBudgetLimit,
} from '../core/budget.js';
import { getCycleByOffset, getCycleDayPosition, getCycleForDate } from '../core/cycle.js';
import { addDays, compareDates, formatDisplayDate, todayStr } from '../core/dates.js';
import { formatMoney } from '../core/money.js';
import { computeAccountBalance } from '../data/repo.js';
import { navigate } from '../router.js';
import { clear, el, icon, renderStatusChip, statusMeta } from './dom.js';
import { openAddRecordSheet } from './components/add-sheet.js';

let selectedCycleOffset = 0;

function formatAlertSentence(item, settings) {
  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale, symbol: false });
  if (item.status === BUDGET_STATUS.OVER_CYCLE) {
    return `${item.name} is ${fmt(item.overCycleBy)} over cycle limit.`;
  }
  if (item.status === BUDGET_STATUS.OVER_TODAY) {
    const base = `${item.name} is ${fmt(item.overTodayBy)} over today.`;
    if (item.tomorrowAllowance !== null) {
      return `${base} Tomorrow drops to ${fmt(item.tomorrowAllowance)}.`;
    }
    return base;
  }
  if (item.status === BUDGET_STATUS.AHEAD_OF_PACE) {
    const forecastPart = item.forecast !== null ? ` On pace for ${fmt(item.forecast)} vs ${fmt(item.limit)}.` : '';
    return `${item.name} is ahead of pace.${forecastPart}`;
  }
  return '';
}

function updateAppBadge(alertCount) {
  if (typeof navigator === 'undefined') return;
  try {
    if (alertCount > 0 && typeof navigator.setAppBadge === 'function') {
      navigator.setAppBadge(alertCount);
    } else if (alertCount === 0 && typeof navigator.clearAppBadge === 'function') {
      navigator.clearAppBadge();
    }
  } catch {
    // Ignore unsupported badge environments
  }
}

export async function renderHomeScreen(container, ctx) {
  const { repo } = ctx;
  const [settings, budgets, records, categories, accounts, planned] = await Promise.all([
    repo.getSettings(),
    repo.list('budgets'),
    repo.list('records'),
    repo.list('categories'),
    repo.list('accounts', { includeArchived: false }),
    repo.list('planned'),
  ]);

  const today = todayStr();
  const baseCycle = getCycleForDate(today, settings.cycleStartDay, settings.locale);
  const cycle = selectedCycleOffset === 0
    ? baseCycle
    : getCycleByOffset(baseCycle, selectedCycleOffset, settings.locale);

  const dayPos = getCycleDayPosition(cycle, today);
  const summary = evaluateAllBudgets(budgets, cycle, records, today, settings);

  if (selectedCycleOffset === 0) {
    updateAppBadge(summary.alerts.length);
  }

  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });
  const fmtPlain = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale, symbol: false });

  // a) Cycle selector bar
  const cycleHeader = el(
    'div',
    { className: 'cycle-bar' },
    el(
      'button',
      {
        type: 'button',
        className: 'btn-icon',
        'aria-label': 'Previous cycle',
        onClick: () => {
          selectedCycleOffset -= 1;
          ctx.rerender();
        },
      },
      icon('chevron_left')
    ),
    el(
      'div',
      { className: 'cycle-bar-center' },
      el('div', { className: 'cycle-label' }, cycle.label),
      el(
        'div',
        { className: 'cycle-sub num' },
        `${cycle.rangeLabel} · Day ${dayPos} of ${cycle.days}`
      )
    ),
    el(
      'div',
      { style: { display: 'flex', alignItems: 'center' } },
      selectedCycleOffset !== 0
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              onClick: () => {
                selectedCycleOffset = 0;
                ctx.rerender();
              },
            },
            'Today'
          )
        : null,
      el(
        'button',
        {
          type: 'button',
          className: 'btn-icon',
          'aria-label': 'Next cycle',
          onClick: () => {
            selectedCycleOffset += 1;
            ctx.rerender();
          },
        },
        icon('chevron_right')
      )
    )
  );

  const blocks = [cycleHeader];

  if (summary.items.length === 0) {
    // Empty-budget setup card with 3-cycle median suggestions
    const expenseCats = categories.filter((c) => c.type === 'expense' && !c.archived);
    const suggestions = expenseCats
      .map((cat) => ({
        cat,
        median: suggestBudgetLimit([cat.id], records, today, settings.cycleStartDay),
      }))
      .filter((s) => s.median > 0)
      .sort((a, b) => b.median - a.median)
      .slice(0, 4);

    blocks.push(
      el(
        'section',
        { className: 'hero-card' },
        el('div', { className: 'hero-eyebrow' }, 'Daily budget control'),
        el('h1', { className: 'page-title', style: { margin: '6px 0 8px' } }, 'Set your first budget'),
        el(
          'p',
          { style: { margin: '0 0 14px', color: 'var(--text-muted)', fontSize: '0.9rem' } },
          'Add a daily or monthly budget to see how much you can safely spend today and catch overspending early.'
        ),
        suggestions.length > 0
          ? el(
              'div',
              { style: { marginBottom: '12px' } },
              el('div', { style: { fontSize: '0.8rem', fontWeight: '600', color: 'var(--text-muted)', marginBottom: '6px' } }, 'Suggested from your last 3 full cycles:'),
              suggestions.map((s) =>
                el(
                  'div',
                  { className: 'kv-row' },
                  el('span', null, s.cat.name),
                  el(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                    el('span', { className: 'num', style: { fontWeight: '600' } }, `${fmt(s.median)}/cycle`),
                    el(
                      'a',
                      { href: `#budget-edit?categoryId=${encodeURIComponent(s.cat.id)}`, className: 'btn btn-secondary btn-sm' },
                      'Use'
                    )
                  )
                )
              )
            )
          : null,
        el(
          'a',
          { href: '#budget-edit', className: 'btn btn-primary' },
          icon('add'),
          'Create budget'
        )
      )
    );
  } else {
    // b) Hero 'Today'
    const hero = summary.heroToday;
    const heroMeta = statusMeta(hero.status);
    const heroPct = hero.allowance > 0
      ? Math.min(100, Math.max(0, Math.round((hero.spentToday * 100) / hero.allowance)))
      : hero.spentToday > 0
        ? 100
        : 0;

    blocks.push(
      el(
        'section',
        { className: 'hero-card', 'aria-label': "Today's budget" },
        el(
          'div',
          { className: 'hero-top' },
          el('span', { className: 'hero-eyebrow' }, 'Today'),
          hero.hasDailyBudgets && hero.state === 'current' ? renderStatusChip(hero.status) : null
        ),
        hero.hasDailyBudgets && hero.state === 'current'
          ? [
              el(
                'div',
                { className: `hero-figure num is-${heroMeta.tone}` },
                hero.leftToday >= 0
                  ? `${fmt(hero.leftToday)} left`
                  : `${fmt(Math.abs(hero.leftToday))} over`
              ),
              el(
                'div',
                { className: 'hero-sub num' },
                `${fmtPlain(hero.spentToday)} of ${fmtPlain(hero.allowance)} spent today`
              ),
              el(
                'div',
                { className: 'progress-track', role: 'progressbar', 'aria-valuenow': String(heroPct), 'aria-valuemin': '0', 'aria-valuemax': '100' },
                el('div', { className: `progress-fill is-${heroMeta.tone}`, style: { width: `${heroPct}%` } })
              ),
            ]
          : el(
              'div',
              { className: 'hero-sub', style: { marginTop: '8px', marginBottom: '0' } },
              hero.hasDailyBudgets
                ? `Viewing ${hero.state} cycle — switch back to Today for live daily allowance.`
                : 'No daily-paced budgets active in this cycle.'
            )
      )
    );

    // c) Alert strip (hidden when none)
    if (summary.alerts.length > 0) {
      blocks.push(
        el(
          'section',
          { className: 'alert-strip', 'aria-label': 'Budget alerts' },
          summary.alerts.map((item) => {
            const tone = statusMeta(item.status).tone;
            return el(
              'a',
              {
                href: `#budget/${encodeURIComponent(item.budgetId)}`,
                className: `alert-item ${tone === 'warn' ? 'is-warn' : ''}`,
              },
              icon(tone === 'warn' ? 'trending_up' : 'warning'),
              el('span', { className: 'num' }, formatAlertSentence(item, settings))
            );
          })
        )
      );
    }

    // d) This cycle summary
    const cs = summary.cycleSummary;
    const csMeta = statusMeta(cs.status);
    const csPct = cs.limit > 0
      ? Math.min(100, Math.max(0, Math.round((cs.totalSpent * 100) / cs.limit)))
      : cs.totalSpent > 0
        ? 100
        : 0;
    const expectedPct = cs.N > 0 ? Math.min(100, Math.max(0, Math.round((cs.i * 100) / cs.N))) : 0;

    blocks.push(
      el(
        'section',
        { className: 'card', 'aria-label': 'Cycle progress' },
        el(
          'div',
          { className: 'hero-top', style: { marginBottom: '6px' } },
          el('span', { className: 'hero-eyebrow' }, 'This cycle'),
          renderStatusChip(cs.status)
        ),
        el(
          'div',
          { className: 'budget-card-meta' },
          el('strong', { className: 'num', style: { color: 'var(--text)', fontSize: '0.98rem' } }, `${fmt(cs.totalSpent)} of ${fmt(cs.limit)}`),
          el(
            'span',
            { className: 'num' },
            cs.leftThisCycle >= 0 ? `${fmt(cs.leftThisCycle)} left` : `${fmt(Math.abs(cs.leftThisCycle))} over`
          )
        ),
        el(
          'div',
          { className: 'progress-track', style: { marginBottom: '8px' } },
          el('div', { className: `progress-fill is-${csMeta.tone}`, style: { width: `${csPct}%` } }),
          cs.i > 0 && cs.i <= cs.N
            ? el('div', {
                className: 'progress-marker',
                style: { left: `${expectedPct}%` },
                title: `Expected by day ${cs.i}: ${fmt(cs.expected)}`,
              })
            : null
        ),
        cs.forecast !== null
          ? el(
              'div',
              { className: 'cycle-sub num' },
              `Projected cycle spend: ${fmt(cs.forecast)} (expected by today: ${fmt(cs.expected)})`
            )
          : el(
              'div',
              { className: 'cycle-sub num' },
              `Expected by day ${cs.i}: ${fmt(cs.expected)}`
            )
      )
    );

    // e) Budgeted categories
    blocks.push(
      el(
        'div',
        { className: 'section-heading' },
        el('span', null, 'Budgets'),
        el('a', { href: '#budget-edit', style: { textTransform: 'none', fontWeight: '600' } }, 'Manage')
      ),
      el(
        'div',
        null,
        summary.items.map((item) => {
          const meta = statusMeta(item.status);
          const pct = Math.min(100, Math.max(0, item.cyclePct));
          return el(
            'a',
            { href: `#budget/${encodeURIComponent(item.budgetId)}`, className: 'budget-card' },
            el(
              'div',
              { className: 'budget-card-head' },
              el('span', { className: 'budget-card-name' }, icon(item.icon), el('span', null, item.name)),
              renderStatusChip(item.status)
            ),
            item.pacing === 'daily' && item.allowance !== null
              ? el(
                  'div',
                  { className: 'budget-card-meta num' },
                  el('span', null, `Today: ${fmtPlain(item.spentToday)} / ${fmtPlain(item.allowance)}`),
                  el(
                    'span',
                    { style: { fontWeight: '600', color: item.leftToday < 0 ? 'var(--danger)' : 'var(--text)' } },
                    item.leftToday >= 0 ? `${fmt(item.leftToday)} left` : `${fmt(Math.abs(item.leftToday))} over`
                  )
                )
              : el(
                  'div',
                  { className: 'budget-card-meta' },
                  el('span', null, 'Cycle-paced budget')
                ),
            el(
              'div',
              { className: 'progress-track', style: { marginBottom: '6px' } },
              el('div', { className: `progress-fill is-${meta.tone}`, style: { width: `${pct}%` } })
            ),
            el(
              'div',
              { className: 'budget-card-meta num', style: { marginBottom: '0' } },
              el('span', null, `${fmt(item.totalSpent)} / ${fmt(item.limit)}`),
              el(
                'span',
                null,
                item.leftThisCycle >= 0 ? `${fmt(item.leftThisCycle)} left this cycle` : `${fmt(Math.abs(item.leftThisCycle))} over cycle`
              )
            )
          );
        })
      )
    );
  }

  // f) Not budgeted categories with spending this cycle + collapsed unused categories
  const cycleRecords = records.filter(
    (r) => compareDates(r.date, cycle.startDate) >= 0 && compareDates(r.date, cycle.endDate) <= 0
  );
  const spendByCat = new Map();
  let totalCycleExpense = 0;
  for (const r of cycleRecords) {
    if (r.type !== 'expense' && r.type !== 'refund') continue;
    const signed = r.type === 'expense' ? r.amount : -r.amount;
    totalCycleExpense += signed;
    if (r.categoryId) {
      spendByCat.set(r.categoryId, (spendByCat.get(r.categoryId) || 0) + signed);
    }
  }

  const unbudgetedExpenseCats = categories.filter(
    (c) => c.type === 'expense' && !c.archived && !summary.budgetedCategoryIds.has(c.id)
  );
  const unbudgetedActive = unbudgetedExpenseCats
    .map((cat) => ({ cat, spent: spendByCat.get(cat.id) || 0 }))
    .filter((x) => x.spent > 0)
    .sort((a, b) => b.spent - a.spent);
  const unbudgetedUnused = unbudgetedExpenseCats.filter((cat) => (spendByCat.get(cat.id) || 0) <= 0);

  if (unbudgetedActive.length > 0 || unbudgetedUnused.length > 0) {
    const unbudgetedCard = el('div', { className: 'card' });
    if (unbudgetedActive.length === 0) {
      unbudgetedCard.appendChild(
        el('div', { style: { fontSize: '0.86rem', color: 'var(--text-muted)' } }, 'No unbudgeted spending in this cycle.')
      );
    } else {
      for (const { cat, spent } of unbudgetedActive) {
        const share = totalCycleExpense > 0 ? Math.round((spent * 100) / totalCycleExpense) : 0;
        unbudgetedCard.appendChild(
          el(
            'div',
            { className: 'kv-row' },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0' } },
              icon(cat.icon),
              el(
                'div',
                null,
                el('div', { style: { fontWeight: '600', fontSize: '0.9rem' } }, cat.name),
                el('div', { className: 'cycle-sub num' }, `${fmt(spent)} · ${share}% of spend`)
              )
            ),
            el(
              'a',
              { href: `#budget-edit?categoryId=${encodeURIComponent(cat.id)}`, className: 'btn btn-secondary btn-sm' },
              'Set limit'
            )
          )
        );
      }
    }

    if (unbudgetedUnused.length > 0) {
      unbudgetedCard.appendChild(
        el(
          'details',
          { className: 'details-box', style: { marginTop: '6px' } },
          el('summary', null, `Unused categories (${unbudgetedUnused.length})`),
          el(
            'div',
            { className: 'chip-row', style: { paddingTop: '6px' } },
            unbudgetedUnused.map((cat) =>
              el(
                'a',
                { href: `#budget-edit?categoryId=${encodeURIComponent(cat.id)}`, className: 'chip' },
                icon(cat.icon),
                el('span', null, cat.name)
              )
            )
          )
        )
      );
    }

    blocks.push(
      el('div', { className: 'section-heading' }, el('span', null, 'Not budgeted')),
      unbudgetedCard
    );
  }

  // g) Upcoming bills (next 7 days), accounts & balances, recent records
  const in7Days = addDays(today, 7);
  const upcomingBills = planned
    .filter((p) => p.status !== 'paid' && compareDates(p.dueDate, in7Days) <= 0)
    .sort((a, b) => compareDates(a.dueDate, b.dueDate));

  if (upcomingBills.length > 0) {
    blocks.push(
      el(
        'div',
        { className: 'section-heading' },
        el('span', null, 'Upcoming bills (next 7 days)'),
        el('a', { href: '#plan', style: { textTransform: 'none' } }, 'View all')
      ),
      el(
        'div',
        { className: 'card' },
        upcomingBills.map((bill) =>
          el(
            'div',
            { className: 'kv-row' },
            el(
              'div',
              null,
              el('div', { style: { fontWeight: '600', fontSize: '0.9rem' } }, bill.title),
              el(
                'div',
                { className: 'cycle-sub num' },
                `Due ${formatDisplayDate(bill.dueDate, settings.locale, { day: 'numeric', month: 'short' })}`
              )
            ),
            el('strong', { className: 'num' }, fmt(bill.amount))
          )
        )
      )
    );
  }

  // Accounts & balances
  blocks.push(
    el(
      'div',
      { className: 'section-heading' },
      el('span', null, 'Accounts'),
      el('a', { href: '#accounts', style: { textTransform: 'none' } }, 'Manage')
    ),
    el(
      'div',
      { className: 'card' },
      accounts.map((acc) => {
        const bal = computeAccountBalance(acc, records);
        return el(
          'div',
          { className: 'kv-row' },
          el(
            'div',
            null,
            el('div', { style: { fontWeight: '600', fontSize: '0.9rem' } }, acc.name),
            el('div', { className: 'cycle-sub' }, acc.type)
          ),
          el('strong', { className: 'num' }, fmt(bal))
        );
      })
    )
  );

  // Recent records (up to 5)
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const recent = [...records]
    .sort((a, b) => (b.date + (b.createdAt || '')).localeCompare(a.date + (a.createdAt || '')))
    .slice(0, 5);

  blocks.push(
    el(
      'div',
      { className: 'section-heading' },
      el('span', null, 'Recent records'),
      el('a', { href: '#records', style: { textTransform: 'none' } }, 'All records')
    ),
    recent.length === 0
      ? el(
          'div',
          { className: 'card', style: { fontSize: '0.88rem', color: 'var(--text-muted)' } },
          'No records yet. Tap + to add your first expense.'
        )
      : el(
          'div',
          { className: 'record-list' },
          recent.map((rec) => {
            const cat = catMap.get(rec.categoryId);
            const prefix = rec.type === 'expense' ? '-' : rec.type === 'income' || rec.type === 'refund' ? '+' : '';
            return el(
              'div',
              {
                className: 'record-row',
                style: { cursor: 'pointer' },
                onClick: () => openAddRecordSheet({ repo, onSaved: () => ctx.rerender() }, { record: rec }),
              },
              el('div', { className: 'record-icon' }, icon(rec.type === 'transfer' ? 'swap_horiz' : cat?.icon || 'receipt_long')),
              el(
                'div',
                { className: 'record-meta' },
                el('div', { className: 'record-title' }, rec.payee || cat?.name || rec.type),
                el('div', { className: 'record-sub num' }, rec.date)
              ),
              el('div', { className: `record-amount num is-${rec.type}` }, `${prefix}${fmt(rec.amount)}`)
            );
          })
        )
  );

  clear(container);
  for (const b of blocks) container.appendChild(b);
}

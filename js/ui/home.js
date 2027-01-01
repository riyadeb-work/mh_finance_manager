/**
 * Home screen — card-based, scannable daily & monthly overview.
 * Includes HOMEPAGE-ONLY:
 *   - Overall Monthly Cycle Limit (across ALL expense categories) with progress bar & inline editor
 *   - Spending by Category pie/doughnut chart across ALL expense categories with accessible legend
 * Plus: Cycle bar, Today hero, Alerts, Budgeted summary, Budgets, Not budgeted,
 * Upcoming bills, Accounts, and Recent records — every section clearly separated as cards.
 */

import {
  BUDGET_STATUS,
  evaluateAllBudgets,
  suggestBudgetLimit,
} from '../core/budget.js';
import { getCycleByOffset, getCycleDayPosition, getCycleForDate, getCycleTemporalState } from '../core/cycle.js';
import { addDays, compareDates, formatDisplayDate, todayStr } from '../core/dates.js';
import { formatCompactMoney, formatMoney, parseMoneyInput, toRupees } from '../core/money.js';
import { computeAccountBalance, sortCategories } from '../data/repo.js';
import { clear, el, icon, renderStatusChip, statusMeta } from './dom.js';
import { openAddRecordSheet } from './components/add-sheet.js';
import { showToast } from './components/toast.js';

let selectedCycleOffset = 0;
let isEditingCycleLimit = false;
let homePieChart = null;

const PIE_PALETTE = [
  '#0f766e', '#2563eb', '#d97706', '#dc2626', '#7c3aed',
  '#0891b2', '#16a34a', '#db2777', '#ea580c', '#4f46e5',
  '#65a30d', '#0284c7', '#c026d3', '#b45309', '#475569',
];

function destroyHomePieChart() {
  if (homePieChart) {
    try { homePieChart.destroy(); } catch { /* ignore */ }
    homePieChart = null;
  }
}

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

function sectionCard({ title, iconName, subtitle = null, badge = null, action = null, body, className = '', ariaLabel = null }) {
  const cls = className ? `home-section-card ${className}` : 'home-section-card';
  return el(
    'section',
    { className: cls, 'aria-label': ariaLabel || title },
    el(
      'div',
      { className: 'home-section-head' },
      el(
        'div',
        { className: 'home-section-title-group' },
        el('span', { className: 'home-section-icon', 'aria-hidden': 'true' }, icon(iconName)),
        el(
          'div',
          { className: 'home-section-headings' },
          el(
            'div',
            { className: 'home-section-title-row' },
            el('h2', { className: 'home-section-title' }, title),
            badge !== null ? el('span', { className: 'home-count-pill num' }, String(badge)) : null
          ),
          subtitle ? el('div', { className: 'home-section-sub' }, subtitle) : null
        )
      ),
      action
    ),
    el('div', { className: 'home-section-body' }, body)
  );
}

export async function renderHomeScreen(container, ctx) {
  destroyHomePieChart();
  const { repo } = ctx;
  const [settings, budgets, records, rawCategories, accounts, planned] = await Promise.all([
    repo.getSettings(),
    repo.list('budgets'),
    repo.list('records'),
    repo.list('categories'),
    repo.list('accounts', { includeArchived: false }),
    repo.list('planned'),
  ]);

  const categories = sortCategories(rawCategories);
  const today = todayStr();
  const baseCycle = getCycleForDate(today, settings.cycleStartDay, settings.locale);
  const cycle = selectedCycleOffset === 0
    ? baseCycle
    : getCycleByOffset(baseCycle, selectedCycleOffset, settings.locale);

  const dayPos = getCycleDayPosition(cycle, today);
  const cycleState = getCycleTemporalState(cycle, today);
  const summary = evaluateAllBudgets(budgets, cycle, records, today, settings);

  if (selectedCycleOffset === 0) {
    updateAppBadge(summary.alerts.length);
  }

  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });
  const fmtPlain = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale, symbol: false });

  // Compute spending across ALL expense categories in the selected cycle (expenses - refunds)
  const cycleRecords = records.filter(
    (r) => compareDates(r.date, cycle.startDate) >= 0 && compareDates(r.date, cycle.endDate) <= 0
  );
  const spendByCat = new Map();
  let totalCycleExpense = 0;
  let totalCycleIncome = 0;
  for (const r of cycleRecords) {
    if (r.type === 'income') {
      totalCycleIncome += r.amount;
      continue;
    }
    if (r.type !== 'expense' && r.type !== 'refund') continue;
    const signed = r.type === 'expense' ? r.amount : -r.amount;
    totalCycleExpense += signed;
    if (r.categoryId) {
      spendByCat.set(r.categoryId, (spendByCat.get(r.categoryId) || 0) + signed);
    }
  }
  const safeTotalSpent = Math.max(0, totalCycleExpense);
  const catMap = new Map(categories.map((c) => [c.id, c]));

  // a) Cycle selector card
  const cycleHeader = el(
    'div',
    { className: 'cycle-bar home-cycle-card' },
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
      el('h1', { className: 'cycle-label home-page-title' }, cycle.label),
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

  // b) HOMEPAGE-ONLY: Overall Monthly Cycle Limit Card (all expense categories)
  const monthlyLimit = Math.max(0, Number(settings.monthlyCycleLimit) || 0);
  const expectedOverall = monthlyLimit > 0 ? Math.round((monthlyLimit * Math.min(dayPos, cycle.days)) / Math.max(1, cycle.days)) : 0;
  const expectedOverallPct = cycle.days > 0 ? Math.min(100, Math.max(0, Math.round((Math.min(dayPos, cycle.days) * 100) / cycle.days))) : 0;
  const overallPctRaw = monthlyLimit > 0 ? Math.round((safeTotalSpent * 100) / monthlyLimit) : 0;
  const overallPctBar = Math.min(100, Math.max(0, overallPctRaw));
  const warnThreshold = Number(settings.warnPct ?? 80);
  const overallStatus =
    monthlyLimit <= 0
      ? BUDGET_STATUS.ON_TRACK
      : safeTotalSpent > monthlyLimit
        ? BUDGET_STATUS.OVER_CYCLE
        : overallPctRaw >= warnThreshold
          ? BUDGET_STATUS.NEAR
          : cycleState === 'current' && expectedOverall > 0 && safeTotalSpent > expectedOverall * (1 + Number(settings.paceTolerancePct ?? 10) / 100)
            ? BUDGET_STATUS.AHEAD_OF_PACE
            : BUDGET_STATUS.ON_TRACK;
  const overallMeta = statusMeta(overallStatus);
  const overallLeft = monthlyLimit - safeTotalSpent;
  const overallForecast = cycleState === 'current' && dayPos > 0
    ? Math.round((safeTotalSpent * cycle.days) / dayPos)
    : null;

  let limitInputDraft = monthlyLimit > 0 ? String(toRupees(monthlyLimit)) : '';
  const limitBody = el('div', { className: 'home-limit-body' });

  if (monthlyLimit > 0) {
    limitBody.appendChild(
      el(
        'div',
        { className: 'home-limit-top' },
        el(
          'div',
          null,
          el(
            'div',
            { className: `home-limit-figure num is-${overallMeta.tone}` },
            overallLeft >= 0 ? `${fmt(overallLeft)} left` : `${fmt(Math.abs(overallLeft))} over`
          ),
          el('div', { className: 'cycle-sub num' }, `${fmt(safeTotalSpent)} of ${fmt(monthlyLimit)} spent (${overallPctRaw}%)`)
        ),
        renderStatusChip(overallStatus)
      )
    );
    limitBody.appendChild(
      el(
        'div',
        {
          className: 'progress-track home-limit-bar',
          role: 'progressbar',
          'aria-label': 'Total monthly cycle limit progress',
          'aria-valuenow': String(overallPctBar),
          'aria-valuemin': '0',
          'aria-valuemax': '100',
        },
        el('div', { className: `progress-fill is-${overallMeta.tone}`, style: { width: `${overallPctBar}%` } }),
        cycleState === 'current' && dayPos > 0 && dayPos <= cycle.days
          ? el('div', {
              className: 'progress-marker',
              style: { left: `${expectedOverallPct}%` },
              title: `Expected by day ${dayPos}: ${fmt(expectedOverall)}`,
            })
          : null
      )
    );
    limitBody.appendChild(
      el(
        'div',
        { className: 'home-kpi-strip' },
        el('div', { className: 'home-mini-kpi' }, el('span', { className: 'home-mini-label' }, 'Income'), el('strong', { className: 'num is-ok' }, fmt(totalCycleIncome))),
        el('div', { className: 'home-mini-kpi' }, el('span', { className: 'home-mini-label' }, 'Spent'), el('strong', { className: 'num' }, fmt(safeTotalSpent))),
        el(
          'div',
          { className: 'home-mini-kpi' },
          el('span', { className: 'home-mini-label' }, overallForecast !== null ? 'Projected' : 'Expected'),
          el('strong', { className: 'num' }, fmt(overallForecast !== null ? overallForecast : expectedOverall))
        )
      )
    );
  } else {
    limitBody.appendChild(
      el(
        'div',
        { className: 'home-limit-empty' },
        el(
          'div',
          { className: 'home-kpi-strip', style: { marginBottom: '10px' } },
          el('div', { className: 'home-mini-kpi' }, el('span', { className: 'home-mini-label' }, 'Total spent'), el('strong', { className: 'num' }, fmt(safeTotalSpent))),
          el('div', { className: 'home-mini-kpi' }, el('span', { className: 'home-mini-label' }, 'Total income'), el('strong', { className: 'num is-ok' }, fmt(totalCycleIncome)))
        ),
        el('p', { className: 'cycle-sub', style: { margin: '0 0 8px' } }, 'Set one overall spending cap across all categories (e.g., ₹50,000) to track your cycle progress right here.')
      )
    );
  }

  if (isEditingCycleLimit || monthlyLimit <= 0) {
    const limitInput = el('input', {
      type: 'number',
      min: '0',
      step: '100',
      inputmode: 'decimal',
      className: 'input num',
      placeholder: 'e.g. 50000',
      'aria-label': 'Monthly cycle limit across all categories',
      value: limitInputDraft,
      onInput: (e) => { limitInputDraft = e.target.value; },
    });

    limitBody.appendChild(
      el(
        'form',
        {
          className: 'home-limit-editor',
          onSubmit: async (e) => {
            e.preventDefault();
            const parsed = limitInputDraft.trim() === '' ? 0 : parseMoneyInput(limitInputDraft);
            if (parsed === null || parsed < 0) {
              showToast('Enter a valid amount (0 to clear).');
              return;
            }
            await repo.updateSettings({ monthlyCycleLimit: parsed });
            isEditingCycleLimit = false;
            showToast(parsed > 0 ? `Monthly cycle limit set to ${fmt(parsed)}.` : 'Monthly cycle limit cleared.');
            await ctx.rerender();
          },
        },
        limitInput,
        el('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Save'),
        monthlyLimit > 0
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                onClick: () => {
                  isEditingCycleLimit = false;
                  ctx.rerender();
                },
              },
              'Cancel'
            )
          : null
      )
    );
  }

  const cycleLimitCard = sectionCard({
    title: 'Monthly cycle limit',
    iconName: 'speed',
    subtitle: 'All expense categories combined',
    action: monthlyLimit > 0
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: () => {
              isEditingCycleLimit = !isEditingCycleLimit;
              ctx.rerender();
            },
          },
          icon(isEditingCycleLimit ? 'close' : 'edit'),
          isEditingCycleLimit ? 'Close' : 'Edit'
        )
      : null,
    body: limitBody,
    className: 'home-limit-card',
  });

  // c) HOMEPAGE-ONLY: Spending by Category Pie Chart Card (all expense categories)
  const pieEntries = [...spendByCat.entries()]
    .filter(([, amt]) => amt > 0)
    .map(([catId, amt]) => {
      const cat = catMap.get(catId);
      return {
        catId,
        name: cat?.name || 'Uncategorised',
        iconName: cat?.icon || 'label',
        amount: amt,
        rawColor: cat?.color || null,
      };
    })
    .sort((a, b) => b.amount - a.amount)
    .map((entry, idx) => ({
      ...entry,
      color: PIE_PALETTE[idx % PIE_PALETTE.length],
      pct: safeTotalSpent > 0 ? Math.round((entry.amount * 100) / safeTotalSpent) : 0,
    }));

  const pieCanvas = el('canvas', {
    role: 'img',
    'aria-label': `Category spending pie chart showing ${pieEntries.length} categories totaling ${fmt(safeTotalSpent)}`,
  });

  const pieBody = pieEntries.length === 0
    ? el(
        'div',
        { className: 'home-pie-empty' },
        icon('pie_chart'),
        el('div', { style: { fontWeight: '600', color: 'var(--text)' } }, 'No expenses this cycle'),
        el('div', { className: 'cycle-sub' }, 'Add an expense to see your category breakdown.')
      )
    : el(
        'div',
        { className: 'home-pie-wrap' },
        el(
          'div',
          { className: 'home-pie-canvas-box' },
          pieCanvas,
          el(
            'div',
            { className: 'home-pie-center', 'aria-hidden': 'true' },
            el('span', { className: 'home-pie-center-label' }, 'Total'),
            el('strong', { className: 'home-pie-center-value num' }, formatCompactMoney(safeTotalSpent, settings)),
            el('span', { className: 'home-pie-center-sub num' }, `${pieEntries.length} cat${pieEntries.length === 1 ? '' : 's'}`)
          )
        ),
        el(
          'div',
          { className: 'home-pie-legend' },
          pieEntries.slice(0, 6).map((entry) =>
            el(
              'div',
              { className: 'home-legend-row' },
              el('span', { className: 'home-legend-dot', style: { backgroundColor: entry.color }, 'aria-hidden': 'true' }),
              icon(entry.iconName, 'home-legend-icon'),
              el('span', { className: 'home-legend-name' }, entry.name),
              el('span', { className: 'home-legend-val num' }, `${fmt(entry.amount)} · ${entry.pct}%`)
            )
          ),
          pieEntries.length > 6
            ? el(
                'details',
                { className: 'details-box home-legend-more' },
                el('summary', null, `Show ${pieEntries.length - 6} more categories`),
                pieEntries.slice(6).map((entry) =>
                  el(
                    'div',
                    { className: 'home-legend-row' },
                    el('span', { className: 'home-legend-dot', style: { backgroundColor: entry.color }, 'aria-hidden': 'true' }),
                    icon(entry.iconName, 'home-legend-icon'),
                    el('span', { className: 'home-legend-name' }, entry.name),
                    el('span', { className: 'home-legend-val num' }, `${fmt(entry.amount)} · ${entry.pct}%`)
                  )
                )
              )
            : null
        )
      );

  const pieCard = sectionCard({
    title: 'Spending by category',
    iconName: 'pie_chart',
    subtitle: 'All expense categories this cycle',
    badge: pieEntries.length,
    body: pieBody,
    className: 'home-pie-card',
  });

  const blocks = [
    cycleHeader,
    el('div', { className: 'home-bento-grid' }, cycleLimitCard, pieCard),
  ];

  // d) Today hero & alerts / empty-budget setup
  if (summary.items.length === 0) {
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
      sectionCard({
        title: 'Category budgets',
        iconName: 'donut_large',
        subtitle: 'Optional daily or monthly limits per category',
        action: el('a', { href: '#budget-edit', className: 'btn btn-primary btn-sm' }, icon('add'), 'Create'),
        body: el(
          'div',
          null,
          el(
            'p',
            { style: { margin: '0 0 10px', color: 'var(--text-muted)', fontSize: '0.88rem' } },
            'Add a category budget to get daily safe-to-spend allowances and pace warnings alongside your overall monthly limit.'
          ),
          suggestions.length > 0
            ? el(
                'div',
                null,
                el('div', { className: 'cycle-sub', style: { fontWeight: '600', marginBottom: '6px' } }, 'Suggested from your last 3 full cycles:'),
                suggestions.map((s) =>
                  el(
                    'div',
                    { className: 'kv-row' },
                    el('span', null, s.cat.name),
                    el(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                      el('span', { className: 'num', style: { fontWeight: '600' } }, `${fmt(s.median)}/cycle`),
                      el('a', { href: `#budget-edit?categoryId=${encodeURIComponent(s.cat.id)}`, className: 'btn btn-secondary btn-sm' }, 'Use')
                    )
                  )
                )
              )
            : null
        ),
      })
    );
  } else {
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
        { className: 'hero-card home-today-card', 'aria-label': "Today's budget" },
        el(
          'div',
          { className: 'hero-top' },
          el('span', { className: 'hero-eyebrow' }, 'Today (daily budgets)'),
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

    const cs = summary.cycleSummary;
    const csMeta = statusMeta(cs.status);
    const csPct = cs.limit > 0
      ? Math.min(100, Math.max(0, Math.round((cs.totalSpent * 100) / cs.limit)))
      : cs.totalSpent > 0
        ? 100
        : 0;
    const expectedPct = cs.N > 0 ? Math.min(100, Math.max(0, Math.round((cs.i * 100) / cs.N))) : 0;

    blocks.push(
      sectionCard({
        title: 'Category budgets',
        iconName: 'donut_large',
        subtitle: `Budgeted total: ${fmt(cs.totalSpent)} of ${fmt(cs.limit)}`,
        badge: summary.items.length,
        action: el('a', { href: '#budget-edit', className: 'btn btn-secondary btn-sm' }, 'Manage'),
        body: [
          el(
            'div',
            { className: 'home-budget-summary' },
            el(
              'div',
              { className: 'budget-card-meta' },
              el('span', { className: 'num' }, cs.leftThisCycle >= 0 ? `${fmt(cs.leftThisCycle)} left` : `${fmt(Math.abs(cs.leftThisCycle))} over`),
              renderStatusChip(cs.status)
            ),
            el(
              'div',
              { className: 'progress-track', style: { marginBottom: '6px' } },
              el('div', { className: `progress-fill is-${csMeta.tone}`, style: { width: `${csPct}%` } }),
              cs.i > 0 && cs.i <= cs.N
                ? el('div', { className: 'progress-marker', style: { left: `${expectedPct}%` }, title: `Expected by day ${cs.i}: ${fmt(cs.expected)}` })
                : null
            )
          ),
          el(
            'div',
            { className: 'home-budget-grid' },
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
                  : el('div', { className: 'budget-card-meta' }, el('span', null, 'Cycle-paced budget')),
                el(
                  'div',
                  { className: 'progress-track', style: { marginBottom: '6px' } },
                  el('div', { className: `progress-fill is-${meta.tone}`, style: { width: `${pct}%` } })
                ),
                el(
                  'div',
                  { className: 'budget-card-meta num', style: { marginBottom: '0' } },
                  el('span', null, `${fmt(item.totalSpent)} / ${fmt(item.limit)}`),
                  el('span', null, item.leftThisCycle >= 0 ? `${fmt(item.leftThisCycle)} left` : `${fmt(Math.abs(item.leftThisCycle))} over`)
                )
              );
            })
          ),
        ],
      })
    );
  }

  // e) Secondary Bento Grid: Not budgeted + Accounts
  const unbudgetedExpenseCats = categories.filter(
    (c) => c.type === 'expense' && !c.archived && !summary.budgetedCategoryIds.has(c.id)
  );
  const unbudgetedActive = unbudgetedExpenseCats
    .map((cat) => ({ cat, spent: spendByCat.get(cat.id) || 0 }))
    .filter((x) => x.spent > 0)
    .sort((a, b) => b.spent - a.spent);
  const unbudgetedUnused = unbudgetedExpenseCats.filter((cat) => (spendByCat.get(cat.id) || 0) <= 0);

  let notBudgetedCard = null;
  if (unbudgetedActive.length > 0 || unbudgetedUnused.length > 0) {
    const nbBody = [];
    if (unbudgetedActive.length === 0) {
      nbBody.push(el('div', { style: { fontSize: '0.86rem', color: 'var(--text-muted)' } }, 'No unbudgeted spending in this cycle.'));
    } else {
      for (const { cat, spent } of unbudgetedActive) {
        const share = safeTotalSpent > 0 ? Math.round((spent * 100) / safeTotalSpent) : 0;
        nbBody.push(
          el(
            'div',
            { className: 'kv-row' },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0' } },
              icon(cat.icon),
              el(
                'div',
                { style: { minWidth: '0' } },
                el('div', { className: 'home-row-title' }, cat.name),
                el('div', { className: 'cycle-sub num' }, `${fmt(spent)} · ${share}% of spend`)
              )
            ),
            el('a', { href: `#budget-edit?categoryId=${encodeURIComponent(cat.id)}`, className: 'btn btn-secondary btn-sm' }, 'Set limit')
          )
        );
      }
    }
    if (unbudgetedUnused.length > 0) {
      nbBody.push(
        el(
          'details',
          { className: 'details-box', style: { marginTop: '6px' } },
          el('summary', null, `Unused categories (${unbudgetedUnused.length})`),
          el(
            'div',
            { className: 'chip-row', style: { paddingTop: '6px' } },
            unbudgetedUnused.map((cat) =>
              el('a', { href: `#budget-edit?categoryId=${encodeURIComponent(cat.id)}`, className: 'chip' }, icon(cat.icon), el('span', null, cat.name))
            )
          )
        )
      );
    }
    notBudgetedCard = sectionCard({
      title: 'Not budgeted',
      iconName: 'category',
      subtitle: 'Categories without an individual limit',
      badge: unbudgetedActive.length,
      body: nbBody,
    });
  }

  let totalBalance = 0;
  const accountRows = accounts.map((acc) => {
    const bal = computeAccountBalance(acc, records);
    totalBalance += bal;
    return el(
      'div',
      { className: 'kv-row' },
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0' } },
        icon(acc.type === 'Credit' ? 'credit_card' : acc.type === 'Cash' ? 'payments' : acc.type === 'Investment' ? 'trending_up' : 'account_balance'),
        el(
          'div',
          null,
          el('div', { className: 'home-row-title' }, acc.name),
          el('div', { className: 'cycle-sub' }, acc.type)
        )
      ),
      el('strong', { className: 'num' }, fmt(bal))
    );
  });

  const accountsCard = sectionCard({
    title: 'Accounts',
    iconName: 'account_balance_wallet',
    subtitle: `Net balance: ${fmt(totalBalance)}`,
    badge: accounts.length,
    action: el('a', { href: '#accounts', className: 'btn btn-secondary btn-sm' }, 'Manage'),
    body: accountRows,
  });

  blocks.push(
    el('div', { className: notBudgetedCard ? 'home-bento-grid' : '' }, notBudgetedCard, accountsCard)
  );

  // f) Upcoming bills (next 7 days)
  const in7Days = addDays(today, 7);
  const upcomingBills = planned
    .filter((p) => p.status !== 'paid' && compareDates(p.dueDate, in7Days) <= 0)
    .sort((a, b) => compareDates(a.dueDate, b.dueDate));

  if (upcomingBills.length > 0) {
    blocks.push(
      sectionCard({
        title: 'Upcoming bills',
        iconName: 'event_repeat',
        subtitle: 'Due within the next 7 days',
        badge: upcomingBills.length,
        action: el('a', { href: '#plan', className: 'btn btn-secondary btn-sm' }, 'View all'),
        body: upcomingBills.map((bill) =>
          el(
            'div',
            { className: 'kv-row' },
            el(
              'div',
              null,
              el('div', { className: 'home-row-title' }, bill.title),
              el('div', { className: 'cycle-sub num' }, `Due ${formatDisplayDate(bill.dueDate, settings.locale, { day: 'numeric', month: 'short' })}`)
            ),
            el('strong', { className: 'num' }, fmt(bill.amount))
          )
        ),
      })
    );
  }

  // g) Recent records card
  const recent = [...records]
    .sort((a, b) => (b.date + (b.createdAt || '')).localeCompare(a.date + (a.createdAt || '')))
    .slice(0, 5);

  blocks.push(
    sectionCard({
      title: 'Recent records',
      iconName: 'receipt_long',
      subtitle: 'Latest activity',
      badge: recent.length,
      action: el('a', { href: '#records', className: 'btn btn-secondary btn-sm' }, 'All records'),
      body: recent.length === 0
        ? el(
            'div',
            { className: 'home-empty-inline' },
            el('span', { className: 'cycle-sub' }, 'No records yet. Tap + to add your first expense.')
          )
        : el(
            'div',
            { className: 'home-recent-list' },
            recent.map((rec) => {
              const cat = catMap.get(rec.categoryId);
              const prefix = rec.type === 'expense' ? '-' : rec.type === 'income' || rec.type === 'refund' ? '+' : '';
              return el(
                'button',
                {
                  type: 'button',
                  className: 'record-row home-record-btn',
                  onClick: () => openAddRecordSheet({ repo, onSaved: () => ctx.rerender() }, { record: rec }),
                },
                el('div', { className: 'record-icon' }, icon(rec.type === 'transfer' ? 'swap_horiz' : cat?.icon || 'receipt_long')),
                el(
                  'div',
                  { className: 'record-meta' },
                  el('div', { className: 'record-title' }, rec.payee || cat?.name || rec.type),
                  el('div', { className: 'record-sub num' }, [rec.date, rec.note].filter(Boolean).join(' · '))
                ),
                el('div', { className: `record-amount num is-${rec.type}` }, `${prefix}${fmt(rec.amount)}`)
              );
            })
          ),
    })
  );

  clear(container);
  const stack = el('div', { className: 'home-stack' }, blocks);
  container.appendChild(stack);

  // Render Chart.js doughnut after canvas is mounted
  const ChartLib = globalThis.Chart;
  if (ChartLib && pieEntries.length > 0 && pieCanvas.isConnected) {
    const surface = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim() || '#ffffff';
    homePieChart = new ChartLib(pieCanvas.getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: pieEntries.map((e) => e.name),
        datasets: [
          {
            data: pieEntries.map((e) => toRupees(e.amount)),
            backgroundColor: pieEntries.map((e) => e.color),
            borderColor: surface,
            borderWidth: 2,
            hoverOffset: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '66%',
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (context) => {
                const entry = pieEntries[context.dataIndex];
                if (!entry) return '';
                return ` ${entry.name}: ${fmt(entry.amount)} (${entry.pct}%)`;
              },
            },
          },
        },
      },
    });
  }
}

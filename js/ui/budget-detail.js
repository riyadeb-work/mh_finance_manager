/**
 * Category / Budget Detail screen (Section 4.3).
 * - Daily bar chart for the cycle against each day's allowance
 * - Cumulative spend line against the cycle limit
 * - Accessible text/table alternative for each chart
 * - Records in this budget for the cycle
 * - Last 6 cycles history table
 * - Edit link
 */

import { evaluateBudget } from '../core/budget.js';
import { getCycleForDate, getRecentCycles, listCycleDates } from '../core/cycle.js';
import { compareDates, formatDisplayDate, todayStr } from '../core/dates.js';
import { formatCompactMoney, formatMoney, toRupees } from '../core/money.js';
import { clear, el, icon, renderStatusChip } from './dom.js';
import { openAddRecordSheet } from './components/add-sheet.js';

export async function renderBudgetDetailScreen(container, ctx, budgetId) {
  const { repo } = ctx;
  const [settings, budgets, records, categories] = await Promise.all([
    repo.getSettings(),
    repo.list('budgets'),
    repo.list('records'),
    repo.list('categories'),
  ]);

  const budget = budgets.find((b) => b.id === budgetId);
  if (!budget) {
    clear(container);
    container.appendChild(
      el(
        'div',
        { className: 'card empty-state' },
        icon('search_off'),
        el('h1', { className: 'page-title' }, 'Budget not found'),
        el('a', { href: '#home', className: 'btn btn-primary', style: { marginTop: '12px' } }, 'Back to Home')
      )
    );
    return;
  }

  const today = todayStr();
  const cycle = getCycleForDate(today, settings.cycleStartDay, settings.locale);
  const evalCur = evaluateBudget(budget, cycle, records, today, settings);
  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });
  const catMap = new Map(categories.map((c) => [c.id, c]));

  if (!evalCur) {
    clear(container);
    container.appendChild(
      el(
        'div',
        { className: 'card' },
        el('h1', { className: 'page-title' }, budget.name),
        el('p', null, 'This budget is not active in the current cycle.'),
        el('a', { href: '#home', className: 'btn btn-secondary' }, 'Back to Home')
      )
    );
    return;
  }

  // Daily series across effectiveStart..effectiveEnd
  const dates = listCycleDates({ startDate: evalCur.effectiveStart, endDate: evalCur.effectiveEnd });
  const catSet = new Set(evalCur.version.categoryIds || []);
  const budgetRecords = records
    .filter(
      (r) =>
        (r.type === 'expense' || r.type === 'refund') &&
        catSet.has(r.categoryId) &&
        compareDates(r.date, evalCur.effectiveStart) >= 0 &&
        compareDates(r.date, evalCur.effectiveEnd) <= 0
    )
    .sort((a, b) => b.date.localeCompare(a.date));

  const dailyRows = [];
  let runningCumulative = 0;
  for (const d of dates) {
    const dayEval = evaluateBudget(budget, cycle, records, d, settings);
    const spent = dayEval?.spentToday || 0;
    runningCumulative += spent;
    dailyRows.push({
      date: d,
      label: d.slice(8),
      spent,
      allowance: dayEval?.allowance ?? 0,
      cumulative: runningCumulative,
      limit: evalCur.limit,
    });
  }

  // Last 6 cycles history
  const last6Cycles = getRecentCycles(today, settings.cycleStartDay, 6, true, settings.locale).reverse();
  const historyRows = last6Cycles
    .map((c) => {
      const ev = evaluateBudget(budget, c, records, c.id === cycle.id ? today : c.endDate, settings);
      return ev ? { cycle: c, eval: ev } : null;
    })
    .filter(Boolean);

  const dailyCanvas = el('canvas', { 'aria-label': 'Daily spend versus daily allowance chart', role: 'img' });
  const cumCanvas = el('canvas', { 'aria-label': 'Cumulative spend versus cycle limit chart', role: 'img' });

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
          el('h1', { className: 'page-title' }, budget.name)
        ),
        el(
          'a',
          { href: `#budget-edit/${encodeURIComponent(budget.id)}`, className: 'btn btn-secondary btn-sm' },
          icon('edit'),
          'Edit'
        )
      ),
      el(
        'div',
        { className: 'card' },
        el(
          'div',
          { className: 'hero-top', style: { marginBottom: '8px' } },
          el('span', { className: 'cycle-sub' }, `${cycle.label} · Day ${evalCur.i} of ${evalCur.N}`),
          renderStatusChip(evalCur.status)
        ),
        el(
          'div',
          { className: 'stat-grid', style: { marginBottom: '0' } },
          el(
            'div',
            { className: 'stat-box' },
            el('div', { className: 'stat-label' }, 'Spent / Limit'),
            el('div', { className: 'stat-value num' }, `${fmt(evalCur.totalSpent)} / ${fmt(evalCur.limit)}`)
          ),
          el(
            'div',
            { className: 'stat-box' },
            el('div', { className: 'stat-label' }, evalCur.pacing === 'daily' ? 'Today allowance' : 'Left this cycle'),
            el(
              'div',
              { className: 'stat-value num' },
              evalCur.pacing === 'daily' && evalCur.allowance !== null
                ? `${fmt(evalCur.spentToday)} / ${fmt(evalCur.allowance)}`
                : fmt(evalCur.leftThisCycle)
            )
          )
        )
      ),
      evalCur.pacing === 'daily'
        ? el(
            'div',
            { className: 'card', style: { marginTop: '12px' } },
            el('h2', { style: { margin: '0 0 4px', fontSize: '0.96rem' } }, 'Daily spend vs allowance'),
            el('div', { className: 'chart-box' }, dailyCanvas),
            el(
              'details',
              { className: 'details-box' },
              el('summary', null, 'View daily table'),
              el(
                'div',
                { className: 'data-table-wrap' },
                el(
                  'table',
                  { className: 'data-table' },
                  el(
                    'thead',
                    null,
                    el('tr', null, el('th', null, 'Date'), el('th', { className: 'num' }, 'Spent'), el('th', { className: 'num' }, 'Allowance'))
                  ),
                  el(
                    'tbody',
                    null,
                    dailyRows.map((row) =>
                      el(
                        'tr',
                        null,
                        el('td', { className: 'num' }, row.date),
                        el('td', { className: 'num' }, fmt(row.spent)),
                        el('td', { className: 'num' }, fmt(row.allowance))
                      )
                    )
                  )
                )
              )
            )
          )
        : null,
      el(
        'div',
        { className: 'card', style: { marginTop: '12px' } },
        el('h2', { style: { margin: '0 0 4px', fontSize: '0.96rem' } }, 'Cumulative spend vs limit'),
        el('div', { className: 'chart-box' }, cumCanvas),
        el(
          'div',
          { className: 'cycle-sub num' },
          `Cycle total: ${fmt(evalCur.totalSpent)} against ${fmt(evalCur.limit)} limit (${evalCur.cyclePct}%).`
        )
      ),
      el('div', { className: 'section-heading' }, el('span', null, 'Last 6 cycles')),
      el(
        'div',
        { className: 'card data-table-wrap' },
        el(
          'table',
          { className: 'data-table' },
          el(
            'thead',
            null,
            el('tr', null, el('th', null, 'Cycle'), el('th', { className: 'num' }, 'Spent'), el('th', { className: 'num' }, 'Limit'), el('th', { className: 'num' }, 'Left'))
          ),
          el(
            'tbody',
            null,
            historyRows.map(({ cycle: c, eval: ev }) =>
              el(
                'tr',
                null,
                el('td', null, c.label),
                el('td', { className: 'num' }, fmt(ev.totalSpent)),
                el('td', { className: 'num' }, fmt(ev.limit)),
                el('td', { className: 'num' }, fmt(ev.leftThisCycle))
              )
            )
          )
        )
      ),
      el('div', { className: 'section-heading' }, el('span', null, `Records (${budgetRecords.length})`)),
      budgetRecords.length === 0
        ? el('div', { className: 'card', style: { color: 'var(--text-muted)', fontSize: '0.88rem' } }, 'No records in this budget yet.')
        : el(
            'div',
            { className: 'record-list' },
            budgetRecords.map((rec) => {
              const cat = catMap.get(rec.categoryId);
              return el(
                'div',
                {
                  className: 'record-row',
                  style: { cursor: 'pointer' },
                  onClick: () => openAddRecordSheet({ repo, onSaved: () => ctx.rerender() }, { record: rec }),
                },
                el('div', { className: 'record-icon' }, icon(cat?.icon || 'receipt_long')),
                el(
                  'div',
                  { className: 'record-meta' },
                  el('div', { className: 'record-title' }, rec.payee || cat?.name || 'Expense'),
                  el('div', { className: 'record-sub num' }, `${formatDisplayDate(rec.date, settings.locale)} · ${cat?.name || ''}`)
                ),
                el('div', { className: `record-amount num is-${rec.type}` }, `${rec.type === 'refund' ? '+' : '-'}${fmt(rec.amount)}`)
              );
            })
          )
    )
  );

  // Render Chart.js charts if vendored Chart global is available
  const ChartLib = globalThis.Chart;
  if (ChartLib) {
    const style = getComputedStyle(document.documentElement);
    const accent = style.getPropertyValue('--accent').trim() || '#0f766e';
    const danger = style.getPropertyValue('--danger').trim() || '#b91c1c';
    const muted = style.getPropertyValue('--text-muted').trim() || '#4b5d5a';

    if (evalCur.pacing === 'daily') {
      new ChartLib(dailyCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels: dailyRows.map((r) => r.label),
          datasets: [
            {
              type: 'bar',
              label: 'Spent',
              data: dailyRows.map((r) => toRupees(r.spent)),
              backgroundColor: dailyRows.map((r) => (r.spent > r.allowance ? danger : accent)),
              borderRadius: 4,
            },
            {
              type: 'line',
              label: 'Allowance',
              data: dailyRows.map((r) => toRupees(r.allowance)),
              borderColor: muted,
              borderDash: [4, 4],
              pointRadius: 0,
              tension: 0.1,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom' } },
          scales: {
            y: {
              beginAtZero: true,
              ticks: { callback: (v) => formatCompactMoney(Math.round(v * 100), settings) },
            },
          },
        },
      });
    }

    new ChartLib(cumCanvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: dailyRows.map((r) => r.label),
        datasets: [
          {
            label: 'Cumulative spend',
            data: dailyRows.map((r) => toRupees(r.cumulative)),
            borderColor: accent,
            backgroundColor: 'transparent',
            tension: 0.15,
            pointRadius: 2,
          },
          {
            label: 'Cycle limit',
            data: dailyRows.map(() => toRupees(evalCur.limit)),
            borderColor: danger,
            borderDash: [6, 4],
            pointRadius: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom' } },
        scales: {
          y: {
            beginAtZero: true,
            ticks: { callback: (v) => formatCompactMoney(Math.round(v * 100), settings) },
          },
        },
      },
    });
  }
}

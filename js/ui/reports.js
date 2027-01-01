/**
 * Reports & Exports screen (Section 5).
 * One shared filter bar; every chart, heatmap, summary, and ledger obeys it.
 * Every chart includes a text/table alternative.
 */

import { buildFullReport, exportRecordsToCsv } from '../core/reports.js';
import { formatDisplayDate, todayStr } from '../core/dates.js';
import { formatCompactMoney, formatMoney, parseMoneyInput, toRupees } from '../core/money.js';
import { exportBackup } from '../data/backup.js';
import { clear, el, icon, renderStatusChip } from './dom.js';
import { showToast } from './components/toast.js';

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function renderReportsScreen(container, ctx) {
  const { repo } = ctx;
  const [settings, records, accounts, categories, budgets, goals, debts, rent] = await Promise.all([
    repo.getSettings(),
    repo.list('records'),
    repo.list('accounts'),
    repo.list('categories'),
    repo.list('budgets'),
    repo.list('goals'),
    repo.list('debts'),
    repo.list('rent'),
  ]);

  const today = todayStr();
  const fmt = (p) => formatMoney(p, { currency: settings.currency, locale: settings.locale });

  const filter = {
    preset: 'this_cycle',
    chosenCycleDate: today,
    dateFrom: '',
    dateTo: '',
    accountId: 'all',
    accountType: 'all',
    categoryId: 'all',
    group: 'all',
    budgetId: 'all',
    type: 'all',
    tag: '',
    payee: '',
    minAmountRaw: '',
    maxAmountRaw: '',
    showMoreFilters: false,
  };

  let selectedHeatmapDate = null;
  let activeCharts = [];
  const bodyRoot = el('div');
  const extraFiltersWrap = el('div');

  function destroyCharts() {
    for (const c of activeCharts) {
      try { c.destroy(); } catch { /* ignore */ }
    }
    activeCharts = [];
  }

  function buildFilterPayload() {
    return {
      ...filter,
      minAmount: parseMoneyInput(filter.minAmountRaw) ?? undefined,
      maxAmount: parseMoneyInput(filter.maxAmountRaw) ?? undefined,
    };
  }

  function renderExtraFilters() {
    clear(extraFiltersWrap);
    if (!filter.showMoreFilters) return;

    extraFiltersWrap.appendChild(
      el(
        'div',
        { className: 'filter-grid', style: { marginTop: '10px' } },
        filter.preset === 'chosen_cycle'
          ? el(
              'div',
              { className: 'field' },
              el('label', { htmlFor: 'rep-chosen' }, 'Date in cycle'),
              el('input', {
                id: 'rep-chosen',
                type: 'date',
                className: 'input num',
                value: filter.chosenCycleDate,
                onChange: (e) => { filter.chosenCycleDate = e.target.value; renderBody(); },
              })
            )
          : null,
        filter.preset === 'custom'
          ? [
              el(
                'div',
                { className: 'field' },
                el('label', { htmlFor: 'rep-from' }, 'From'),
                el('input', {
                  id: 'rep-from',
                  type: 'date',
                  className: 'input num',
                  value: filter.dateFrom,
                  onChange: (e) => { filter.dateFrom = e.target.value; renderBody(); },
                })
              ),
              el(
                'div',
                { className: 'field' },
                el('label', { htmlFor: 'rep-to' }, 'To'),
                el('input', {
                  id: 'rep-to',
                  type: 'date',
                  className: 'input num',
                  value: filter.dateTo,
                  onChange: (e) => { filter.dateTo = e.target.value; renderBody(); },
                })
              ),
            ]
          : null,
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-acc' }, 'Account'),
          el(
            'select',
            {
              id: 'rep-acc',
              className: 'select',
              onChange: (e) => { filter.accountId = e.target.value; renderBody(); },
            },
            el('option', { value: 'all' }, 'All accounts'),
            accounts.map((a) => el('option', { value: a.id, selected: filter.accountId === a.id }, a.name))
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-acctype' }, 'Account type'),
          el(
            'select',
            {
              id: 'rep-acctype',
              className: 'select',
              onChange: (e) => { filter.accountType = e.target.value; renderBody(); },
            },
            ['all', 'Bank', 'Cash', 'Credit', 'Savings', 'Investment'].map((t) =>
              el('option', { value: t, selected: filter.accountType === t }, t === 'all' ? 'All types' : t)
            )
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-cat' }, 'Category'),
          el(
            'select',
            {
              id: 'rep-cat',
              className: 'select',
              onChange: (e) => { filter.categoryId = e.target.value; renderBody(); },
            },
            el('option', { value: 'all' }, 'All categories'),
            categories.map((c) => el('option', { value: c.id, selected: filter.categoryId === c.id }, c.name))
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-grp' }, 'Group'),
          el(
            'select',
            {
              id: 'rep-grp',
              className: 'select',
              onChange: (e) => { filter.group = e.target.value; renderBody(); },
            },
            ['all', 'needs', 'wants', 'savings', 'income'].map((g) =>
              el('option', { value: g, selected: filter.group === g }, g === 'all' ? 'All groups' : g)
            )
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-bud' }, 'Budget'),
          el(
            'select',
            {
              id: 'rep-bud',
              className: 'select',
              onChange: (e) => { filter.budgetId = e.target.value; renderBody(); },
            },
            el('option', { value: 'all' }, 'All budgets'),
            budgets.map((b) => el('option', { value: b.id, selected: filter.budgetId === b.id }, b.name))
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-type' }, 'Record type'),
          el(
            'select',
            {
              id: 'rep-type',
              className: 'select',
              onChange: (e) => { filter.type = e.target.value; renderBody(); },
            },
            ['all', 'expense', 'income', 'transfer', 'refund'].map((t) =>
              el('option', { value: t, selected: filter.type === t }, t === 'all' ? 'All types' : t)
            )
          )
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-tag' }, 'Tag'),
          el('input', {
            id: 'rep-tag',
            type: 'text',
            className: 'input',
            value: filter.tag,
            onInput: (e) => { filter.tag = e.target.value; renderBody(); },
          })
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-payee' }, 'Payee'),
          el('input', {
            id: 'rep-payee',
            type: 'text',
            className: 'input',
            value: filter.payee,
            onInput: (e) => { filter.payee = e.target.value; renderBody(); },
          })
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-min' }, 'Min (₹)'),
          el('input', {
            id: 'rep-min',
            type: 'number',
            className: 'input num',
            value: filter.minAmountRaw,
            onInput: (e) => { filter.minAmountRaw = e.target.value; renderBody(); },
          })
        ),
        el(
          'div',
          { className: 'field' },
          el('label', { htmlFor: 'rep-max' }, 'Max (₹)'),
          el('input', {
            id: 'rep-max',
            type: 'number',
            className: 'input num',
            value: filter.maxAmountRaw,
            onInput: (e) => { filter.maxAmountRaw = e.target.value; renderBody(); },
          })
        )
      )
    );
  }

  function renderBody() {
    destroyCharts();
    clear(bodyRoot);

    const report = buildFullReport({
      records,
      accounts,
      categories,
      budgets,
      goals,
      debts,
      rent,
      settings,
      todayStr: today,
      filter: buildFilterPayload(),
    });

    const cf = report.cashFlow;
    const cashFlowCanvas = el('canvas', { 'aria-label': 'Income vs Expense cash flow chart', role: 'img' });
    const catCanvas = el('canvas', { 'aria-label': 'Category spending breakdown chart', role: 'img' });
    const weekdayCanvas = el('canvas', { 'aria-label': 'Spending by weekday chart', role: 'img' });
    const netWorthCanvas = el('canvas', { 'aria-label': 'Net worth over time chart', role: 'img' });

    const heatmapDetail = el('div', { style: { marginTop: '10px' } });
    function renderHeatmapDetail() {
      clear(heatmapDetail);
      if (!selectedHeatmapDate) return;
      const dayRecs = report.filteredRecords.filter((r) => r.date === selectedHeatmapDate);
      const dayInfo = report.dailyPerf.days.find((d) => d.date === selectedHeatmapDate);
      heatmapDetail.appendChild(
        el(
          'div',
          { className: 'card', style: { background: 'var(--surface-2)' } },
          el(
            'div',
            { className: 'hero-top' },
            el('strong', { className: 'num' }, selectedHeatmapDate),
            el('span', { className: 'num' }, `Spent ${fmt(dayInfo?.spend || 0)} · Allowance ${fmt(dayInfo?.allowance || 0)}`)
          ),
          dayRecs.length === 0
            ? el('div', { className: 'cycle-sub', style: { marginTop: '4px' } }, 'No records on this day.')
            : el(
                'div',
                { style: { marginTop: '6px' } },
                dayRecs.map((r) =>
                  el(
                    'div',
                    { className: 'kv-row', style: { padding: '6px 0' } },
                    el('span', null, r.payee || r.note || r.type),
                    el('strong', { className: 'num' }, fmt(r.amount))
                  )
                )
              )
        )
      );
    }

    // 1. Cash flow & 50/30/20 summary
    bodyRoot.appendChild(
      el(
        'div',
        { className: 'stat-grid' },
        el('div', { className: 'stat-box' }, el('div', { className: 'stat-label' }, 'Income'), el('div', { className: 'stat-value num', style: { color: 'var(--ok)' } }, fmt(cf.income))),
        el('div', { className: 'stat-box' }, el('div', { className: 'stat-label' }, 'Expense'), el('div', { className: 'stat-value num' }, fmt(cf.expense))),
        el('div', { className: 'stat-box' }, el('div', { className: 'stat-label' }, 'Net cash flow'), el('div', { className: 'stat-value num' }, fmt(cf.netCashFlow))),
        el('div', { className: 'stat-box' }, el('div', { className: 'stat-label' }, 'Savings rate'), el('div', { className: 'stat-value num' }, `${cf.savingsRatePct}%`))
      )
    );

    // 2. 50/30/20 card
    bodyRoot.appendChild(
      el(
        'div',
        { className: 'card' },
        el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, '50 / 30 / 20 split'),
        el(
          'div',
          { className: 'stat-grid', style: { marginBottom: '0' } },
          el('div', { className: 'stat-box' }, el('div', { className: 'stat-label' }, 'Needs (50%)'), el('div', { className: 'stat-value num' }, `${cf.rule503020.needsPct}%`), el('div', { className: 'cycle-sub num' }, fmt(cf.rule503020.needs))),
          el('div', { className: 'stat-box' }, el('div', { className: 'stat-label' }, 'Wants (30%)'), el('div', { className: 'stat-value num' }, `${cf.rule503020.wantsPct}%`), el('div', { className: 'cycle-sub num' }, fmt(cf.rule503020.wants))),
          el('div', { className: 'stat-box' }, el('div', { className: 'stat-label' }, 'Savings (20%)'), el('div', { className: 'stat-value num' }, `${cf.rule503020.savingsPct}%`), el('div', { className: 'cycle-sub num' }, fmt(cf.rule503020.savings)))
        )
      )
    );

    // 3. Budget vs Actual
    if (report.budgetVsActual.length > 0) {
      bodyRoot.appendChild(
        el(
          'div',
          { className: 'card', style: { marginTop: '12px' } },
          el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Budget vs actual'),
          el(
            'div',
            { className: 'data-table-wrap' },
            el(
              'table',
              { className: 'data-table' },
              el('thead', null, el('tr', null, el('th', null, 'Budget'), el('th', null, 'Cycle'), el('th', { className: 'num' }, 'Spent'), el('th', { className: 'num' }, 'Limit'), el('th', null, 'Status'))),
              el(
                'tbody',
                null,
                report.budgetVsActual.map((row) =>
                  el(
                    'tr',
                    null,
                    el('td', null, row.name),
                    el('td', null, row.cycleLabel),
                    el('td', { className: 'num' }, fmt(row.spent)),
                    el('td', { className: 'num' }, fmt(row.limit)),
                    el('td', null, renderStatusChip(row.status))
                  )
                )
              )
            )
          )
        )
      );
    }

    // 4. Calendar Heatmap + Under-budget streak + Days over/under (arranged strictly by billing cycle)
    const dp = report.dailyPerf;
    const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const leadingSpacers = dp.days.length > 0 ? dp.days[0].weekday : 0;
    const spansTwoMonths = dp.days.length > 1 && dp.days[0].date.slice(0, 7) !== dp.days.at(-1).date.slice(0, 7);

    const periodBanner = el(
      'div',
      { className: 'cycle-sub num', style: { marginBottom: '10px' } },
      report.period.startDate && report.period.endDate
        ? `Billing cycle range: ${formatDisplayDate(report.period.startDate, settings.locale, { day: 'numeric', month: 'short', year: 'numeric' })} – ${formatDisplayDate(report.period.endDate, settings.locale, { day: 'numeric', month: 'short', year: 'numeric' })}`
        : `Range: ${report.period.label}`
    );

    bodyRoot.prepend(periodBanner);

    bodyRoot.appendChild(
      el(
        'div',
        { className: 'card', style: { marginTop: '12px' } },
        el(
          'div',
          { className: 'hero-top' },
          el('h2', { style: { margin: '0', fontSize: '0.96rem' } }, `Daily heatmap · ${report.focusCycle.label}`),
          el('span', { className: 'cycle-sub num' }, `Streak: ${dp.currentStreak}d (best ${dp.bestStreak}d)`)
        ),
        el('div', { className: 'cycle-sub num', style: { marginTop: '4px' } }, `${report.focusCycle.rangeLabel} · Under: ${dp.daysUnder} · Over: ${dp.daysOver} · Tap a day`),
        el(
          'div',
          { className: 'heatmap-weekdays', 'aria-hidden': 'true' },
          weekdayNames.map((wd) => el('span', { className: 'heatmap-weekday' }, wd))
        ),
        el(
          'div',
          { className: 'heatmap-grid' },
          Array.from({ length: leadingSpacers }, () => el('div', { className: 'heatmap-spacer', 'aria-hidden': 'true' })),
          dp.days.map((d, idx) => {
            const cls =
              d.status === 'over'
                ? 'is-danger'
                : d.status === 'near'
                  ? 'is-warn'
                  : d.status === 'under'
                    ? 'is-ok'
                    : '';
            const showMonthTag = spansTwoMonths && (idx === 0 || d.dayNum === 1);
            const dayTag = showMonthTag
              ? formatDisplayDate(d.date, settings.locale, { day: 'numeric', month: 'short' })
              : String(d.dayNum);
            return el(
              'button',
              {
                type: 'button',
                className: `heatmap-cell num ${cls} ${selectedHeatmapDate === d.date ? 'is-selected' : ''}`,
                'aria-label': `${d.date}, spent ${fmt(d.spend)}`,
                onClick: () => {
                  selectedHeatmapDate = d.date;
                  renderHeatmapDetail();
                },
              },
              el('strong', { className: showMonthTag ? 'heatmap-day-tag' : '' }, dayTag),
              d.spend > 0 ? el('span', { style: { fontSize: '0.64rem' } }, formatCompactMoney(d.spend, { ...settings, symbol: false })) : null
            );
          })
        ),
        heatmapDetail
      )
    );
    renderHeatmapDetail();

    // 5. Cash Flow Trend & Category Breakdown Charts (with table alternatives)
    bodyRoot.appendChild(
      el(
        'div',
        { className: 'card', style: { marginTop: '12px' } },
        el('h2', { style: { margin: '0 0 4px', fontSize: '0.96rem' } }, 'Cycle-to-cycle cash flow (last 6 cycles)'),
        el('div', { className: 'chart-box' }, cashFlowCanvas),
        el(
          'details',
          { className: 'details-box' },
          el('summary', null, 'View cash flow table'),
          el(
            'div',
            { className: 'data-table-wrap' },
            el(
              'table',
              { className: 'data-table' },
              el('thead', null, el('tr', null, el('th', null, 'Cycle'), el('th', { className: 'num' }, 'Income'), el('th', { className: 'num' }, 'Expense'), el('th', { className: 'num' }, 'Net'))),
              el(
                'tbody',
                null,
                report.cycleComparison.map((c) =>
                  el('tr', null, el('td', null, c.label), el('td', { className: 'num' }, fmt(c.income)), el('td', { className: 'num' }, fmt(c.expense)), el('td', { className: 'num' }, fmt(c.net)))
                )
              )
            )
          )
        )
      ),
      el(
        'div',
        { className: 'card', style: { marginTop: '12px' } },
        el('h2', { style: { margin: '0 0 4px', fontSize: '0.96rem' } }, 'Category breakdown'),
        report.categoryBreakdown.length > 0 ? el('div', { className: 'chart-box' }, catCanvas) : null,
        el(
          'div',
          { className: 'data-table-wrap' },
          el(
            'table',
            { className: 'data-table' },
            el('thead', null, el('tr', null, el('th', null, 'Category'), el('th', null, 'Group'), el('th', { className: 'num' }, 'Amount'), el('th', { className: 'num' }, 'Share'))),
            el(
              'tbody',
              null,
              report.categoryBreakdown.map((c) =>
                el('tr', null, el('td', null, c.name), el('td', null, c.group), el('td', { className: 'num' }, fmt(c.amount)), el('td', { className: 'num' }, `${c.sharePct}%`))
              )
            )
          )
        )
      ),
      el(
        'div',
        { className: 'card', style: { marginTop: '12px' } },
        el('h2', { style: { margin: '0 0 4px', fontSize: '0.96rem' } }, 'Weekday spending pattern'),
        el('div', { className: 'chart-box' }, weekdayCanvas),
        el('div', { className: 'cycle-sub num' }, report.weekdayPattern.map((w) => `${w.label}: ${fmt(w.amount)}`).join(' · '))
      ),
      el(
        'div',
        { className: 'card', style: { marginTop: '12px' } },
        el('h2', { style: { margin: '0 0 4px', fontSize: '0.96rem' } }, 'Net worth over time'),
        el('div', { className: 'chart-box' }, netWorthCanvas),
        el('div', { className: 'cycle-sub num' }, report.netWorthSeries.map((n) => `${n.label}: ${fmt(n.netWorth)}`).join(' · '))
      )
    );

    // 6. Top payees, By account, By tag
    bodyRoot.appendChild(
      el(
        'div',
        { className: 'filter-grid', style: { marginTop: '12px' } },
        el(
          'div',
          { className: 'card' },
          el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Top payees'),
          report.topPayees.length === 0
            ? el('div', { className: 'cycle-sub' }, 'No expense payees in range.')
            : report.topPayees.map((p) =>
                el('div', { className: 'kv-row' }, el('span', null, p.payee), el('strong', { className: 'num' }, fmt(p.amount)))
              )
        ),
        el(
          'div',
          { className: 'card' },
          el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Spend by account'),
          report.byAccount.length === 0
            ? el('div', { className: 'cycle-sub' }, 'No expenses in range.')
            : report.byAccount.map((a) =>
                el('div', { className: 'kv-row' }, el('span', null, a.accountName), el('strong', { className: 'num' }, fmt(a.amount)))
              ),
          report.byTag.length > 0
            ? [
                el('h3', { style: { margin: '14px 0 6px', fontSize: '0.88rem' } }, 'By tag'),
                report.byTag.map((t) =>
                  el('div', { className: 'kv-row' }, el('span', null, `#${t.tag}`), el('strong', { className: 'num' }, fmt(t.amount)))
                ),
              ]
            : null
        )
      )
    );

    // 7. Credit cards, Rent/HRA, Goals & Debts
    if (report.creditCards.length > 0) {
      bodyRoot.appendChild(
        el(
          'div',
          { className: 'card', style: { marginTop: '12px' } },
          el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Credit card utilisation'),
          report.creditCards.map((cc) =>
            el('div', { className: 'kv-row' }, el('span', null, cc.name), el('strong', { className: 'num' }, `${fmt(cc.used)} / ${fmt(cc.limit)} (${cc.utilPct}%)`))
          )
        )
      );
    }

    if (report.rentHraSummary.lease || report.rentHraSummary.byFinancialYear.length > 0) {
      bodyRoot.appendChild(
        el(
          'div',
          { className: 'card', style: { marginTop: '12px' } },
          el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Rent & HRA summary (Indian FY)'),
          report.rentHraSummary.lease?.landlordName
            ? el('div', { className: 'cycle-sub', style: { marginBottom: '6px' } }, `Landlord: ${report.rentHraSummary.lease.landlordName}${report.rentHraSummary.lease.landlordPan ? ` · PAN ${report.rentHraSummary.lease.landlordPan}` : ''}`)
            : null,
          report.rentHraSummary.byFinancialYear.length === 0
            ? el('div', { className: 'cycle-sub' }, 'No rent payments logged in selected range.')
            : report.rentHraSummary.byFinancialYear.map((fy) =>
                el('div', { className: 'kv-row' }, el('span', null, `${fy.fy} (${fy.payments} payments)`), el('strong', { className: 'num' }, fmt(fy.totalRent)))
              )
        )
      );
    }

    if (report.goalsStatus.length > 0 || report.debtsStatus.length > 0) {
      bodyRoot.appendChild(
        el(
          'div',
          { className: 'filter-grid', style: { marginTop: '12px' } },
          report.goalsStatus.length > 0
            ? el(
                'div',
                { className: 'card' },
                el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Goals'),
                report.goalsStatus.map((g) =>
                  el('div', { className: 'kv-row' }, el('span', null, g.name), el('strong', { className: 'num' }, `${fmt(g.saved)} / ${fmt(g.target)} (${g.pct}%)`))
                )
              )
            : null,
          report.debtsStatus.length > 0
            ? el(
                'div',
                { className: 'card' },
                el('h2', { style: { margin: '0 0 8px', fontSize: '0.96rem' } }, 'Debts'),
                report.debtsStatus.map((d) =>
                  el('div', { className: 'kv-row' }, el('span', null, `${d.person} (${d.direction})`), el('strong', { className: 'num' }, d.settled ? 'Settled' : `${fmt(d.remaining)} left`))
                )
              )
            : null
        )
      );
    }

    // 8. Full filtered ledger
    const catMap = new Map(categories.map((c) => [c.id, c.name]));
    const accMap = new Map(accounts.map((a) => [a.id, a.name]));
    bodyRoot.appendChild(
      el(
        'div',
        { className: 'card', style: { marginTop: '12px' } },
        el(
          'details',
          { className: 'details-box' },
          el('summary', null, `Full filtered ledger (${report.filteredRecords.length} records)`),
          el(
            'div',
            { className: 'data-table-wrap' },
            el(
              'table',
              { className: 'data-table' },
              el('thead', null, el('tr', null, el('th', null, 'Date'), el('th', null, 'Type'), el('th', null, 'Category'), el('th', null, 'Account'), el('th', null, 'Payee'), el('th', { className: 'num' }, 'Amount'))),
              el(
                'tbody',
                null,
                report.filteredRecords.slice(0, 200).map((r) =>
                  el(
                    'tr',
                    null,
                    el('td', { className: 'num' }, r.date),
                    el('td', null, r.type),
                    el('td', null, r.categoryId ? (catMap.get(r.categoryId) || '') : 'Transfer'),
                    el('td', null, accMap.get(r.accountId) || ''),
                    el('td', null, r.payee || ''),
                    el('td', { className: 'num' }, fmt(r.amount))
                  )
                )
              )
            )
          )
        )
      )
    );

    // Draw Chart.js charts
    const ChartLib = globalThis.Chart;
    if (ChartLib) {
      const style = getComputedStyle(document.documentElement);
      const accent = style.getPropertyValue('--accent').trim() || '#0f766e';
      const ok = style.getPropertyValue('--ok').trim() || '#15803d';
      const danger = style.getPropertyValue('--danger').trim() || '#b91c1c';

      activeCharts.push(
        new ChartLib(cashFlowCanvas.getContext('2d'), {
          type: 'bar',
          data: {
            labels: report.cycleComparison.map((c) => c.label),
            datasets: [
              { label: 'Income', data: report.cycleComparison.map((c) => toRupees(c.income)), backgroundColor: ok, borderRadius: 4 },
              { label: 'Expense', data: report.cycleComparison.map((c) => toRupees(c.expense)), backgroundColor: danger, borderRadius: 4 },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: 'bottom' } },
            scales: { y: { beginAtZero: true, ticks: { callback: (v) => formatCompactMoney(Math.round(v * 100), settings) } } },
          },
        })
      );

      if (report.categoryBreakdown.length > 0) {
        const topCats = report.categoryBreakdown.slice(0, 8);
        activeCharts.push(
          new ChartLib(catCanvas.getContext('2d'), {
            type: 'bar',
            data: {
              labels: topCats.map((c) => c.name),
              datasets: [{ label: 'Spent', data: topCats.map((c) => toRupees(c.amount)), backgroundColor: accent, borderRadius: 4 }],
            },
            options: {
              indexAxis: 'y',
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { display: false } },
              scales: { x: { beginAtZero: true, ticks: { callback: (v) => formatCompactMoney(Math.round(v * 100), settings) } } },
            },
          })
        );
      }

      activeCharts.push(
        new ChartLib(weekdayCanvas.getContext('2d'), {
          type: 'bar',
          data: {
            labels: report.weekdayPattern.map((w) => w.label),
            datasets: [{ label: 'Spend', data: report.weekdayPattern.map((w) => toRupees(w.amount)), backgroundColor: accent, borderRadius: 4 }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: { y: { beginAtZero: true, ticks: { callback: (v) => formatCompactMoney(Math.round(v * 100), settings) } } },
          },
        })
      );

      activeCharts.push(
        new ChartLib(netWorthCanvas.getContext('2d'), {
          type: 'line',
          data: {
            labels: report.netWorthSeries.map((n) => n.label),
            datasets: [{ label: 'Net worth', data: report.netWorthSeries.map((n) => toRupees(n.netWorth)), borderColor: accent, tension: 0.2 }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: { y: { ticks: { callback: (v) => formatCompactMoney(Math.round(v * 100), settings) } } },
          },
        })
      );
    }
  }

  const presetSelect = el(
    'select',
    {
      className: 'select',
      'aria-label': 'Report period',
      onChange: (e) => {
        filter.preset = e.target.value;
        if (filter.preset === 'custom' || filter.preset === 'chosen_cycle') {
          filter.showMoreFilters = true;
          renderExtraFilters();
        }
        renderBody();
      },
    },
    [
      ['this_cycle', 'This cycle'],
      ['prev_cycle', 'Previous cycle'],
      ['last_3', 'Last 3 cycles'],
      ['last_6', 'Last 6 cycles'],
      ['last_12', 'Last 12 cycles'],
      ['chosen_cycle', 'Chosen cycle'],
      ['ytd', 'Year to date'],
      ['indian_fy', 'Indian FY (Apr–Mar)'],
      ['all', 'All time'],
      ['custom', 'Custom range'],
    ].map(([val, label]) => el('option', { value: val, selected: filter.preset === val }, label))
  );

  clear(container);
  container.appendChild(
    el(
      'div',
      null,
      el(
        'div',
        { className: 'page-header' },
        el('h1', { className: 'page-title' }, 'Reports'),
        el(
          'div',
          { className: 'no-print', style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: () => {
                const rep = buildFullReport({ records, accounts, categories, budgets, settings, todayStr: today, filter: buildFilterPayload() });
                const csv = exportRecordsToCsv(rep.filteredRecords, accounts, categories);
                triggerDownload(`mh-wallet-ledger-${today}.csv`, csv, 'text/csv;charset=utf-8');
                showToast(`Exported ${rep.filteredRecords.length} records to CSV.`);
              },
            },
            icon('download'),
            'CSV'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: async () => {
                const backup = await exportBackup(repo);
                triggerDownload(`mh-wallet-${today}.backup.json`, JSON.stringify(backup, null, 2), 'application/json');
                showToast('Downloaded JSON backup.');
              },
            },
            icon('backup'),
            'JSON'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: () => window.print(),
            },
            icon('print'),
            'Print / PDF'
          )
        )
      ),
      el(
        'div',
        { className: 'card no-print', style: { marginBottom: '12px' } },
        el(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
          presetSelect,
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary',
              onClick: () => {
                filter.showMoreFilters = !filter.showMoreFilters;
                renderExtraFilters();
              },
            },
            icon('tune'),
            'Filters'
          )
        ),
        extraFiltersWrap
      ),
      bodyRoot
    )
  );

  renderBody();
}

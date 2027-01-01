/**
 * Pure recurrence, credit-card billing cycle, and duplicate-log prevention helpers (Section 4.6).
 * No DOM, no storage.
 */

import {
  addDays,
  addMonthsClamped,
  compareDates,
  daysInMonth,
  formatDate,
  parseDate,
  shiftYearMonth,
} from './dates.js';

/**
 * Advances a dueDate by one recurrence interval, preserving anchorDay and clamping
 * to real month lengths (e.g. 31 Jan -> 28 Feb -> 31 Mar; 29 Feb on leap years).
 * Returns null for 'once'.
 * @param {string} dueDate 'YYYY-MM-DD'
 * @param {'once'|'weekly'|'monthly'|'quarterly'|'yearly'} recurrence
 * @param {number} [anchorDay]
 * @returns {string|null}
 */
export function getNextDueDate(dueDate, recurrence, anchorDay) {
  const { day } = parseDate(dueDate);
  const anchor = anchorDay ?? day;

  switch (recurrence) {
    case 'once':
      return null;
    case 'weekly':
      return addDays(dueDate, 7);
    case 'monthly':
      return addMonthsClamped(dueDate, 1, anchor);
    case 'quarterly':
      return addMonthsClamped(dueDate, 3, anchor);
    case 'yearly':
      return addMonthsClamped(dueDate, 12, anchor);
    default:
      return null;
  }
}

/**
 * Returns the next occurrence of a monthly day-of-month (clamped to month length)
 * on or after referenceDateStr.
 * @param {number} dayOfMonth 1..31
 * @param {string} referenceDateStr 'YYYY-MM-DD'
 * @returns {string|null}
 */
export function getNextMonthlyDay(dayOfMonth, referenceDateStr) {
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return null;
  const { year, month } = parseDate(referenceDateStr);
  const thisMonthCandidate = formatDate(year, month, Math.min(dayOfMonth, daysInMonth(year, month)));
  if (compareDates(thisMonthCandidate, referenceDateStr) >= 0) {
    return thisMonthCandidate;
  }
  const next = shiftYearMonth(year, month, 1);
  return formatDate(next.year, next.month, Math.min(dayOfMonth, daysInMonth(next.year, next.month)));
}

/**
 * Computes next statement date and next payment due date for a credit card
 * using real month lengths.
 * @param {number|null} statementDay
 * @param {number|null} dueDay
 * @param {string} todayStr
 * @returns {{ nextStatementDate: string|null, nextDueDate: string|null }}
 */
export function computeCreditCardDates(statementDay, dueDay, todayStr) {
  const nextStatementDate = getNextMonthlyDay(statementDay, todayStr);
  const nextDueDate = getNextMonthlyDay(dueDay, todayStr);
  return { nextStatementDate, nextDueDate };
}

/**
 * Checks whether a planned bill occurrence has already been logged in records,
 * preventing logging the same due item twice.
 * @param {string} plannedId
 * @param {string} dueDate
 * @param {Array<object>} records
 * @returns {boolean}
 */
export function isBillOccurrenceAlreadyLogged(plannedId, dueDate, records) {
  const expectedKey = `${plannedId}@${dueDate}`;
  return records.some(
    (r) =>
      !r.deletedAt &&
      (r.plannedOccurrenceKey === expectedKey ||
        (r.plannedId === plannedId && r.date === dueDate))
  );
}

/**
 * Checks whether rent has already been logged in the given cycle.
 * @param {{ startDate: string, endDate: string }} cycle
 * @param {Array<object>} records
 * @param {string|null} rentCategoryId
 * @returns {object|null} Existing rent record if found
 */
export function findRentRecordInCycle(cycle, records, rentCategoryId = null) {
  return (
    records.find(
      (r) =>
        !r.deletedAt &&
        r.type === 'expense' &&
        compareDates(r.date, cycle.startDate) >= 0 &&
        compareDates(r.date, cycle.endDate) <= 0 &&
        ((rentCategoryId && r.categoryId === rentCategoryId) ||
          (r.tags || []).some((t) => t.toLowerCase() === 'rent'))
    ) || null
  );
}

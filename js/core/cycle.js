/**
 * Pure billing/budget cycle utilities for MH Wallet v2.
 * Supports cycleStartDay 1..28, deriving exact cycle dates and real day counts (28..31).
 */

import {
  addDays,
  compareDates,
  daysInMonth,
  diffDays,
  formatDate,
  formatDisplayDate,
  inclusiveDays,
  parseDate,
  shiftYearMonth,
} from './dates.js';

/**
 * Validates cycleStartDay is an integer in 1..28.
 * @param {number} cycleStartDay
 * @returns {number}
 */
export function assertCycleStartDay(cycleStartDay) {
  if (!Number.isInteger(cycleStartDay) || cycleStartDay < 1 || cycleStartDay > 28) {
    throw new RangeError(`cycleStartDay must be an integer between 1 and 28, got ${cycleStartDay}`);
  }
  return cycleStartDay;
}

/**
 * Builds a Cycle object given its start year, start month, and cycleStartDay.
 * @param {number} startYear
 * @param {number} startMonth 1..12
 * @param {number} cycleStartDay 1..28
 * @param {string} [locale='en-IN']
 * @returns {{
 *   id: string,
 *   startDate: string,
 *   endDate: string,
 *   days: number,
 *   cycleStartDay: number,
 *   startYear: number,
 *   startMonth: number,
 *   label: string,
 *   rangeLabel: string
 * }}
 */
export function buildCycle(startYear, startMonth, cycleStartDay = 1, locale = 'en-IN') {
  assertCycleStartDay(cycleStartDay);

  const startDate = formatDate(startYear, startMonth, cycleStartDay);
  let endDate;

  if (cycleStartDay === 1) {
    endDate = formatDate(startYear, startMonth, daysInMonth(startYear, startMonth));
  } else {
    const next = shiftYearMonth(startYear, startMonth, 1);
    const nextStart = formatDate(next.year, next.month, cycleStartDay);
    endDate = addDays(nextStart, -1);
  }

  const days = inclusiveDays(startDate, endDate);
  const startParts = parseDate(startDate);
  const endParts = parseDate(endDate);

  let label;
  let rangeLabel;

  if (cycleStartDay === 1) {
    label = formatDisplayDate(startDate, locale, { month: 'long', year: 'numeric' });
    rangeLabel = `${formatDisplayDate(startDate, locale, { day: 'numeric', month: 'short' })} – ${formatDisplayDate(endDate, locale, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  } else if (startParts.year === endParts.year) {
    const startShort = formatDisplayDate(startDate, locale, { day: 'numeric', month: 'short' });
    const endShort = formatDisplayDate(endDate, locale, { day: 'numeric', month: 'short' });
    label = `${startShort} – ${endShort} ${endParts.year}`;
    rangeLabel = label;
  } else {
    const startWithYear = formatDisplayDate(startDate, locale, { day: 'numeric', month: 'short', year: 'numeric' });
    const endWithYear = formatDisplayDate(endDate, locale, { day: 'numeric', month: 'short', year: 'numeric' });
    label = `${startWithYear} – ${endWithYear}`;
    rangeLabel = label;
  }

  return {
    id: startDate,
    startDate,
    endDate,
    days,
    cycleStartDay,
    startYear,
    startMonth,
    label,
    rangeLabel,
  };
}

/**
 * Returns the cycle containing dateStr for the given cycleStartDay (1..28).
 * @param {string} dateStr 'YYYY-MM-DD'
 * @param {number} [cycleStartDay=1]
 * @param {string} [locale='en-IN']
 * @returns {ReturnType<typeof buildCycle>}
 */
export function getCycleForDate(dateStr, cycleStartDay = 1, locale = 'en-IN') {
  assertCycleStartDay(cycleStartDay);
  const { year, month, day } = parseDate(dateStr);

  if (day >= cycleStartDay) {
    return buildCycle(year, month, cycleStartDay, locale);
  }
  const prev = shiftYearMonth(year, month, -1);
  return buildCycle(prev.year, prev.month, cycleStartDay, locale);
}

/**
 * Returns a cycle shifted by offset months from the given cycle (-1 = previous, +1 = next).
 * @param {ReturnType<typeof buildCycle>} cycle
 * @param {number} offset
 * @param {string} [locale='en-IN']
 * @returns {ReturnType<typeof buildCycle>}
 */
export function getCycleByOffset(cycle, offset, locale = 'en-IN') {
  if (!Number.isInteger(offset)) {
    throw new TypeError(`offset must be an integer, got ${offset}`);
  }
  const shifted = shiftYearMonth(cycle.startYear, cycle.startMonth, offset);
  return buildCycle(shifted.year, shifted.month, cycle.cycleStartDay, locale);
}

/**
 * Returns the immediately preceding cycle.
 * @param {ReturnType<typeof buildCycle>} cycle
 * @param {string} [locale='en-IN']
 */
export function getPreviousCycle(cycle, locale = 'en-IN') {
  return getCycleByOffset(cycle, -1, locale);
}

/**
 * Returns the immediately following cycle.
 * @param {ReturnType<typeof buildCycle>} cycle
 * @param {string} [locale='en-IN']
 */
export function getNextCycle(cycle, locale = 'en-IN') {
  return getCycleByOffset(cycle, 1, locale);
}

/**
 * Returns an array of `count` cycles ending at referenceCycle (chronological: oldest -> newest).
 * If includeCurrent is false, returns the `count` full cycles immediately BEFORE referenceCycle.
 * @param {string} referenceDateStr
 * @param {number} cycleStartDay
 * @param {number} count
 * @param {boolean} [includeCurrent=true]
 * @param {string} [locale='en-IN']
 */
export function getRecentCycles(
  referenceDateStr,
  cycleStartDay = 1,
  count = 6,
  includeCurrent = true,
  locale = 'en-IN'
) {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`count must be a non-negative integer, got ${count}`);
  }
  const current = getCycleForDate(referenceDateStr, cycleStartDay, locale);
  const cycles = [];
  const endOffset = includeCurrent ? 0 : -1;
  const startOffset = endOffset - (count - 1);
  for (let offset = startOffset; offset <= endOffset; offset++) {
    cycles.push(getCycleByOffset(current, offset, locale));
  }
  return cycles;
}

/**
 * Returns whether a cycle is 'past', 'current', or 'future' relative to todayStr.
 * @param {{ startDate: string, endDate: string }} cycle
 * @param {string} todayStr
 * @returns {'past'|'current'|'future'}
 */
export function getCycleTemporalState(cycle, todayStr) {
  if (compareDates(todayStr, cycle.startDate) < 0) return 'future';
  if (compareDates(todayStr, cycle.endDate) > 0) return 'past';
  return 'current';
}

/**
 * Returns 1-indexed day position `i` of todayStr inside a date window (or cycle).
 * Returns 0 if todayStr is before startDate, and totalDays if todayStr is after endDate.
 * @param {{ startDate: string, endDate: string, days?: number }} window
 * @param {string} todayStr
 * @returns {number}
 */
export function getCycleDayPosition(window, todayStr) {
  const totalDays = window.days ?? inclusiveDays(window.startDate, window.endDate);
  if (compareDates(todayStr, window.startDate) < 0) return 0;
  if (compareDates(todayStr, window.endDate) > 0) return totalDays;
  return diffDays(window.startDate, todayStr) + 1;
}

/**
 * Enumerates all 'YYYY-MM-DD' dates inside a cycle (or start/end range), inclusive.
 * @param {{ startDate: string, endDate: string }} cycle
 * @returns {string[]}
 */
export function listCycleDates(cycle) {
  const total = inclusiveDays(cycle.startDate, cycle.endDate);
  const dates = [];
  for (let idx = 0; idx < total; idx++) {
    dates.push(addDays(cycle.startDate, idx));
  }
  return dates;
}

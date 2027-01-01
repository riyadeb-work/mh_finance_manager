/**
 * Pure local calendar date utilities for MH Wallet v2.
 * All dates are represented as 'YYYY-MM-DD' strings.
 * NEVER calls new Date('YYYY-MM-DD'); all parsing uses explicit integer parts.
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/**
 * Returns true if the given year is a Gregorian leap year.
 * @param {number} year
 * @returns {boolean}
 */
export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Returns the number of calendar days in the given month (1-12).
 * @param {number} year
 * @param {number} month 1..12
 * @returns {number} 28..31
 */
export function daysInMonth(year, month) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Invalid year/month: ${year}-${month}`);
  }
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

/**
 * Checks whether a string is a valid calendar 'YYYY-MM-DD' date.
 * @param {unknown} str
 * @returns {boolean}
 */
export function isValidDateStr(str) {
  if (typeof str !== 'string') return false;
  const m = DATE_RE.exec(str);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return false;
  const maxDay = daysInMonth(year, month);
  return day >= 1 && day <= maxDay;
}

/**
 * Parses a 'YYYY-MM-DD' string into { year, month, day } (1-indexed month and day).
 * @param {string} str
 * @returns {{ year: number, month: number, day: number }}
 */
export function parseDate(str) {
  if (!isValidDateStr(str)) {
    throw new RangeError(`Invalid YYYY-MM-DD date string: "${str}"`);
  }
  const m = DATE_RE.exec(str);
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
}

/**
 * Formats integer (year, month, day) into 'YYYY-MM-DD'.
 * @param {number} year
 * @param {number} month 1..12
 * @param {number} day 1..31
 * @returns {string}
 */
export function formatDate(year, month, day) {
  if (!Number.isInteger(year) || year < 0 || year > 9999) {
    throw new RangeError(`Invalid year: ${year}`);
  }
  const maxDay = daysInMonth(year, month);
  if (!Number.isInteger(day) || day < 1 || day > maxDay) {
    throw new RangeError(`Invalid day ${day} for ${year}-${month}`);
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Returns today's local date as 'YYYY-MM-DD' from a Date object (defaults to now).
 * @param {Date} [now=new Date()]
 * @returns {string}
 */
export function todayStr(now = new Date()) {
  return formatDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/**
 * Converts a 'YYYY-MM-DD' string to UTC epoch milliseconds at 00:00:00 UTC.
 * Uses integer parts via Date.UTC so local DST never affects day math.
 * @param {string} dateStr
 * @returns {number}
 */
function toUtcMs(dateStr) {
  const { year, month, day } = parseDate(dateStr);
  return Date.UTC(year, month - 1, day);
}

/**
 * Adds deltaDays (positive or negative integer) to a 'YYYY-MM-DD' date.
 * @param {string} dateStr
 * @param {number} deltaDays
 * @returns {string}
 */
export function addDays(dateStr, deltaDays) {
  if (!Number.isInteger(deltaDays)) {
    throw new TypeError(`deltaDays must be an integer, got ${deltaDays}`);
  }
  const d = new Date(toUtcMs(dateStr) + deltaDays * MS_PER_DAY);
  return formatDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Returns the signed integer number of days from fromStr to toStr (to - from).
 * @param {string} fromStr
 * @param {string} toStr
 * @returns {number}
 */
export function diffDays(fromStr, toStr) {
  return Math.round((toUtcMs(toStr) - toUtcMs(fromStr)) / MS_PER_DAY);
}

/**
 * Returns the inclusive day count from startStr to endStr.
 * @param {string} startStr
 * @param {string} endStr
 * @returns {number}
 */
export function inclusiveDays(startStr, endStr) {
  return diffDays(startStr, endStr) + 1;
}

/**
 * Compares two valid 'YYYY-MM-DD' dates. Returns -1, 0, or 1.
 * @param {string} a
 * @param {string} b
 * @returns {-1|0|1}
 */
export function compareDates(a, b) {
  parseDate(a);
  parseDate(b);
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Returns true if dateStr is between startStr and endStr inclusive.
 * @param {string} dateStr
 * @param {string} startStr
 * @param {string} endStr
 * @returns {boolean}
 */
export function isBetween(dateStr, startStr, endStr) {
  return compareDates(dateStr, startStr) >= 0 && compareDates(dateStr, endStr) <= 0;
}

/**
 * Shifts (year, month) by deltaMonths (positive or negative).
 * @param {number} year
 * @param {number} month 1..12
 * @param {number} deltaMonths
 * @returns {{ year: number, month: number }}
 */
export function shiftYearMonth(year, month, deltaMonths) {
  if (!Number.isInteger(deltaMonths)) {
    throw new TypeError(`deltaMonths must be an integer, got ${deltaMonths}`);
  }
  const totalMonths = year * 12 + (month - 1) + deltaMonths;
  const newYear = Math.floor(totalMonths / 12);
  const newMonth = ((totalMonths % 12) + 12) % 12 + 1;
  return { year: newYear, month: newMonth };
}

/**
 * Adds deltaMonths to a date string while preserving anchorDay and clamping to month end.
 * Example: addMonthsClamped('2026-01-31', 1, 31) -> '2026-02-28'; +2 -> '2026-03-31'.
 * @param {string} dateStr
 * @param {number} deltaMonths
 * @param {number} [anchorDay] - defaults to dateStr's day
 * @returns {string}
 */
export function addMonthsClamped(dateStr, deltaMonths, anchorDay) {
  const { year, month, day } = parseDate(dateStr);
  const anchor = anchorDay ?? day;
  if (!Number.isInteger(anchor) || anchor < 1 || anchor > 31) {
    throw new RangeError(`anchorDay must be 1..31, got ${anchor}`);
  }
  const shifted = shiftYearMonth(year, month, deltaMonths);
  const clampedDay = Math.min(anchor, daysInMonth(shifted.year, shifted.month));
  return formatDate(shifted.year, shifted.month, clampedDay);
}

/**
 * Returns day of week: 0 (Sunday) through 6 (Saturday).
 * @param {string} dateStr
 * @returns {number}
 */
export function dayOfWeek(dateStr) {
  return new Date(toUtcMs(dateStr)).getUTCDay();
}

/**
 * Formats a 'YYYY-MM-DD' date for human display using local Date(y, m-1, d).
 * @param {string} dateStr
 * @param {string} [locale='en-IN']
 * @param {Intl.DateTimeFormatOptions} [options]
 * @returns {string}
 */
export function formatDisplayDate(
  dateStr,
  locale = 'en-IN',
  options = { day: 'numeric', month: 'short', year: 'numeric' }
) {
  const { year, month, day } = parseDate(dateStr);
  return new Intl.DateTimeFormat(locale, options).format(new Date(year, month - 1, day));
}

/**
 * Returns Indian Financial Year (April 1 to March 31) containing dateStr.
 * @param {string} dateStr
 * @returns {{ startYear: number, endYear: number, startDate: string, endDate: string, label: string }}
 */
export function getIndianFinancialYear(dateStr) {
  const { year, month } = parseDate(dateStr);
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;
  return {
    startYear,
    endYear,
    startDate: formatDate(startYear, 4, 1),
    endDate: formatDate(endYear, 3, 31),
    label: `FY ${startYear}-${String(endYear).slice(-2)}`,
  };
}

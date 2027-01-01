/**
 * Pure money utilities for MH Wallet v2.
 * All monetary amounts are stored and calculated as integer paise (1 INR = 100 paise).
 * Never perform arithmetic on floating-point rupees.
 */

export const DEFAULT_CURRENCY = 'INR';
export const DEFAULT_LOCALE = 'en-IN';

/**
 * Asserts that a value is a safe integer representing paise.
 * @param {number} value
 * @param {string} [label='amount']
 * @returns {number}
 */
export function assertPaise(value, label = 'amount') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new TypeError(`${label} must be a safe integer number of paise, got ${value}`);
  }
  return value === 0 ? 0 : value;
}

/**
 * Converts a rupee value (number or numeric string) into integer paise.
 * String inputs are parsed by decimal digits to avoid floating-point drift.
 * Numeric inputs use Math.round(value * 100) per migration/spec rules.
 * @param {number|string} rupees
 * @returns {number} integer paise
 */
export function toPaise(rupees) {
  if (typeof rupees === 'number') {
    if (!Number.isFinite(rupees)) {
      throw new RangeError(`Invalid rupee amount: ${rupees}`);
    }
    const result = Math.round(rupees * 100);
    return result === 0 ? 0 : result;
  }

  if (typeof rupees === 'string') {
    const parsed = parseMoneyInput(rupees);
    if (parsed === null) {
      throw new RangeError(`Invalid rupee string: "${rupees}"`);
    }
    return parsed;
  }

  throw new TypeError(`Expected number or string for rupees, got ${typeof rupees}`);
}

/**
 * Parses a user-entered money string (optional currency symbol, commas, sign) to integer paise.
 * Returns null if the input cannot be parsed cleanly.
 * @param {string} raw
 * @returns {number|null}
 */
export function parseMoneyInput(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[₹$€£,\s]/g, '');
  if (!cleaned) return null;

  const match = /^([+-])?(\d+)?(?:\.(\d*))?$/.exec(cleaned);
  if (!match) return null;

  const sign = match[1] === '-' ? -1 : 1;
  const wholePart = match[2] || '';
  const fracPart = match[3] || '';
  if (!wholePart && !fracPart) return null;

  const wholeNum = wholePart ? Number(wholePart) : 0;
  if (!Number.isSafeInteger(wholeNum)) return null;

  // Round fractional part beyond 2 digits cleanly
  let paiseFrac = 0;
  if (fracPart.length === 0) {
    paiseFrac = 0;
  } else if (fracPart.length === 1) {
    paiseFrac = Number(fracPart) * 10;
  } else if (fracPart.length === 2) {
    paiseFrac = Number(fracPart);
  } else {
    const firstTwo = Number(fracPart.slice(0, 2));
    const thirdDigit = Number(fracPart[2]);
    paiseFrac = thirdDigit >= 5 ? firstTwo + 1 : firstTwo;
  }

  const total = sign * (wholeNum * 100 + paiseFrac);
  if (!Number.isSafeInteger(total)) return null;
  return total === 0 ? 0 : total;
}

/**
 * Converts integer paise to a rupee number for display or external export only.
 * @param {number} paise
 * @returns {number}
 */
export function toRupees(paise) {
  assertPaise(paise, 'paise');
  return paise / 100;
}

/**
 * Sums an iterable of integer paise amounts.
 * @param {Iterable<number>} values
 * @returns {number}
 */
export function sumPaise(values) {
  let total = 0;
  for (const v of values) {
    total += assertPaise(v, 'sum element');
  }
  return total === 0 ? 0 : total;
}

/**
 * Adds two or more integer paise amounts.
 * @param {...number} values
 * @returns {number}
 */
export function addPaise(...values) {
  return sumPaise(values);
}

/**
 * Subtracts integer paise b from a.
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function subPaise(a, b) {
  const result = assertPaise(a, 'a') - assertPaise(b, 'b');
  return result === 0 ? 0 : result;
}

/**
 * Floors an integer paise value down to a whole rupee boundary (multiple of 100 paise).
 * @param {number} paise
 * @returns {number}
 */
export function floorToWholeRupee(paise) {
  assertPaise(paise, 'paise');
  const result = Math.floor(paise / 100) * 100;
  return result === 0 ? 0 : result;
}

/**
 * Divides a positive paise pool by a positive integer divisor and floors to a whole rupee.
 * Uses pure integer division semantics without floating-point rupee conversion.
 * @param {number} paise
 * @param {number} divisor
 * @returns {number} integer paise (multiple of 100)
 */
export function floorDivToWholeRupee(paise, divisor) {
  assertPaise(paise, 'paise');
  if (!Number.isInteger(divisor) || divisor <= 0) {
    throw new RangeError(`divisor must be a positive integer, got ${divisor}`);
  }
  const result = Math.floor(paise / (divisor * 100)) * 100;
  return result === 0 ? 0 : result;
}

const CURRENCY_SYMBOL_MAP = {
  '₹': 'INR',
  rs: 'INR',
  'rs.': 'INR',
  inr: 'INR',
  $: 'USD',
  usd: 'USD',
  '€': 'EUR',
  eur: 'EUR',
  '£': 'GBP',
  gbp: 'GBP',
  '¥': 'JPY',
  jpy: 'JPY',
};

/**
 * Normalizes legacy currency symbols (e.g. '₹', 'Rs.') or lowercase codes to an ISO 4217 code.
 * Falls back to 'INR' if the value cannot be resolved to a valid 3-letter code.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeCurrencyCode(raw) {
  if (typeof raw !== 'string') return DEFAULT_CURRENCY;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_CURRENCY;
  const mapped = CURRENCY_SYMBOL_MAP[trimmed.toLowerCase()];
  if (mapped) return mapped;
  const upper = trimmed.toUpperCase();
  if (/^[A-Z]{3}$/.test(upper)) return upper;
  return DEFAULT_CURRENCY;
}

const formatterCache = new Map();

function getFormatter(locale, currency, minFrac, maxFrac, showSymbol) {
  const safeCurrency = normalizeCurrencyCode(currency);
  const key = `${locale}|${safeCurrency}|${minFrac}|${maxFrac}|${showSymbol}`;
  let fmt = formatterCache.get(key);
  if (!fmt) {
    const opts = {
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    };
    if (showSymbol) {
      opts.style = 'currency';
      opts.currency = safeCurrency;
    } else {
      opts.style = 'decimal';
    }
    try {
      fmt = new Intl.NumberFormat(locale, opts);
    } catch {
      opts.currency = DEFAULT_CURRENCY;
      fmt = new Intl.NumberFormat(locale, opts);
    }
    formatterCache.set(key, fmt);
  }
  return fmt;
}

/**
 * Formats integer paise using Indian digit grouping by default.
 * @param {number} paise
 * @param {object} [options]
 * @param {string} [options.currency='INR']
 * @param {string} [options.locale='en-IN']
 * @param {'auto'|boolean} [options.decimals='auto'] - 'auto' hides .00 for whole rupees
 * @param {boolean} [options.symbol=true] - whether to include currency symbol
 * @param {boolean} [options.showSign=false] - prefix positive numbers with '+'
 * @returns {string}
 */
export function formatMoney(
  paise,
  {
    currency = DEFAULT_CURRENCY,
    locale = DEFAULT_LOCALE,
    decimals = 'auto',
    symbol = true,
    showSign = false,
  } = {}
) {
  assertPaise(paise, 'paise');
  const isNegative = paise < 0;
  const absPaise = Math.abs(paise);
  const hasCents = absPaise % 100 !== 0;

  let minFrac = 0;
  let maxFrac = 0;
  let valueToFormat = absPaise / 100;

  if (decimals === true || (decimals === 'auto' && hasCents)) {
    minFrac = 2;
    maxFrac = 2;
  } else if (decimals === false) {
    valueToFormat = Math.round(absPaise / 100);
  }

  const formatted = getFormatter(locale, currency, minFrac, maxFrac, symbol).format(valueToFormat);
  if (isNegative) return `-${formatted}`;
  if (showSign && paise > 0) return `+${formatted}`;
  return formatted;
}

/**
 * Formats integer paise compactly for chart axes (Indian scale: k, L, Cr for en-IN).
 * @param {number} paise
 * @param {object} [options]
 * @param {string} [options.currency='INR']
 * @param {string} [options.locale='en-IN']
 * @param {boolean} [options.symbol=true]
 * @returns {string}
 */
export function formatCompactMoney(
  paise,
  { currency = DEFAULT_CURRENCY, locale = DEFAULT_LOCALE, symbol = true } = {}
) {
  assertPaise(paise, 'paise');
  const sign = paise < 0 ? '-' : '';
  const absRupees = Math.abs(paise) / 100;
  const safeCurrency = normalizeCurrencyCode(currency);
  const prefix = symbol ? (safeCurrency === 'INR' ? '₹' : `${safeCurrency} `) : '';

  if (locale.startsWith('en-IN')) {
    if (absRupees >= 1e7) {
      const val = +(absRupees / 1e7).toFixed(1);
      return `${sign}${prefix}${val}Cr`;
    }
    if (absRupees >= 1e5) {
      const val = +(absRupees / 1e5).toFixed(1);
      return `${sign}${prefix}${val}L`;
    }
    if (absRupees >= 1e3) {
      const val = +(absRupees / 1e3).toFixed(1);
      return `${sign}${prefix}${val}k`;
    }
  } else if (absRupees >= 1e6) {
    return `${sign}${prefix}${+(absRupees / 1e6).toFixed(1)}M`;
  } else if (absRupees >= 1e3) {
    return `${sign}${prefix}${+(absRupees / 1e3).toFixed(1)}k`;
  }

  return formatMoney(paise, { currency, locale, symbol, decimals: 'auto' });
}

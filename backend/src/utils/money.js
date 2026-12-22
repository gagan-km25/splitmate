import { ApiError } from './errors.js';

// Upper bound for any single money value: 1e15 paise = ₹10,000,000,000,000.
// Comfortably inside Number.MAX_SAFE_INTEGER (about 9.007e15).
export const MAX_PAISE = 1_000_000_000_000_000;

const RUPEES_RE = /^\d{1,13}(\.\d{1,2})?$/;
const PERCENT_RE = /^\d{1,3}(\.\d{1,2})?$/;

function toTrimmedString(input, name) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new ApiError(400, `${name} must be a finite decimal value`);
    }
    return String(input);
  }
  if (typeof input === 'string') {
    return input.trim();
  }
  throw new ApiError(400, `${name} must be a decimal string like "19.99"`);
}

export function assertSafePaise(value, name = 'amount', { allowZero = true } = {}) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ApiError(400, `${name} must be an integer number of paise`);
  }
  if (value < 0 || (value === 0 && !allowZero)) {
    throw new ApiError(400, `${name} must be ${allowZero ? 'zero or positive' : 'greater than zero'}`);
  }
  if (value > MAX_PAISE) {
    throw new ApiError(400, `${name} exceeds the maximum supported value`);
  }
  return value;
}

// Strict decimal rupee parsing: "19.99" -> 1999, "1000" -> 100000, "19.5" -> 1950.
// Rejects signs, commas, exponents, more than 2 decimal places, and out-of-range values.
export function parseRupeesToPaise(input, name = 'amount') {
  const s = toTrimmedString(input, name);
  if (!RUPEES_RE.test(s)) {
    throw new ApiError(
      400,
      `${name} must be a rupee amount with at most 2 decimal places, like "19.99" (no sign, commas or exponents)`
    );
  }
  const [rupees, paiseFrac = ''] = s.split('.');
  const paise = Number(rupees) * 100 + Number(paiseFrac.padEnd(2, '0'));
  if (!Number.isSafeInteger(paise) || paise > MAX_PAISE || paise <= 0) {
    throw new ApiError(400, `${name} must be greater than zero and within the supported range`);
  }
  return paise;
}

// Percent strings become integer basis points: "33.33" -> 3333, "100" -> 10000.
export function parsePercentToBasisPoints(input, name = 'percent') {
  const s = toTrimmedString(input, name);
  if (!PERCENT_RE.test(s)) {
    throw new ApiError(400, `${name} must be between 0 and 100 with at most 2 decimal places`);
  }
  const [whole, frac = ''] = s.split('.');
  const bp = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (bp <= 0) {
    throw new ApiError(400, `${name} must be greater than 0`);
  }
  if (bp > 10000) {
    throw new ApiError(400, `${name} must not exceed 100`);
  }
  return bp;
}

export function formatPaiseINR(paise) {
  if (!Number.isSafeInteger(paise)) {
    throw new TypeError('formatPaiseINR expects an integer number of paise');
  }
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);
}

// Client-side twin of backend/src/utils/money.js. All rupee math is done on
// integer paise via strict string parsing — never floats.

export const MAX_PAISE = 1_000_000_000_000_000;

const RUPEES_RE = /^\d{1,13}(\.\d{1,2})?$/;
const PERCENT_RE = /^\d{1,3}(\.\d{1,2})?$/;

export class MoneyError extends Error {}

export function parseRupeesToPaise(input, name = 'amount') {
  let s;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new MoneyError(`${name} must be a finite decimal value`);
    s = String(input);
  } else if (typeof input === 'string') {
    s = input.trim();
  } else {
    throw new MoneyError(`${name} must be a decimal string like "19.99"`);
  }
  if (!RUPEES_RE.test(s)) {
    throw new MoneyError(
      `${name} must be a rupee amount with at most 2 decimal places, like "19.99" (no sign, commas or exponents)`
    );
  }
  const [rupees, paiseFrac = ''] = s.split('.');
  const paise = Number(rupees) * 100 + Number(paiseFrac.padEnd(2, '0'));
  if (!Number.isSafeInteger(paise) || paise > MAX_PAISE || paise <= 0) {
    throw new MoneyError(`${name} must be greater than zero and within the supported range`);
  }
  return paise;
}

export function parsePercentToBasisPoints(input, name = 'percent') {
  let s;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new MoneyError(`${name} must be a finite percentage`);
    s = String(input);
  } else if (typeof input === 'string') {
    s = input.trim();
  } else {
    throw new MoneyError(`${name} must be a percentage string like "33.33"`);
  }
  if (!PERCENT_RE.test(s)) {
    throw new MoneyError(`${name} must be between 0 and 100 with at most 2 decimal places`);
  }
  const [whole, frac = ''] = s.split('.');
  const bp = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (bp <= 0) throw new MoneyError(`${name} must be greater than 0`);
  if (bp > 10000) throw new MoneyError(`${name} must not exceed 100`);
  return bp;
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export function formatPaiseINR(paise) {
  if (!Number.isSafeInteger(paise)) throw new TypeError('formatPaiseINR expects integer paise');
  return inr.format(paise / 100);
}

export function paiseToRupeeString(paise) {
  if (!Number.isSafeInteger(paise)) throw new TypeError('paiseToRupeeString expects integer paise');
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function splitEqualPaise(amountPaise, userIds) {
  const ordered = [...userIds].sort((a, b) => a - b);
  const base = Math.floor(amountPaise / ordered.length);
  const remainder = amountPaise - base * ordered.length;
  return ordered.map((user_id, i) => ({
    user_id,
    share_paise: base + (i < remainder ? 1 : 0),
  }));
}

export function splitPercentPaise(amountPaise, entries) {
  const rows = entries.map((e) => ({ user_id: e.user_id, bp: parsePercentToBasisPoints(e.percent, 'percent') }));
  const bpSum = rows.reduce((acc, r) => acc + r.bp, 0);
  if (bpSum !== 10000) {
    throw new MoneyError(`Percentages must sum to exactly 100% (currently ${(bpSum / 100).toFixed(2)}%)`);
  }
  let allocated = 0n;
  const shares = new Map();
  for (const r of rows) {
    const share = Number((BigInt(amountPaise) * BigInt(r.bp)) / 10000n);
    shares.set(r.user_id, share);
    allocated += BigInt(share);
  }
  let remainder = amountPaise - Number(allocated);
  for (const r of [...rows].sort((a, b) => a.user_id - b.user_id)) {
    if (remainder <= 0) break;
    shares.set(r.user_id, shares.get(r.user_id) + 1);
    remainder -= 1;
  }
  return shares;
}

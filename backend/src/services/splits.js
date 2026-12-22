import { badRequest } from '../utils/errors.js';
import { assertSafePaise, parsePercentToBasisPoints } from '../utils/money.js';

function normalizeParticipants(participants, name) {
  if (!Array.isArray(participants) || participants.length === 0) {
    throw badRequest(`${name} must be a non-empty array`);
  }
  const seen = new Set();
  return participants.map((p) => {
    const userId = typeof p === 'object' && p !== null ? p.user_id : p;
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      throw badRequest(`${name} entries need a valid positive integer user_id`);
    }
    if (seen.has(userId)) {
      throw badRequest(`${name} contains a duplicate user_id`);
    }
    seen.add(userId);
    return userId;
  });
}

// Deterministic remainder distribution: +1 paise to the first `r` participants
// ordered by ascending user_id. Keeps sum(shares) === amount exactly.
function applyRemainder(rows, remainder) {
  for (let i = 0; remainder > 0 && i < rows.length; i++) {
    rows[i].share_paise += 1;
    remainder -= 1;
  }
  return rows;
}

export function buildSplits({ amountPaise, splitType, participants }) {
  assertSafePaise(amountPaise, 'amount', { allowZero: false });

  if (splitType === 'equal') {
    const ids = normalizeParticipants(participants, 'participants');
    const ordered = ids.sort((a, b) => a - b);
    const base = Math.floor(amountPaise / ordered.length);
    const remainder = amountPaise - base * ordered.length;
    return ordered.map((user_id, i) => ({
      user_id,
      share_paise: base + (i < remainder ? 1 : 0),
      percent_bp: null,
    }));
  }

  if (splitType === 'exact') {
    if (!Array.isArray(participants) || participants.length === 0) {
      throw badRequest('shares must be a non-empty array for exact splits');
    }
    const seen = new Set();
    let sum = 0;
    const rows = participants.map((p) => {
      if (!p || typeof p !== 'object' || !Number.isSafeInteger(p.user_id) || p.user_id <= 0) {
        throw badRequest('shares entries need a valid positive integer user_id');
      }
      if (seen.has(p.user_id)) throw badRequest('shares contains a duplicate user_id');
      seen.add(p.user_id);
      const share = assertSafePaise(p.amount_paise, 'share amount_paise');
      sum += share;
      return { user_id: p.user_id, share_paise: share, percent_bp: null };
    });
    if (sum !== amountPaise) {
      throw badRequest(
        `Exact split shares must add up to the expense amount exactly (got ${sum}, expected ${amountPaise})`
      );
    }
    return rows.sort((a, b) => a.user_id - b.user_id);
  }

  if (splitType === 'percent') {
    if (!Array.isArray(participants) || participants.length === 0) {
      throw badRequest('shares must be a non-empty array for percent splits');
    }
    const seen = new Set();
    const rows = participants.map((p) => {
      if (!p || typeof p !== 'object' || !Number.isSafeInteger(p.user_id) || p.user_id <= 0) {
        throw badRequest('shares entries need a valid positive integer user_id');
      }
      if (seen.has(p.user_id)) throw badRequest('shares contains a duplicate user_id');
      seen.add(p.user_id);
      const bp = parsePercentToBasisPoints(p.percent, 'percent');
      return { user_id: p.user_id, bp, share_paise: 0, percent_bp: bp };
    });
    const bpSum = rows.reduce((acc, r) => acc + r.bp, 0);
    if (bpSum !== 10000) {
      throw badRequest(`Percentages must sum to exactly 100% (got ${(bpSum / 100).toFixed(2)}%)`);
    }
    // Integer basis-point math only; BigInt guards the product against
    // losing precision near Number.MAX_SAFE_INTEGER.
    let allocated = 0n;
    for (const r of rows) {
      r.share_paise = Number((BigInt(amountPaise) * BigInt(r.bp)) / 10000n);
      allocated += BigInt(r.share_paise);
    }
    const remainder = amountPaise - Number(allocated);
    return applyRemainder(rows.sort((a, b) => a.user_id - b.user_id), remainder).map((r) => ({
      user_id: r.user_id,
      share_paise: r.share_paise,
      percent_bp: r.percent_bp,
    }));
  }

  throw badRequest('split_type must be one of: equal, exact, percent');
}

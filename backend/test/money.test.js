import './helpers/env.js';
import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  parseRupeesToPaise,
  parsePercentToBasisPoints,
  assertSafePaise,
  formatPaiseINR,
  MAX_PAISE,
} from '../src/utils/money.js';
import { buildSplits } from '../src/services/splits.js';
import { suggestTransfers, computeGroupBalances } from '../src/services/settlement.js';
import { db, closeDb } from '../src/db.js';
import { cleanupTestDb } from './helpers/env.js';

after(() => {
  closeDb();
  cleanupTestDb();
});

// ---------- rupee parser ----------

test('"19.99" -> 1999 paise', () => {
  assert.equal(parseRupeesToPaise('19.99'), 1999);
});

test('"1000" -> 100000 paise', () => {
  assert.equal(parseRupeesToPaise('1000'), 100000);
});

test('"19.5" -> 1950 (one decimal place is allowed)', () => {
  assert.equal(parseRupeesToPaise('19.5'), 1950);
});

test('"0.01" -> 1 paise', () => {
  assert.equal(parseRupeesToPaise('0.01'), 1);
});

test('surrounding whitespace is trimmed', () => {
  assert.equal(parseRupeesToPaise(' 42.00 '), 4200);
});

test('rejects negatives', () => {
  assert.throws(() => parseRupeesToPaise('-5'));
});

test('rejects 3+ decimal places', () => {
  for (const bad of ['19.999', '0.001', '10.123']) {
    assert.throws(() => parseRupeesToPaise(bad), undefined, bad);
  }
});

test('rejects NaN, Infinity, and non-numeric strings', () => {
  assert.throws(() => parseRupeesToPaise(NaN));
  assert.throws(() => parseRupeesToPaise(Infinity));
  assert.throws(() => parseRupeesToPaise(-Infinity));
  for (const bad of ['abc', '', '19.', '.99', '1,000.50', '1e3', '0x10', '₹5', '  ']) {
    assert.throws(() => parseRupeesToPaise(bad), undefined, bad);
  }
});

test('rejects zero and absurdly large values', () => {
  assert.throws(() => parseRupeesToPaise('0'));
  assert.throws(() => parseRupeesToPaise('0.00'));
  assert.throws(() => parseRupeesToPaise('99999999999999.99')); // 14 integer digits
  assert.throws(() => parseRupeesToPaise(String(MAX_PAISE))); // beyond bound
});

// ---------- percent parser ----------

test('"33.33" -> 3333 basis points', () => {
  assert.equal(parsePercentToBasisPoints('33.33'), 3333);
});

test('"100" -> 10000 basis points', () => {
  assert.equal(parsePercentToBasisPoints('100'), 10000);
});

test('percent rejects 0, >100, and 3 decimal places', () => {
  assert.throws(() => parsePercentToBasisPoints('0'));
  assert.throws(() => parsePercentToBasisPoints('100.01'));
  assert.throws(() => parsePercentToBasisPoints('33.333'));
  assert.throws(() => parsePercentToBasisPoints('-1'));
});

// ---------- assertSafePaise ----------

test('assertSafePaise accepts safe integers and rejects everything else', () => {
  assertSafePaise(0);
  assertSafePaise(1999);
  assert.throws(() => assertSafePaise(-1));
  assert.throws(() => assertSafePaise(1.5));
  assert.throws(() => assertSafePaise('5'));
  assert.throws(() => assertSafePaise(MAX_PAISE + 1));
  assert.throws(() => assertSafePaise(Number.NaN));
  assert.throws(() => assertSafePaise(Number.MAX_SAFE_INTEGER + 1));
});

// ---------- formatting ----------

test('formatPaiseINR renders en-IN currency', () => {
  assert.equal(formatPaiseINR(1999), '₹19.99');
  assert.equal(formatPaiseINR(100000), '₹1,000.00');
  assert.equal(formatPaiseINR(12345678901), '₹12,34,56,789.01');
  assert.equal(formatPaiseINR(-500), '-₹5.00');
  assert.throws(() => formatPaiseINR(1.5));
});

// ---------- split math ----------

test('equal split: 1000 paise 3 ways gives [334, 333, 333] to lowest user_ids', () => {
  const rows = buildSplits({ amountPaise: 1000, splitType: 'equal', participants: [30, 10, 20] });
  assert.deepEqual(rows.map((r) => [r.user_id, r.share_paise]), [[10, 334], [20, 333], [30, 333]]);
  assert.equal(rows.reduce((s, r) => s + r.share_paise, 0), 1000);
});

test('equal split remainder is conserved for many uneven amounts', () => {
  for (const amount of [1, 2, 499, 999, 1001, 149900]) {
    const rows = buildSplits({ amountPaise: amount, splitType: 'equal', participants: [1, 2, 3] });
    assert.equal(rows.reduce((s, r) => s + r.share_paise, 0), amount, `amount ${amount}`);
  }
});

test('exact split requires sum === amount', () => {
  const ok = buildSplits({
    amountPaise: 1000,
    splitType: 'exact',
    participants: [{ user_id: 1, amount_paise: 600 }, { user_id: 2, amount_paise: 400 }],
  });
  assert.equal(ok.reduce((s, r) => s + r.share_paise, 0), 1000);
  assert.throws(() =>
    buildSplits({
      amountPaise: 1000,
      splitType: 'exact',
      participants: [{ user_id: 1, amount_paise: 600 }, { user_id: 2, amount_paise: 300 }],
    })
  );
});

test('percent split: 33.33+33.33+33.34 of 9999 paise conserves the remainder', () => {
  const rows = buildSplits({
    amountPaise: 9999,
    splitType: 'percent',
    participants: [
      { user_id: 3, percent: '33.34' },
      { user_id: 1, percent: '33.33' },
      { user_id: 2, percent: '33.33' },
    ],
  });
  assert.equal(rows.reduce((s, r) => s + r.share_paise, 0), 9999);
  assert.deepEqual(rows.map((r) => r.share_paise), [3333, 3333, 3333]);
  assert.deepEqual(rows.map((r) => r.percent_bp), [3333, 3333, 3334]);
});

test('percent split rejects percentages that do not sum to exactly 10000 bp', () => {
  assert.throws(() =>
    buildSplits({
      amountPaise: 10000,
      splitType: 'percent',
      participants: [
        { user_id: 1, percent: '33.33' },
        { user_id: 2, percent: '33.33' },
        { user_id: 3, percent: '33.33' },
      ],
    })
  );
});

test('percent split uses zero float math even near the safe-integer bound', () => {
  const amount = 899999999999999; // < MAX_PAISE
  const rows = buildSplits({
    amountPaise: amount,
    splitType: 'percent',
    participants: [
      { user_id: 1, percent: '50' },
      { user_id: 2, percent: '50' },
    ],
  });
  assert.equal(rows.reduce((s, r) => s + r.share_paise, 0), amount);
});

test('splits reject unknown types, duplicates, and unknown participants', () => {
  assert.throws(() => buildSplits({ amountPaise: 100, splitType: 'bogus', participants: [1] }));
  assert.throws(() => buildSplits({ amountPaise: 100, splitType: 'equal', participants: [1, 1] }));
  assert.throws(() => buildSplits({ amountPaise: 100, splitType: 'equal', participants: [] }));
  assert.throws(() => buildSplits({ amountPaise: 100, splitType: 'equal', participants: [0] }));
  assert.throws(() => buildSplits({ amountPaise: 100, splitType: 'equal', participants: [1.5] }));
});

// ---------- greedy settlement ----------

test('greedy pairs largest debtor with largest creditor, tie-break by user_id', () => {
  const transfers = suggestTransfers([
    { user_id: 30, balance_paise: -100 },
    { user_id: 10, balance_paise: -100 },
    { user_id: 50, balance_paise: 200 },
  ]);
  assert.deepEqual(
    transfers.map((t) => [t.from_user_id, t.to_user_id, t.amount_paise]),
    [[10, 50, 100], [30, 50, 100]]
  );
});

test('greedy transfers settle every balance to exactly zero', () => {
  const balances = [
    { user_id: 1, balance_paise: 466 },
    { user_id: 2, balance_paise: -33 },
    { user_id: 3, balance_paise: -433 },
  ];
  const applied = new Map(balances.map((b) => [b.user_id, b.balance_paise]));
  for (const t of suggestTransfers(balances)) {
    applied.set(t.from_user_id, applied.get(t.from_user_id) + t.amount_paise);
    applied.set(t.to_user_id, applied.get(t.to_user_id) - t.amount_paise);
  }
  for (const v of applied.values()) assert.equal(v, 0);
});

test('computeGroupBalances asserts the sum-zero invariant (seeded via db)', () => {
  const uid1 = db
    .prepare(`INSERT INTO users (email, name, password_hash) VALUES ('bal1@t.test', 'B1', '${'x'.repeat(30)}')`)
    .run().lastInsertRowid;
  const uid2 = db
    .prepare(`INSERT INTO users (email, name, password_hash) VALUES ('bal2@t.test', 'B2', '${'x'.repeat(30)}')`)
    .run().lastInsertRowid;
  const gid = db.prepare(`INSERT INTO groups (name, created_by) VALUES ('Bal', ?)`).run(uid1).lastInsertRowid;
  db.prepare(`INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'owner')`).run(gid, uid1);
  db.prepare(`INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'member')`).run(gid, uid2);
  const eid = db
    .prepare(
      `INSERT INTO expenses (group_id, paid_by, created_by, description, category, amount_paise, expense_date, split_type)
       VALUES (?, ?, ?, 'Dinner', 'Food', 1000, '2026-01-01', 'equal')`
    )
    .run(gid, uid1, uid1).lastInsertRowid;
  db.prepare(`INSERT INTO expense_splits (expense_id, user_id, share_paise) VALUES (?, ?, 500)`).run(eid, uid1);
  db.prepare(`INSERT INTO expense_splits (expense_id, user_id, share_paise) VALUES (?, ?, 500)`).run(eid, uid2);
  db.prepare(
    `INSERT INTO settlements (group_id, from_user_id, to_user_id, amount_paise, created_by) VALUES (?, ?, ?, 200, ?)`
  ).run(gid, uid2, uid1, uid2);

  const balances = computeGroupBalances(gid);
  const sum = balances.reduce((s, b) => s + b.balance_paise, 0);
  assert.equal(sum, 0);
  const byUser = new Map(balances.map((b) => [b.user_id, b.balance_paise]));
  // uid1 paid 1000, owed 500, received settlement 200 -> 1000-500-200 = 300
  assert.equal(byUser.get(uid1), 300);
  // uid2 owed 500, sent settlement 200 -> -500+200 = -300
  assert.equal(byUser.get(uid2), -300);
});

import './helpers/env.js';
import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import supertest from 'supertest';
import { makeApi, registerUser, createGroup, addMember, createExpense } from './helpers/client.js';
import { createApp } from '../src/app.js';
import { db, closeDb } from '../src/db.js';
import { config } from '../src/config.js';
import { todayInAppTimezone } from '../src/utils/validate.js';
import { cleanupTestDb } from './helpers/env.js';

const api = makeApi();
// The helper app omits static serving and the unmatched-route handlers; these
// tests exercise the real wiring from src/app.js.
const realApi = supertest(createApp());

after(() => {
  closeDb();
  cleanupTestDb();
});

function daysFromToday(n) {
  const [y, m, d] = todayInAppTimezone().split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const YESTERDAY = daysFromToday(-1);
const TOMORROW = daysFromToday(1);

// ---------------------------------------------------------------------------
// Worked settlement example (assignment scenario): A paid 300 for A/B/C, B
// paid 60 for B/C. NOTE: with a truly equal B/C split the correct balances are
// A +200, B -70, C -130 (the assignment's -80/-120 implies an exact 40/20
// split of B's 60); both variants are asserted below.
// ---------------------------------------------------------------------------
const ax = await registerUser(api, 'Aarti', 'w-ax@t.test');
const bx = await registerUser(api, 'Bharat', 'w-bx@t.test');
const cx = await registerUser(api, 'Chandra', 'w-cx@t.test');
const dx = await registerUser(api, 'Devika', 'w-dx@t.test');
const ox = await registerUser(api, 'Outsider', 'w-out@t.test');

const W = (await createGroup(api, ax, 'Worked Example')).id;
addMember(api, ax, W, 'w-bx@t.test');
addMember(api, ax, W, 'w-cx@t.test');
addMember(api, ax, W, 'w-dx@t.test');

// A paid 300.00 equal A/B/C -> 10000 paise each, no remainder needed.
await createExpense(api, ax, W, {
  description: 'A big dinner',
  amount: '300.00',
  expense_date: YESTERDAY,
  split_type: 'equal',
  participants: [ax.id, bx.id, cx.id],
});
// B paid 60.00 equal B/C -> 3000 paise each.
const bCabExpense = await createExpense(api, bx, W, {
  description: 'B cab fare',
  amount: '60.00',
  expense_date: YESTERDAY,
  split_type: 'equal',
  participants: [bx.id, cx.id],
});

async function balances(groupId) {
  const r = await api.get(`/api/groups/${groupId}/balances`).set('Authorization', `Bearer ${ax.token}`);
  assert.equal(r.status, 200);
  return r.body;
}

test('worked example: balances are A +200, B -70, C -130 for the equal-split reading', async () => {
  const data = await balances(W);
  const byUser = new Map(data.balances.map((b) => [b.user_id, b.balance_paise]));
  assert.equal(byUser.get(ax.id), 20000);
  assert.equal(byUser.get(bx.id), -7000);
  assert.equal(byUser.get(cx.id), -13000);
  assert.equal(byUser.get(dx.id), 0, 'zero-balance member still rendered');
  assert.equal(data.balances.reduce((s, b) => s + b.balance_paise, 0), 0);
});

test('worked example: settlement plan needs exactly 2 transfers, not 3', async () => {
  const data = await balances(W);
  assert.equal(data.suggested_transfers.length, 2);
  assert.deepEqual(
    data.suggested_transfers.map((t) => [t.from_user_id, t.to_user_id, t.amount_paise]).sort((p, q) => p[0] - q[0]),
    [
      [bx.id, ax.id, 7000],
      [cx.id, ax.id, 13000],
    ]
  );
});

test('worked example: exact-split variant of B\'s 60 (40/20) yields the -80/-120 figures', async () => {
  // The assignment's printed balances correspond to B's 60.00 being shared
  // 40/20 (B keeps 40 of their own bill). Verified on an isolated group.
  const owner = await registerUser(api, 'ExactA', 'w-ea@t.test');
  const em = await registerUser(api, 'ExactB', 'w-eb@t.test');
  const ec = await registerUser(api, 'ExactC', 'w-ec@t.test');
  const g = (await createGroup(api, owner, 'Exact Variant')).id;
  addMember(api, owner, g, 'w-eb@t.test');
  addMember(api, owner, g, 'w-ec@t.test');
  await createExpense(api, owner, g, {
    description: 'A dinner',
    amount: '300.00',
    expense_date: YESTERDAY,
    split_type: 'equal',
    participants: [owner.id, em.id, ec.id],
  });
  await createExpense(api, em, g, {
    description: 'B expense',
    amount: '60.00',
    expense_date: YESTERDAY,
    split_type: 'exact',
    shares: [
      { user_id: em.id, amount_paise: 4000 },
      { user_id: ec.id, amount_paise: 2000 },
    ],
  });
  const r = await api.get(`/api/groups/${g}/balances`).set('Authorization', `Bearer ${owner.token}`);
  const byUser = new Map(r.body.balances.map((b) => [b.user_id, b.balance_paise]));
  assert.equal(byUser.get(owner.id), 20000);
  assert.equal(byUser.get(em.id), -8000);
  assert.equal(byUser.get(ec.id), -12000);
  assert.deepEqual(
    r.body.suggested_transfers.map((t) => [t.from_user_id, t.to_user_id, t.amount_paise]).sort((p, q) => p[0] - q[0]),
    [
      [em.id, owner.id, 8000],
      [ec.id, owner.id, 12000],
    ]
  );
});

// --- balance-gated removal / leave (FR-2.8, FR-2.9) ------------------------

test('admin cannot remove a member whose balance is non-zero (409)', async () => {
  const r = await api.delete(`/api/groups/${W}/members/${bx.id}`).set('Authorization', `Bearer ${ax.token}`);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /unsettled balance of -7000 paise/);
  const still = await api.get(`/api/groups/${W}`).set('Authorization', `Bearer ${ax.token}`);
  assert.ok(still.body.members.some((m) => m.id === bx.id), 'member not removed');
});

test('voluntary leave with a non-zero balance is rejected (409)', async () => {
  const r = await api.delete(`/api/groups/${W}/members/${cx.id}`).set('Authorization', `Bearer ${cx.token}`);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /unsettled balance of -13000 paise/);
});

test('recording the suggested settlement zeroes the debtor immediately', async () => {
  const r = await api
    .post(`/api/groups/${W}/settlements`)
    .set('Authorization', `Bearer ${bx.token}`)
    .send({ from_user_id: bx.id, to_user_id: ax.id, amount_paise: 7000, note: 'UPI' });
  assert.equal(r.status, 201);

  const data = await balances(W);
  const byUser = new Map(data.balances.map((b) => [b.user_id, b.balance_paise]));
  assert.equal(byUser.get(bx.id), 0);
  assert.equal(byUser.get(ax.id), 13000);
  assert.equal(byUser.get(cx.id), -13000);
  assert.equal(data.balances.reduce((s, b) => s + b.balance_paise, 0), 0);
});

test('after settling to zero the member can leave (204)', async () => {
  const r = await api.delete(`/api/groups/${W}/members/${bx.id}`).set('Authorization', `Bearer ${bx.token}`);
  assert.equal(r.status, 204);
  const gone = await api.get(`/api/groups/${W}`).set('Authorization', `Bearer ${bx.token}`);
  assert.equal(gone.status, 404);
});

// --- editing an expense whose payer has since left the group ----------------
// Real-world repro: the Edit modal seeded paidBy with the departed member's
// id; <select value={goneId}> matches no option so the browser DISPLAYS the
// first member while the stale id is sent, and the server (correctly)
// rejects with "paid_by must be a member of this group".

test('editing with the departed payer id is still rejected (membership not weakened)', async () => {
  const r = await api.put(`/api/groups/${W}/expenses/${bCabExpense.id}`).set('Authorization', `Bearer ${ax.token}`).send({
    description: 'B cab fare',
    amount: '60.00',
    expense_date: YESTERDAY,
    paid_by: bx.id,
    split_type: 'equal',
    participants: [ax.id, cx.id, dx.id],
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'paid_by must be a member of this group');
});

test('paid_by is strictly parsed: strings and garbage are rejected before membership', async () => {
  const base = {
    description: 'B cab fare',
    amount: '60.00',
    expense_date: YESTERDAY,
    split_type: 'equal',
    participants: [ax.id, cx.id, dx.id],
  };
  const numericString = await api.put(`/api/groups/${W}/expenses/${bCabExpense.id}`).set('Authorization', `Bearer ${ax.token}`).send({ ...base, paid_by: String(ax.id) });
  assert.equal(numericString.status, 400);
  assert.equal(numericString.body.error, 'paid_by must be an integer');

  const garbage = await api.put(`/api/groups/${W}/expenses/${bCabExpense.id}`).set('Authorization', `Bearer ${ax.token}`).send({ ...base, paid_by: 'abc' });
  assert.equal(garbage.status, 400);
  assert.equal(garbage.body.error, 'paid_by must be an integer');

  const nonMember = await api.put(`/api/groups/${W}/expenses/${bCabExpense.id}`).set('Authorization', `Bearer ${ax.token}`).send({ ...base, paid_by: ox.id });
  assert.equal(nonMember.status, 400);
  assert.equal(nonMember.body.error, 'paid_by must be a member of this group');
});

test('edit succeeds with the modal payload shape after payer fallback to a current member', async () => {
  // Exactly what the fixed Edit modal sends: numeric paid_by clamped to a
  // current member, participants = rendered (current) member ids only.
  const r = await api.put(`/api/groups/${W}/expenses/${bCabExpense.id}`).set('Authorization', `Bearer ${ax.token}`).send({
    description: 'B cab fare (edited)',
    amount: '60.00',
    expense_date: YESTERDAY,
    paid_by: Number(ax.id),
    split_type: 'equal',
    participants: [ax.id, cx.id, dx.id],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.expense.paid_by, ax.id);
  assert.equal(r.body.expense.splits.length, 3);
  assert.equal(r.body.expense.splits.reduce((s, x) => s + x.share_paise, 0), 6000);
});

// --- remainder determinism (FR-3.13) ---------------------------------------

test('equal remainder distribution is byte-identical across 5 identical runs', async () => {
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const e = await createExpense(api, ax, W, {
      description: `Determinism ${i}`,
      amount: '100.01',
      expense_date: YESTERDAY,
      split_type: 'equal',
      participants: [ax.id, cx.id],
    });
    runs.push(e.splits.map((s) => [s.user_id, s.share_paise]));
  }
  for (const rows of runs) assert.deepEqual(rows, runs[0]);
  assert.deepEqual(runs[0], [[ax.id, 5001], [cx.id, 5000]], 'first user_id absorbs the +1 remainder');
});

// --- percentage tolerance rule (FR-3.14) -----------------------------------

test('33.3 + 33.3 + 33.3 is rejected with the documented basis-point message', async () => {
  const r = await api.post(`/api/groups/${W}/expenses`).set('Authorization', `Bearer ${ax.token}`).send({
    description: 'Bad thirds',
    amount: '90.00',
    expense_date: YESTERDAY,
    split_type: 'percent',
    shares: [
      { user_id: ax.id, percent: '33.3' },
      { user_id: cx.id, percent: '33.3' },
      { user_id: dx.id, percent: '33.3' },
    ],
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /must sum to exactly 100% \(got 99\.90%\)/);
});

test('33.33 + 33.33 + 33.34 (= 10000 bp exactly) is accepted and conserved', async () => {
  const e = await createExpense(api, ax, W, {
    description: 'Good thirds',
    amount: '99.99',
    expense_date: YESTERDAY,
    split_type: 'percent',
    shares: [
      { user_id: ax.id, percent: '33.33' },
      { user_id: cx.id, percent: '33.33' },
      { user_id: dx.id, percent: '33.34' },
    ],
  });
  assert.deepEqual(e.splits.map((s) => s.percent_bp), [3333, 3333, 3334]);
  assert.equal(e.splits.reduce((s, x) => s + x.share_paise, 0), 9999);
});

// --- forced mid-transaction atomicity (FR-3.15, §4.31) ----------------------

function rowCount(table) {
  return db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
}

test('forced failure inside the create transaction leaves zero partial rows', async () => {
  const before = { expenses: rowCount('expenses'), splits: rowCount('expense_splits') };
  const orig = db.prepare.bind(db);
  db.prepare = (sql, ...args) => {
    if (sql.includes('INSERT INTO expense_splits')) throw new Error('forced failure');
    return orig(sql, ...args);
  };
  let status;
  try {
    const r = await api.post(`/api/groups/${W}/expenses`).set('Authorization', `Bearer ${ax.token}`).send({
      description: 'Sabotage',
      amount: '10.00',
      expense_date: YESTERDAY,
      split_type: 'equal',
      participants: [ax.id, cx.id],
    });
    status = r.status;
  } finally {
    db.prepare = orig;
  }
  assert.equal(status, 500);
  assert.equal(rowCount('expenses'), before.expenses, 'no expense row survived');
  assert.equal(rowCount('expense_splits'), before.splits, 'no split row survived');
});

test('forced failure inside the edit transaction rolls back to the original expense', async () => {
  const e = await createExpense(api, ax, W, {
    description: 'Edit target',
    amount: '50.00',
    expense_date: YESTERDAY,
    split_type: 'equal',
    participants: [ax.id, cx.id],
  });
  const before = { expenses: rowCount('expenses'), splits: rowCount('expense_splits') };
  const orig = db.prepare.bind(db);
  db.prepare = (sql, ...args) => {
    if (sql.includes('INSERT INTO expense_splits')) throw new Error('forced failure');
    return orig(sql, ...args);
  };
  let status;
  try {
    const r = await api.put(`/api/groups/${W}/expenses/${e.id}`).set('Authorization', `Bearer ${ax.token}`).send({
      description: 'Edit target HACKED',
      amount: '60.00',
      expense_date: YESTERDAY,
      split_type: 'equal',
      participants: [ax.id, cx.id],
    });
    status = r.status;
  } finally {
    db.prepare = orig;
  }
  assert.equal(status, 500);
  assert.equal(rowCount('expenses'), before.expenses);
  assert.equal(rowCount('expense_splits'), before.splits);
  const detail = await api.get(`/api/groups/${W}/expenses/${e.id}`).set('Authorization', `Bearer ${ax.token}`);
  assert.equal(detail.body.expense.description, 'Edit target', 'original row untouched');
  assert.equal(detail.body.expense.amount_paise, 5000);
});

// --- date validation (FR-6.25) ---------------------------------------------

test('impossible calendar dates are rejected (2026-02-30, 2026-04-31)', async () => {
  for (const date of ['2026-02-30', '2026-04-31']) {
    const r = await api.post(`/api/groups/${W}/expenses`).set('Authorization', `Bearer ${ax.token}`).send({
      description: 'Impossible date',
      amount: '5.00',
      expense_date: date,
      split_type: 'equal',
      participants: [ax.id],
    });
    assert.equal(r.status, 400, date);
    assert.match(r.body.error, /real calendar date/, date);
  }
});

test('malformed dates are rejected (slash format, wrong length, month 13)', async () => {
  const cases = ['2026/01/01', '2026-1-1', '2026-13-01', 'not-a-date!', '2026-01-01T00:00'];
  for (const date of cases) {
    const r = await api.post(`/api/groups/${W}/expenses`).set('Authorization', `Bearer ${ax.token}`).send({
      description: 'Malformed date',
      amount: '5.00',
      expense_date: date,
      split_type: 'equal',
      participants: [ax.id],
    });
    assert.equal(r.status, 400, date);
    assert.match(r.body.error, /YYYY-MM-DD format|real calendar date|10 characters/, date);
  }
});

test('future-dated expenses are rejected (tomorrow in APP_TIMEZONE)', async () => {
  const r = await api.post(`/api/groups/${W}/expenses`).set('Authorization', `Bearer ${ax.token}`).send({
    description: 'From the future',
    amount: '5.00',
    expense_date: TOMORROW,
    split_type: 'equal',
    participants: [ax.id],
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /must not be in the future/);

  const ok = await createExpense(api, ax, W, {
    description: 'Today is fine',
    amount: '5.00',
    expense_date: daysFromToday(0),
    split_type: 'equal',
    participants: [ax.id],
  });
  assert.equal(ok.expense_date, daysFromToday(0));
});

// --- identity spoofing (FR-6.27) -------------------------------------------

test('spoofed user_id / group_id / created_by in the body are ignored', async () => {
  const r = await api.post(`/api/groups/${W}/expenses`).set('Authorization', `Bearer ${ax.token}`).send({
    description: 'Spoof attempt',
    amount: '12.00',
    expense_date: YESTERDAY,
    split_type: 'equal',
    participants: [ax.id, cx.id],
    user_id: ox.id,
    created_by: ox.id,
    group_id: 999999,
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.expense.group_id, W, 'URL group wins over body group_id');
  assert.equal(r.body.expense.created_by, ax.id, 'creator comes from the JWT, not the body');
  assert.equal(r.body.expense.paid_by, ax.id, 'payer defaults to the caller');

  const list = await api.get('/api/groups').set('Authorization', `Bearer ${ox.token}`);
  assert.ok(!list.body.groups.some((g) => g.id === W), 'outsider gained no membership');
});

// --- split-math error messages (FR-6.26) -----------------------------------

test('exact-split rejection message carries the exact got/expected paise totals', async () => {
  const r = await api.post(`/api/groups/${W}/expenses`).set('Authorization', `Bearer ${ax.token}`).send({
    description: 'Off by one paisa',
    amount: '1000.00',
    expense_date: YESTERDAY,
    split_type: 'exact',
    shares: [
      { user_id: ax.id, amount_paise: 50000 },
      { user_id: cx.id, amount_paise: 49999 },
    ],
  });
  assert.equal(r.status, 400);
  assert.equal(
    r.body.error,
    'Exact split shares must add up to the expense amount exactly (got 99999, expected 100000)'
  );
});

test('percent-split rejection message carries the exact percentage total', async () => {
  const r = await api.post(`/api/groups/${W}/expenses`).set('Authorization', `Bearer ${ax.token}`).send({
    description: 'Ninety-nine percent',
    amount: '100.00',
    expense_date: YESTERDAY,
    split_type: 'percent',
    shares: [
      { user_id: ax.id, percent: '50' },
      { user_id: cx.id, percent: '49' },
    ],
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /must sum to exactly 100% \(got 99\.00%\)/);
});

// --- GET /:groupId/settlement (singular) -----------------------------------

test('GET /settlement returns the identical plan body as GET /balances', async () => {
  const alias = await api.get(`/api/groups/${W}/settlement`).set('Authorization', `Bearer ${cx.token}`);
  const plural = await api.get(`/api/groups/${W}/balances`).set('Authorization', `Bearer ${cx.token}`);
  assert.equal(alias.status, 200);
  assert.deepEqual(alias.body, plural.body);
  assert.ok(Array.isArray(alias.body.suggested_transfers));
});

test('GET /settlement 404s are indistinguishable: non-member vs nonexistent group', async () => {
  const ghost = await api.get('/api/groups/999999/settlement').set('Authorization', `Bearer ${ax.token}`);
  const out = await api.get(`/api/groups/${W}/settlement`).set('Authorization', `Bearer ${ox.token}`);
  assert.equal(ghost.status, 404);
  assert.equal(out.status, 404);
  assert.deepEqual(ghost.body, out.body);
  assert.deepEqual(ghost.body, { error: 'Group not found' });
});

// --- isolation sweep: every group-scoped endpoint ---------------------------

const io = await registerUser(api, 'Iso Owner', 'i-owner@t.test');
const im = await registerUser(api, 'Iso Member', 'i-member@t.test');
const I = (await createGroup(api, io, 'Isolation Sweep')).id;
addMember(api, io, I, 'i-member@t.test');
const iExpense = await createExpense(api, io, I, {
  description: 'Sweep expense',
  amount: '30.00',
  expense_date: YESTERDAY,
  split_type: 'equal',
});
const iSettlement = await api
  .post(`/api/groups/${I}/settlements`)
  .set('Authorization', `Bearer ${io.token}`)
  .send({ from_user_id: im.id, to_user_id: io.id, amount_paise: 100, note: 'Isolation sweep opener' });
assert.equal(iSettlement.status, 201);

test('non-member vs nonexistent group: identical 404 on every READ endpoint', async () => {
  const reads = [
    `/api/groups/999999|/api/groups/${I}`,
    `/api/groups/999999/expenses|/api/groups/${I}/expenses`,
    `/api/groups/999999/expenses/${iExpense.id}|/api/groups/${I}/expenses/${iExpense.id}`,
    `/api/groups/999999/balances|/api/groups/${I}/balances`,
    `/api/groups/999999/settlement|/api/groups/${I}/settlement`,
    `/api/groups/999999/settlements|/api/groups/${I}/settlements`,
    `/api/groups/999999/analytics|/api/groups/${I}/analytics`,
  ];
  for (const pair of reads) {
    const [ghostPath, outPath] = pair.split('|');
    const ghost = await api.get(ghostPath).set('Authorization', `Bearer ${io.token}`);
    const out = await api.get(outPath).set('Authorization', `Bearer ${ox.token}`);
    assert.equal(ghost.status, 404, ghostPath);
    assert.equal(out.status, 404, ghostPath);
    assert.deepEqual(ghost.body, out.body, `${ghostPath}: ${JSON.stringify(ghost.body)} vs ${JSON.stringify(out.body)}`);
    // /expenses scopes its 404s as "Expense not found"; everything else is group-scoped.
    const expected = ghostPath.includes('/expenses') ? 'Expense not found' : 'Group not found';
    assert.deepEqual(ghost.body, { error: expected }, ghostPath);
  }
});

test('non-member vs nonexistent group: identical 404 on every WRITE endpoint', async () => {
  const expenseBody = {
    description: 'X',
    amount: '1.00',
    expense_date: YESTERDAY,
    split_type: 'equal',
    participants: [io.id],
  };
  const writes = [
    ['post', `/api/groups/999999/expenses|/api/groups/${I}/expenses`, expenseBody],
    ['put', `/api/groups/999999/expenses/${iExpense.id}|/api/groups/${I}/expenses/${iExpense.id}`, expenseBody],
    ['delete', `/api/groups/999999/expenses/${iExpense.id}|/api/groups/${I}/expenses/${iExpense.id}`, undefined],
    ['post', `/api/groups/999999/members|/api/groups/${I}/members`, { email: ox.email }],
    ['delete', `/api/groups/999999/members/${im.id}|/api/groups/${I}/members/${im.id}`, undefined],
    ['post', `/api/groups/999999/settlements|/api/groups/${I}/settlements`, { from_user_id: io.id, to_user_id: im.id, amount_paise: 100, note: 'Sweep' }],
    ['delete', `/api/groups/999999/settlements/${iSettlement.body.settlement.id}|/api/groups/${I}/settlements/${iSettlement.body.settlement.id}`, undefined],
    ['patch', `/api/groups/999999|/api/groups/${I}`, { name: 'Renamed' }],
    ['delete', `/api/groups/999999|/api/groups/${I}`, undefined],
  ];
  for (const [method, pair, payload] of writes) {
    const [ghostPath, outPath] = pair.split('|');
    const req = (path, token) => {
      const r = api[method](path).set('Authorization', `Bearer ${token}`);
      return payload ? r.send(payload) : r;
    };
    const ghost = await req(ghostPath, io.token);
    const out = await req(outPath, ox.token);
    assert.equal(ghost.status, 404, `${method} ${ghostPath}`);
    assert.equal(out.status, 404, `${method} ${outPath}`);
    assert.deepEqual(ghost.body, out.body, `${method} ${ghostPath}`);
  }
  // The sweep must not have mutated anything: expense and settlement survive.
  const detail = await api.get(`/api/groups/${I}/expenses/${iExpense.id}`).set('Authorization', `Bearer ${io.token}`);
  assert.equal(detail.status, 200);
  const ledger = await api.get(`/api/groups/${I}/settlements`).set('Authorization', `Bearer ${io.token}`);
  assert.equal(ledger.body.settlements.length, 1);
});

// --- error format on unmatched routes (FR-6.26) -----------------------------

test('unknown API routes and non-GET non-API routes answer JSON {error}', async () => {
  const apiGhost = await realApi.get('/api/definitely-not-a-route').set('Authorization', `Bearer ${ax.token}`);
  assert.equal(apiGhost.status, 404);
  assert.deepEqual(apiGhost.body, { error: 'Not found' });

  const postGhost = await realApi.post('/definitely-not-a-route').set('Authorization', `Bearer ${ax.token}`).send({ x: 1 });
  assert.equal(postGhost.status, 404);
  assert.deepEqual(postGhost.body, { error: 'Not found' });

  const putGhost = await realApi.put('/definitely-not-a-route').set('Authorization', `Bearer ${ax.token}`).send({ x: 1 });
  assert.equal(putGhost.status, 404);
  assert.deepEqual(putGhost.body, { error: 'Not found' });
});

test('unknown GET pages still serve the SPA shell (200 text/html)', async () => {
  const spa = await realApi.get('/groups/123/deep/link');
  assert.equal(spa.status, 200);
  assert.match(spa.headers['content-type'] ?? '', /text\/html/);
  assert.match(spa.text, /<div id="root">/);
});

// --- harness isolation (§5.32) ----------------------------------------------

test('suite boots on harness-injected env — backend/.env is never consulted', () => {
  assert.equal(config.isTest, true);
  assert.equal(config.jwtSecret, process.env.JWT_SECRET);
  assert.ok(process.env.JWT_SECRET.startsWith('test-secret-'), 'JWT secret comes from helpers/env.js');
  assert.ok(config.dbPath.includes('splitmate-test-'), 'DB is a throwaway temp file');
});

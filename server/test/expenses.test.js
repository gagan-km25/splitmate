import './helpers/env.js';
import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { makeApi, registerUser, createGroup, addMember, createExpense } from './helpers/client.js';
import { db, closeDb } from '../src/db.js';
import { cleanupTestDb } from './helpers/env.js';

const api = makeApi();

after(() => {
  closeDb();
  cleanupTestDb();
});

const a = await registerUser(api, 'Asha', 'asha@t.test');
const b = await registerUser(api, 'Bhola', 'bhola@t.test');
const c = await registerUser(api, 'Chitra', 'chitra@t.test');
const outsider = await registerUser(api, 'Outsider', 'out@t.test');

const group = await createGroup(api, a, 'Expense Group');
addMember(api, a, group.id, 'bhola@t.test');
addMember(api, a, group.id, 'chitra@t.test');
const G = group.id;

function rowCount(table) {
  return db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
}

test('equal expense defaults to all members with deterministic remainder', async () => {
  const e = await createExpense(api, a, G, {
    description: 'Dinner',
    amount: '19.99',
    expense_date: '2026-12-20',
    split_type: 'equal',
  });
  assert.equal(e.amount_paise, 1999);
  assert.deepEqual(e.splits.map((s) => [s.user_id, s.share_paise]), [[a.id, 667], [b.id, 666], [c.id, 666]]);
  assert.equal(e.splits.reduce((s, x) => s + x.share_paise, 0), 1999);
});

test('exact expense validates the sum and stores payer override', async () => {
  const e = await createExpense(api, b, G, {
    description: 'Hotel',
    amount: '1000.00',
    expense_date: '2026-12-19',
    paid_by: a.id,
    split_type: 'exact',
    shares: [
      { user_id: a.id, amount_paise: 60000 },
      { user_id: b.id, amount_paise: 25000 },
      { user_id: c.id, amount_paise: 15000 },
    ],
  });
  assert.equal(e.paid_by, a.id);
  assert.equal(e.payer_name, 'Asha');
});

test('exact mismatch is rejected with a clear error', async () => {
  const r = await api.post(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${b.token}`).send({
    description: 'Bad Hotel',
    amount: '1000.00',
    expense_date: '2026-12-19',
    split_type: 'exact',
    shares: [
      { user_id: a.id, amount_paise: 60000 },
      { user_id: b.id, amount_paise: 25000 },
    ],
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /must add up to the expense amount exactly/);
});

test('percent expense conserved; wrong percentage sum rejected', async () => {
  const e = await createExpense(api, a, G, {
    description: 'Spa',
    amount: '6480.50',
    expense_date: '2026-12-21',
    split_type: 'percent',
    shares: [
      { user_id: a.id, percent: '50' },
      { user_id: b.id, percent: '30' },
      { user_id: c.id, percent: '20' },
    ],
  });
  assert.equal(e.splits.reduce((s, x) => s + x.share_paise, 0), 648050);

  const bad = await api.post(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).send({
    description: 'Bad Spa',
    amount: '100.00',
    expense_date: '2026-12-21',
    split_type: 'percent',
    shares: [
      { user_id: a.id, percent: '33.33' },
      { user_id: b.id, percent: '33.33' },
      { user_id: c.id, percent: '33.33' },
    ],
  });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /must sum to exactly 100%/);
});

test('atomic rollback: non-member participant leaves zero orphan rows', async () => {
  const before = { expenses: rowCount('expenses'), splits: rowCount('expense_splits') };
  const r = await api.post(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).send({
    description: 'Sneaky',
    amount: '100.00',
    expense_date: '2026-12-20',
    split_type: 'equal',
    participants: [a.id, outsider.id],
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /must be active members/);
  assert.equal(rowCount('expenses'), before.expenses, 'no expense row survived');
  assert.equal(rowCount('expense_splits'), before.splits, 'no split rows survived');
});

test('atomic rollback: exact-sum failure leaves zero orphan rows', async () => {
  const before = { expenses: rowCount('expenses'), splits: rowCount('expense_splits') };
  const r = await api.post(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).send({
    description: 'Bad Sum',
    amount: '50.00',
    expense_date: '2026-12-20',
    split_type: 'exact',
    shares: [{ user_id: a.id, amount_paise: 2000 }, { user_id: b.id, amount_paise: 2000 }],
  });
  assert.equal(r.status, 400);
  assert.equal(rowCount('expenses'), before.expenses);
  assert.equal(rowCount('expense_splits'), before.splits);
});

test('invalid rupee strings are rejected before any write', async () => {
  for (const amount of ['10.999', '-3', 'abc', '1,000', '']) {
    const r = await api.post(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).send({
      description: 'Bad amount',
      amount,
      expense_date: '2026-12-20',
    });
    assert.equal(r.status, 400, `amount "${amount}"`);
  }
});

test('list supports pagination, category, date range, and search filters', async () => {
  const all = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ limit: 2 });
  assert.equal(all.status, 200);
  assert.equal(all.body.expenses.length, 2);
  assert.equal(all.body.total, 3);
  assert.equal(all.body.total_pages, 2);
  assert.ok(all.body.expenses[0].my_share_paise > 0);

  const ranged = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ from: '2026-12-20', to: '2026-12-20' });
  assert.equal(ranged.body.total, 1, 'only the 12-20 Dinner falls in range');

  const searched = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ q: 'din' });
  assert.equal(searched.body.total, 1);
  assert.equal(searched.body.expenses[0].description, 'Dinner');

  const badDate = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ from: 'not-a-date' });
  assert.equal(badDate.status, 400);

  const badPage = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ page: '0' });
  assert.equal(badPage.status, 400);
});

test('expense isolation: member+nonexistent and non-member+existing are identical 404s', async () => {
  const ghost = await api.get(`/api/groups/${G}/expenses/999999`).set('Authorization', `Bearer ${a.token}`);
  const noAccess = await api.get(`/api/groups/${G}/expenses/1`).set('Authorization', `Bearer ${outsider.token}`);
  assert.equal(ghost.status, 404);
  assert.equal(noAccess.status, 404);
  assert.deepEqual(ghost.body, noAccess.body);
  assert.deepEqual(ghost.body, { error: 'Expense not found' });

  const ghostList = await api.get('/api/groups/999999/expenses').set('Authorization', `Bearer ${a.token}`);
  const outList = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${outsider.token}`);
  assert.equal(ghostList.status, 404);
  assert.equal(outList.status, 404);
  assert.deepEqual(ghostList.body, outList.body);

  // mismatched expense/group pairing
  const g2 = await createGroup(api, outsider, 'Other');
  const mismatch = await api.get(`/api/groups/${g2.id}/expenses/1`).set('Authorization', `Bearer ${outsider.token}`);
  assert.equal(mismatch.status, 404);
  assert.deepEqual(mismatch.body, { error: 'Expense not found' });
});

test('PUT replaces splits atomically; permission enforced (payer/creator or admin)', async () => {
  const e = await createExpense(api, b, G, {
    description: 'Original',
    amount: '100.00',
    expense_date: '2026-12-18',
    split_type: 'equal',
  });

  const forbidden = await api.put(`/api/groups/${G}/expenses/${e.id}`).set('Authorization', `Bearer ${c.token}`).send({
    description: 'Hacked',
    amount: '1.00',
    expense_date: '2026-12-18',
    split_type: 'equal',
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'You can only edit expenses you paid for or created');

  const splitsBefore = rowCount('expense_splits');
  const updated = await api.put(`/api/groups/${G}/expenses/${e.id}`).set('Authorization', `Bearer ${b.token}`).send({
    description: 'Updated',
    amount: '1200.00',
    expense_date: '2026-12-18',
    paid_by: a.id,
    split_type: 'exact',
    shares: [
      { user_id: a.id, amount_paise: 70000 },
      { user_id: b.id, amount_paise: 30000 },
      { user_id: c.id, amount_paise: 20000 },
    ],
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.expense.amount_paise, 120000);
  assert.equal(updated.body.expense.splits.reduce((s, x) => s + x.share_paise, 0), 120000);
  assert.equal(rowCount('expense_splits'), splitsBefore, 'split count replaced, not appended');
});

test('DELETE removes expense and cascades splits; member-only attempt is 403', async () => {
  const e = await createExpense(api, c, G, {
    description: 'Doomed',
    amount: '10.00',
    expense_date: '2026-12-17',
    split_type: 'equal',
  });

  const forbidden = await api.delete(`/api/groups/${G}/expenses/${e.id}`).set('Authorization', `Bearer ${b.token}`);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'You can only delete expenses you paid for or created');

  const splitsBefore = rowCount('expense_splits');
  const ok = await api.delete(`/api/groups/${G}/expenses/${e.id}`).set('Authorization', `Bearer ${c.token}`);
  assert.equal(ok.status, 204);
  assert.equal(rowCount('expense_splits'), splitsBefore - 3, 'three splits removed along with the expense');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses WHERE id = ?').get(e.id).c, 0);
});

test('updating an expense with a non-member participant rolls back completely', async () => {
  const e = await createExpense(api, b, G, {
    description: 'Rollback Target',
    amount: '80.00',
    expense_date: '2026-12-16',
    split_type: 'equal',
  });
  const before = { expenses: rowCount('expenses'), splits: rowCount('expense_splits') };
  const r = await api.put(`/api/groups/${G}/expenses/${e.id}`).set('Authorization', `Bearer ${b.token}`).send({
    description: 'Rollback Target',
    amount: '90.00',
    expense_date: '2026-12-16',
    split_type: 'equal',
    participants: [a.id, b.id, c.id, outsider.id],
  });
  assert.equal(r.status, 400);
  const detail = await api.get(`/api/groups/${G}/expenses/${e.id}`).set('Authorization', `Bearer ${b.token}`);
  assert.equal(detail.body.expense.amount_paise, 8000, 'original amount untouched');
  assert.equal(rowCount('expenses'), before.expenses);
  assert.equal(rowCount('expense_splits'), before.splits);
});

test('PUT accepts a member added after the expense was created; balances sum to 0', async () => {
  const g = await createGroup(api, a, 'Late Joiner Group');
  addMember(api, a, g.id, 'bhola@t.test');
  const e = await createExpense(api, a, g.id, {
    description: 'Dinner at Socials Hebbal',
    amount: '5312.00',
    expense_date: '2026-12-21',
    split_type: 'equal',
  });
  assert.equal(e.splits.length, 2, 'created with only the two members present at the time');

  addMember(api, a, g.id, 'chitra@t.test');

  const updated = await api.put(`/api/groups/${g.id}/expenses/${e.id}`).set('Authorization', `Bearer ${a.token}`).send({
    description: 'Dinner at Socials Hebbal',
    amount: '5312.00',
    expense_date: '2026-12-21',
    split_type: 'equal',
    participants: [a.id, b.id, c.id],
  });
  assert.equal(updated.status, 200);
  const splits = updated.body.expense.splits;
  assert.equal(splits.length, 3);
  assert.deepEqual(splits.map((s) => [s.user_id, s.share_paise]), [[a.id, 177067], [b.id, 177067], [c.id, 177066]]);
  assert.equal(splits.reduce((s, x) => s + x.share_paise, 0), 531200, 'integer paise sum exactly to amount');

  const bal = await api.get(`/api/groups/${g.id}/balances`).set('Authorization', `Bearer ${a.token}`);
  assert.equal(bal.status, 200);
  assert.deepEqual(bal.body.balances.map((x) => x.user_id).sort(), [a.id, b.id, c.id].sort());
  assert.equal(bal.body.balances.reduce((s, x) => s + x.balance_paise, 0), 0, 'net balances conserved');
});

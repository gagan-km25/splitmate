import './helpers/env.js';
import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { makeApi, registerUser, createGroup, addMember, createExpense } from './helpers/client.js';
import { closeDb } from '../src/db.js';
import { cleanupTestDb } from './helpers/env.js';

const api = makeApi();

after(() => {
  closeDb();
  cleanupTestDb();
});

const a = await registerUser(api, 'Asha', 'a-asha@t.test');
const b = await registerUser(api, 'Bhola', 'a-bhola@t.test');
const outsider = await registerUser(api, 'Outsider', 'a-out@t.test');

const group = await createGroup(api, a, 'Analytics Group');
addMember(api, a, group.id, 'a-bhola@t.test');
const G = group.id;

await createExpense(api, a, G, {
  description: 'Rent',
  amount: '30000.00',
  expense_date: '2026-11-05',
  category: 'Rent',
  split_type: 'equal',
});
await createExpense(api, b, G, {
  description: 'Groceries week 1',
  amount: '2000.00',
  expense_date: '2026-11-20',
  category: 'Groceries',
  split_type: 'equal',
});
await createExpense(api, a, G, {
  description: 'Dinner',
  amount: '1500.50',
  expense_date: '2026-12-01',
  category: 'Food',
  split_type: 'exact',
  shares: [
    { user_id: a.id, amount_paise: 100050 },
    { user_id: b.id, amount_paise: 50000 },
  ],
});

test('total spend and expense count are exact', async () => {
  const r = await api.get(`/api/groups/${G}/analytics`).set('Authorization', `Bearer ${a.token}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.total_spend_paise, 3000000 + 200000 + 150050);
  assert.equal(r.body.expense_count, 3);
});

test('category breakdown aggregates per category, ordered by spend', async () => {
  const r = await api.get(`/api/groups/${G}/analytics`).set('Authorization', `Bearer ${a.token}`);
  assert.deepEqual(r.body.category_breakdown.map((x) => [x.category, x.total_paise, x.count]), [
    ['Rent', 3000000, 1],
    ['Groceries', 200000, 1],
    ['Food', 150050, 1],
  ]);
});

test('monthly trend buckets by local calendar month', async () => {
  const r = await api.get(`/api/groups/${G}/analytics`).set('Authorization', `Bearer ${a.token}`);
  assert.deepEqual(r.body.monthly_trend, [
    { month: '2026-11', total_paise: 3200000, count: 2 },
    { month: '2026-12', total_paise: 150050, count: 1 },
  ]);
  assert.equal(r.body.timezone, 'Asia/Kolkata');
});

test('member paid vs share stats are exact', async () => {
  const r = await api.get(`/api/groups/${G}/analytics`).set('Authorization', `Bearer ${b.token}`);
  const stats = new Map(r.body.member_stats.map((s) => [s.user_id, s]));
  // a paid rent 3000000 + dinner 150050 = 3150050; shares: rent/2 1500000 + groceries 100000 + dinner 100050 = 1700050
  assert.equal(stats.get(a.id).paid_paise, 3150050);
  assert.equal(stats.get(a.id).share_paise, 1700050);
  // b paid groceries 200000; shares: rent/2 1500000 + groceries 100000 + dinner 50000 = 1650000
  assert.equal(stats.get(b.id).paid_paise, 200000);
  assert.equal(stats.get(b.id).share_paise, 1650000);
  // sanity: shares still sum to the total spend
  assert.equal([...stats.values()].reduce((s, x) => s + x.share_paise, 0), 3350050);
  // paid - share nets to zero across members
  const net = [...stats.values()].reduce((s, x) => s + x.paid_paise - x.share_paise, 0);
  assert.equal(net, 0);
});

test('empty group analytics are all zero with member rows intact', async () => {
  const g2 = await createGroup(api, outsider, 'Empty Analytics');
  const r = await api.get(`/api/groups/${g2.id}/analytics`).set('Authorization', `Bearer ${outsider.token}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.total_spend_paise, 0);
  assert.equal(r.body.expense_count, 0);
  assert.deepEqual(r.body.category_breakdown, []);
  assert.deepEqual(r.body.monthly_trend, []);
  assert.deepEqual(r.body.member_stats, [{ user_id: outsider.id, name: 'Outsider', paid_paise: 0, share_paise: 0 }]);
});

test('analytics validation edge cases on query params', async () => {
  const badCategory = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ category: '' });
  assert.equal(badCategory.status, 200); // empty string = no filter

  const hugeLimit = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ limit: 5000 });
  assert.equal(hugeLimit.status, 400);

  const badLimit = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ limit: 'abc' });
  assert.equal(badLimit.status, 400);

  const inverted = await api.get(`/api/groups/${G}/expenses`).set('Authorization', `Bearer ${a.token}`).query({ from: '2026-12-31', to: '2026-01-01' });
  assert.equal(inverted.status, 200);
  assert.equal(inverted.body.total, 0, 'inverted range matches nothing');
});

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

const a = await registerUser(api, 'Asha', 's-asha@t.test');
const b = await registerUser(api, 'Bhola', 's-bhola@t.test');
const c = await registerUser(api, 'Chitra', 's-chitra@t.test');
const outsider = await registerUser(api, 'Outsider', 's-out@t.test');

const group = await createGroup(api, a, 'Settle Group');
addMember(api, a, group.id, 's-bhola@t.test');
addMember(api, a, group.id, 's-chitra@t.test');
const G = group.id;

// a pays 10.00 equal 3-ways: shares 334/333/333
await createExpense(api, a, G, {
  description: 'Cab',
  amount: '10.00',
  expense_date: '2026-12-20',
  split_type: 'equal',
});
// b pays 5.00 exact: a 200, b 200, c 100
await createExpense(api, b, G, {
  description: 'Tickets',
  amount: '5.00',
  expense_date: '2026-12-20',
  split_type: 'exact',
  shares: [
    { user_id: a.id, amount_paise: 200 },
    { user_id: b.id, amount_paise: 200 },
    { user_id: c.id, amount_paise: 100 },
  ],
});

async function getBalances() {
  const r = await api.get(`/api/groups/${G}/balances`).set('Authorization', `Bearer ${a.token}`);
  assert.equal(r.status, 200);
  return r.body;
}

test('balances sum to zero and match hand-computed values', async () => {
  const data = await getBalances();
  const byUser = new Map(data.balances.map((x) => [x.user_id, x.balance_paise]));
  assert.deepEqual([...byUser.entries()], [[a.id, 466], [b.id, -33], [c.id, -433]]);
  assert.equal(data.balances.reduce((s, x) => s + x.balance_paise, 0), 0);
});

test('suggested greedy transfers settle everyone to zero', async () => {
  const data = await getBalances();
  assert.deepEqual(
    data.suggested_transfers.map((t) => [t.from_user_id, t.to_user_id, t.amount_paise]),
    [[c.id, a.id, 433], [b.id, a.id, 33]]
  );
  const applied = new Map(data.balances.map((x) => [x.user_id, x.balance_paise]));
  for (const t of data.suggested_transfers) {
    applied.set(t.from_user_id, applied.get(t.from_user_id) + t.amount_paise);
    applied.set(t.to_user_id, applied.get(t.to_user_id) - t.amount_paise);
  }
  for (const v of applied.values()) assert.equal(v, 0);
});

test('settlement validation: self-transfer, non-members, and bad amounts rejected', async () => {
  const base = { from_user_id: a.id, to_user_id: a.id, amount_paise: 100 };
  const self = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${a.token}`).send(base);
  assert.equal(self.status, 400);

  const nonMember = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${a.token}`).send({
    from_user_id: a.id, to_user_id: outsider.id, amount_paise: 100, note: 'Should fail on membership',
  });
  assert.equal(nonMember.status, 400);
  assert.equal(nonMember.body.error, 'Both users must be members of this group');

  for (const amount of [0, -5, 1.5, '100', 9007199254740993]) {
    const r = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${a.token}`).send({
      from_user_id: c.id, to_user_id: a.id, amount_paise: amount, note: 'Bad amount',
    });
    assert.equal(r.status, 400, `amount ${amount}`);
  }
});

test('recording a settlement updates balances accurately (debtor up, creditor down)', async () => {
  const r = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${c.token}`).send({
    from_user_id: c.id, to_user_id: a.id, amount_paise: 300, note: 'UPI transfer',
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.settlement.amount_paise, 300);
  assert.equal(r.body.settlement.from_name, 'Chitra');

  const data = await getBalances();
  const byUser = new Map(data.balances.map((x) => [x.user_id, x.balance_paise]));
  assert.equal(byUser.get(a.id), 166);
  assert.equal(byUser.get(c.id), -133);
  assert.equal(data.balances.reduce((s, x) => s + x.balance_paise, 0), 0);

  const ledger = await api.get(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${b.token}`);
  assert.equal(ledger.body.settlements.length, 1);
  assert.equal(ledger.body.settlements[0].created_by, c.id);
});

test('settlement deletion: plain member 403, creator 204, balances revert', async () => {
  const ledger = await api.get(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${b.token}`);
  const id = ledger.body.settlements[0].id;

  const forbidden = await api.delete(`/api/groups/${G}/settlements/${id}`).set('Authorization', `Bearer ${b.token}`);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error, 'Only the creator or a group admin can delete a settlement');

  const ok = await api.delete(`/api/groups/${G}/settlements/${id}`).set('Authorization', `Bearer ${c.token}`);
  assert.equal(ok.status, 204);

  const data = await getBalances();
  assert.deepEqual(data.balances.map((x) => x.balance_paise), [466, -33, -433]);
});

test('isolation: balances/analytics/settlements 404s identical for non-member vs nonexistent group', async () => {
  for (const path of ['balances', 'analytics', 'settlements']) {
    const ghost = await api.get(`/api/groups/999999/${path}`).set('Authorization', `Bearer ${a.token}`);
    const out = await api.get(`/api/groups/${G}/${path}`).set('Authorization', `Bearer ${outsider.token}`);
    assert.equal(ghost.status, 404, path);
    assert.equal(out.status, 404, path);
    assert.deepEqual(ghost.body, out.body, path);
    assert.deepEqual(ghost.body, { error: 'Group not found' }, path);
  }

  const ghostPost = await api.post('/api/groups/999999/settlements').set('Authorization', `Bearer ${a.token}`).send({
    from_user_id: a.id, to_user_id: b.id, amount_paise: 100,
  });
  const outPost = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${outsider.token}`).send({
    from_user_id: a.id, to_user_id: b.id, amount_paise: 100,
  });
  assert.equal(ghostPost.status, 404);
  assert.equal(outPost.status, 404);
  assert.deepEqual(ghostPost.body, outPost.body);
});

test('isolation: settlement-detail 404s are identical across nonexistent/non-member/mismatched cases', async () => {
  const memberGhost = await api.delete(`/api/groups/${G}/settlements/999999`).set('Authorization', `Bearer ${a.token}`);
  const outGhost = await api.delete(`/api/groups/${G}/settlements/999999`).set('Authorization', `Bearer ${outsider.token}`);
  const bothGhost = await api.delete('/api/groups/999999/settlements/999999').set('Authorization', `Bearer ${a.token}`);
  assert.equal(memberGhost.status, 404);
  assert.equal(outGhost.status, 404);
  assert.deepEqual(memberGhost.body, outGhost.body);
  assert.deepEqual(memberGhost.body, bothGhost.body);
  assert.deepEqual(memberGhost.body, { error: 'Settlement not found' });

  // a REAL settlement in another group is equally invisible
  const g2 = await createGroup(api, outsider, 'Settle Outsider');
  addMember(api, outsider, g2.id, 's-bhola@t.test');
  const real = await api.post(`/api/groups/${g2.id}/settlements`).set('Authorization', `Bearer ${outsider.token}`).send({
    from_user_id: b.id, to_user_id: outsider.id, amount_paise: 50, note: 'Cross-group real settlement',
  });
  assert.equal(real.status, 201);
  const outReal = await api.delete(`/api/groups/${G}/settlements/${real.body.settlement.id}`).set('Authorization', `Bearer ${a.token}`);
  assert.equal(outReal.status, 404);
  assert.deepEqual(outReal.body, memberGhost.body);
});

test('settlement body validation catches missing/invalid fields', async () => {
  const missing = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${a.token}`).send({});
  assert.equal(missing.status, 400);

  const badFrom = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${a.token}`).send({
    from_user_id: 'a', to_user_id: b.id, amount_paise: 100,
  });
  assert.equal(badFrom.status, 400);

  const longNote = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${a.token}`).send({
    from_user_id: a.id, to_user_id: b.id, amount_paise: 100, note: 'x'.repeat(201),
  });
  assert.equal(longNote.status, 400);
});

test('settlement description (note) is required and trimmed', async () => {
  const base = { from_user_id: a.id, to_user_id: b.id, amount_paise: 100 };
  const cases = [
    ['missing', { ...base }, 'note must be a string'],
    ['empty', { ...base, note: '' }, 'note must be at least 1 character'],
    ['whitespace-only', { ...base, note: '   ' }, 'note must be at least 1 character'],
    ['non-string', { ...base, note: 123 }, 'note must be a string'],
    ['null', { ...base, note: null }, 'note must be a string'],
  ];
  for (const [label, body, expected] of cases) {
    const r = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${a.token}`).send(body);
    assert.equal(r.status, 400, label);
    assert.equal(r.body.error, expected, label);
  }

  const ok = await api.post(`/api/groups/${G}/settlements`).set('Authorization', `Bearer ${a.token}`).send({
    ...base, amount_paise: 101, note: '  UPI — settled up  ',
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.settlement.note, 'UPI — settled up', 'stored value is trimmed');
});

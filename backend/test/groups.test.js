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

const alice = await registerUser(api, 'Alice', 'alice@t.test');
const bob = await registerUser(api, 'Bob', 'bob@t.test');
const carol = await registerUser(api, 'Carol', 'carol@t.test');
const mallory = await registerUser(api, 'Mallory', 'mallory@t.test');

test('creating a group atomically makes the creator the sole owner', async () => {
  const group = await createGroup(api, alice, 'Trip');
  assert.equal(group.my_role, 'owner');
  assert.equal(group.member_count, 1);
  assert.equal(group.my_balance_paise, 0);

  const detail = await api.get(`/api/groups/${group.id}`).set('Authorization', `Bearer ${alice.token}`);
  assert.equal(detail.body.members.length, 1);
  assert.equal(detail.body.members[0].role, 'owner');
});

test('GET /groups lists only the caller groups with balance and member count', async () => {
  const group = await createGroup(api, bob, 'Bob Only');
  const mine = await api.get('/api/groups').set('Authorization', `Bearer ${bob.token}`);
  assert.ok(mine.body.groups.some((g) => g.id === group.id));
  const others = await api.get('/api/groups').set('Authorization', `Bearer ${alice.token}`);
  assert.ok(!others.body.groups.some((g) => g.id === group.id));
  assert.ok(others.body.groups.some((g) => g.name === 'Trip'));
});

test('group detail 404s are indistinguishable: nonexistent vs non-member', async () => {
  const group = await createGroup(api, alice, 'Secret');
  const ghost = await api.get('/api/groups/999999').set('Authorization', `Bearer ${alice.token}`);
  const noAccess = await api.get(`/api/groups/${group.id}`).set('Authorization', `Bearer ${mallory.token}`);
  assert.equal(ghost.status, 404);
  assert.equal(noAccess.status, 404);
  assert.deepEqual(ghost.body, noAccess.body);
  assert.deepEqual(ghost.body, { error: 'Group not found' });
  assert.equal(noAccess.status, ghost.status);
});

test('PATCH requires admin role inside the group (403), invisible groups 404', async () => {
  const group = await createGroup(api, alice, 'Patchable');
  addMember(api, alice, group.id, 'bob@t.test');

  const memberPatch = await api.patch(`/api/groups/${group.id}`).set('Authorization', `Bearer ${bob.token}`).send({ name: 'Nope' });
  assert.equal(memberPatch.status, 403);
  assert.equal(memberPatch.body.error, 'Only group admins or the owner can perform this action');

  const ghost = await api.patch('/api/groups/999999').set('Authorization', `Bearer ${alice.token}`).send({ name: 'X' });
  const out = await api.patch(`/api/groups/${group.id}`).set('Authorization', `Bearer ${mallory.token}`).send({ name: 'X' });
  assert.equal(ghost.status, 404);
  assert.equal(out.status, 404);
  assert.deepEqual(ghost.body, out.body);

  const ownerPatch = await api.patch(`/api/groups/${group.id}`).set('Authorization', `Bearer ${alice.token}`).send({ name: 'Renamed' });
  assert.equal(ownerPatch.status, 200);
  assert.equal(ownerPatch.body.group.name, 'Renamed');

  const emptyPatch = await api.patch(`/api/groups/${group.id}`).set('Authorization', `Bearer ${alice.token}`).send({});
  assert.equal(emptyPatch.status, 400);
});

test('DELETE group: member 403, non-member 404, owner 204 then gone', async () => {
  const group = await createGroup(api, bob, 'Doomed');
  addMember(api, bob, group.id, 'carol@t.test');

  const memberDel = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${carol.token}`);
  assert.equal(memberDel.status, 403);
  assert.equal(memberDel.body.error, 'Only group admins or the owner can perform this action');

  const outDel = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${mallory.token}`);
  assert.equal(outDel.status, 404);
  assert.deepEqual(outDel.body, { error: 'Group not found' });

  const ownerDel = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(ownerDel.status, 204);
  const gone = await api.get(`/api/groups/${group.id}`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(gone.status, 404);
});

test('group admin can delete a fully settled group; cascade removes everything; pending blocks first', async () => {
  const group = await createGroup(api, bob, 'Admin Doomed');
  await addMember(api, bob, group.id, 'carol@t.test');
  await addMember(api, bob, group.id, 'alice@t.test');
  db.prepare("UPDATE group_members SET role = 'admin' WHERE group_id = ? AND user_id = ?").run(group.id, carol.id);
  const role = db
    .prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?')
    .get(group.id, carol.id);
  assert.equal(role.role, 'admin', 'carol promoted to admin');

  const e = await createExpense(api, bob, group.id, {
    description: 'Cascade dinner',
    amount: '60.00',
    expense_date: '2026-12-20',
    split_type: 'equal',
  });
  await api.post(`/api/groups/${group.id}/settlements`).set('Authorization', `Bearer ${bob.token}`).send({
    from_user_id: carol.id, to_user_id: bob.id, amount_paise: 500, note: 'Partial before deletion',
  });

  // bob +3500, carol -1500, alice -2000 (payer owes their share too) →
  // deletion blocked for BOTH owner and admin
  const ownerBlocked = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(ownerBlocked.status, 409);
  assert.match(ownerBlocked.body.error, /settlements are pending/i);
  assert.match(ownerBlocked.body.error, /3500 paise unsettled across 2 transfers/);

  const adminBlocked = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${carol.token}`);
  assert.equal(adminBlocked.status, 409);
  assert.match(adminBlocked.body.error, /settlements are pending/i);

  // plain member 403 and non-member 404 even while settlements are pending
  const memberDel = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${alice.token}`);
  assert.equal(memberDel.status, 403);
  assert.equal(memberDel.body.error, 'Only group admins or the owner can perform this action');
  const outDel = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${mallory.token}`);
  assert.equal(outDel.status, 404);
  assert.deepEqual(outDel.body, { error: 'Group not found' });

  // nothing was deleted
  const gid = group.id;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses WHERE group_id = ?').get(gid).c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expense_splits WHERE expense_id = ?').get(e.id).c, 3, 'equal split defaults to all three members');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM settlements WHERE group_id = ?').get(gid).c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM group_members WHERE group_id = ?').get(gid).c, 3);

  const detail = await api.get(`/api/groups/${gid}`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(detail.body.group.has_pending_settlements, true);
  assert.equal(detail.body.group.open_debt_paise, 3500);
  assert.equal(detail.body.group.pending_transfer_count, 2, 'two debtors settle up to bob');

  // full settlement zeroes every balance (carol -1500, alice -2000 → both pay bob)
  await api.post(`/api/groups/${gid}/settlements`).set('Authorization', `Bearer ${carol.token}`).send({
    from_user_id: carol.id, to_user_id: bob.id, amount_paise: 1500, note: 'Settle part 1',
  });
  await api.post(`/api/groups/${gid}/settlements`).set('Authorization', `Bearer ${alice.token}`).send({
    from_user_id: alice.id, to_user_id: bob.id, amount_paise: 2000, note: 'Settle part 2',
  });
  const after = await api.get(`/api/groups/${gid}`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(after.body.group.has_pending_settlements, false);
  assert.equal(after.body.group.open_debt_paise, 0);
  assert.equal(after.body.group.pending_transfer_count, 0);

  const adminDel = await api.delete(`/api/groups/${gid}`).set('Authorization', `Bearer ${carol.token}`);
  assert.equal(adminDel.status, 204, 'admin may delete once fully settled');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses WHERE group_id = ?').get(gid).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expense_splits WHERE expense_id = ?').get(e.id).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM settlements WHERE group_id = ?').get(gid).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM group_members WHERE group_id = ?').get(gid).c, 0);
});

test('group detail exposes the pending settlement summary across the settle lifecycle', async () => {
  const group = await createGroup(api, alice, 'Pending Lifecycle');
  await addMember(api, alice, group.id, 'bob@t.test');
  const gid = group.id;
  const get = async () => {
    const r = await api.get(`/api/groups/${gid}`).set('Authorization', `Bearer ${alice.token}`);
    assert.equal(r.status, 200);
    return r.body.group;
  };

  let g = await get();
  assert.equal(g.has_pending_settlements, false);
  assert.equal(g.open_debt_paise, 0);
  assert.equal(g.pending_transfer_count, 0);

  await createExpense(api, alice, gid, {
    description: 'Lifecycle lunch',
    amount: '30.00',
    expense_date: '2026-12-20',
    split_type: 'equal',
  });
  g = await get();
  // alice paid 3000 and also owes 1500 of it → +1500; bob -1500
  assert.equal(g.has_pending_settlements, true);
  assert.equal(g.open_debt_paise, 1500);
  assert.equal(g.pending_transfer_count, 1);

  await api.post(`/api/groups/${gid}/settlements`).set('Authorization', `Bearer ${bob.token}`).send({
    from_user_id: bob.id, to_user_id: alice.id, amount_paise: 1500, note: 'Full settle',
  });
  g = await get();
  assert.equal(g.has_pending_settlements, false);
  assert.equal(g.open_debt_paise, 0);
  assert.equal(g.pending_transfer_count, 0);
});

test('owner can delete a group once every balance is settled to zero', async () => {
  const group = await createGroup(api, alice, 'Owner Settles');
  await addMember(api, alice, group.id, 'bob@t.test');
  await createExpense(api, alice, group.id, {
    description: 'Owner cab',
    amount: '20.00',
    expense_date: '2026-12-20',
    split_type: 'equal',
  });

  const blocked = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${alice.token}`);
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /settlements are pending/i);

  await api.post(`/api/groups/${group.id}/settlements`).set('Authorization', `Bearer ${bob.token}`).send({
    from_user_id: bob.id, to_user_id: alice.id, amount_paise: 1000, note: 'Full settle',
  });
  const ok = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${alice.token}`);
  assert.equal(ok.status, 204);
});

test('adding members requires admin, existing registration, and no duplication', async () => {
  const group = await createGroup(api, alice, 'Members');
  addMember(api, alice, group.id, 'bob@t.test');

  const memberAdd = await api.post(`/api/groups/${group.id}/members`).set('Authorization', `Bearer ${bob.token}`).send({ email: 'carol@t.test' });
  assert.equal(memberAdd.status, 403);

  const unknown = await api.post(`/api/groups/${group.id}/members`).set('Authorization', `Bearer ${alice.token}`).send({ email: 'ghost@t.test' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, 'No registered user with that email');

  const dup = await api.post(`/api/groups/${group.id}/members`).set('Authorization', `Bearer ${alice.token}`).send({ email: 'bob@t.test' });
  assert.equal(dup.status, 409);

  const ok = await api.post(`/api/groups/${group.id}/members`).set('Authorization', `Bearer ${alice.token}`).send({ email: 'CAROL@t.test' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.member.role, 'member');
});

test('member removal rules: member 403, non-member 404 Member not found, sole owner protected', async () => {
  const group = await createGroup(api, alice, 'Rules');
  addMember(api, alice, group.id, 'bob@t.test');
  addMember(api, alice, group.id, 'carol@t.test');

  const memberRemove = await api.delete(`/api/groups/${group.id}/members/${alice.id}`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(memberRemove.status, 403);
  assert.equal(memberRemove.body.error, 'Only group admins or the owner can remove members');

  const ghostTarget = await api.delete(`/api/groups/${group.id}/members/999999`).set('Authorization', `Bearer ${alice.token}`);
  assert.equal(ghostTarget.status, 404);
  assert.deepEqual(ghostTarget.body, { error: 'Member not found' });

  // non-member caller gets the SAME member-scoped 404 body
  const outRemove = await api.delete(`/api/groups/${group.id}/members/${bob.id}`).set('Authorization', `Bearer ${mallory.token}`);
  assert.equal(outRemove.status, 404);
  assert.deepEqual(outRemove.body, ghostTarget.body);

  const soleOwner = await api.delete(`/api/groups/${group.id}/members/${alice.id}`).set('Authorization', `Bearer ${alice.token}`);
  assert.equal(soleOwner.status, 409);
  assert.match(soleOwner.body.error, /sole owner/);

  const leave = await api.delete(`/api/groups/${group.id}/members/${bob.id}`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(leave.status, 204);
  const gone = await api.get(`/api/groups/${group.id}`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(gone.status, 404);
});

test('plain members appear in balances but only admins manage the group', async () => {
  const group = await createGroup(api, alice, 'Misc');
  addMember(api, alice, group.id, 'bob@t.test');
  const balances = await api.get(`/api/groups/${group.id}/balances`).set('Authorization', `Bearer ${bob.token}`);
  assert.equal(balances.status, 200);
  assert.equal(balances.body.balances.length, 2);
  assert.equal(balances.body.balances.reduce((s, b) => s + b.balance_paise, 0), 0);
});

// --- GET /api/groups/dashboard ----------------------------------------------

const dashOwner = await registerUser(api, 'Dash Owner', 'dash-a@t.test');
const dashMate = await registerUser(api, 'Dash Mate', 'dash-b@t.test');
const dashOther = await registerUser(api, 'Dash Other', 'dash-c@t.test');
const DG = (await createGroup(api, dashOwner, 'Dash Trip')).id;
await addMember(api, dashOwner, DG, 'dash-b@t.test');
await createExpense(api, dashOwner, DG, {
  description: 'Dash cab',
  amount: '90.00',
  expense_date: '2026-12-20',
  split_type: 'equal',
});
await api.post(`/api/groups/${DG}/settlements`).set('Authorization', `Bearer ${dashOwner.token}`).send({
  from_user_id: dashMate.id, to_user_id: dashOwner.id, amount_paise: 500, note: 'Dashboard settlement',
});

test('dashboard requires authentication', async () => {
  const r = await api.get('/api/groups/dashboard');
  assert.equal(r.status, 401);
  assert.deepEqual(r.body, { error: 'Unauthorized' });
});

test('owner dashboard totals, group summary, and suggested settlements are exact', async () => {
  const r = await api.get('/api/groups/dashboard').set('Authorization', `Bearer ${dashOwner.token}`);
  assert.equal(r.status, 200);
  // 90.00 equal 2 ways (4500/4500) paid by owner, then mate pays owner 500:
  // owner net = 9000 - 4500 - 500 = +4000, mate = -4000.
  assert.deepEqual(r.body.totals, {
    owed_to_me_paise: 4000,
    i_owe_paise: 0,
    group_count: 1,
    unique_member_count: 2,
    total_expense_count: 1,
  });
  const g = r.body.groups.find((x) => x.id === DG);
  assert.equal(g.my_role, 'owner');
  assert.equal(g.member_count, 2);
  assert.equal(g.expense_count, 1);
  assert.equal(g.total_spend_paise, 9000);
  assert.equal(g.my_balance_paise, 4000);
  assert.equal(g.open_debt_paise, 4000);
  assert.ok(g.last_activity_at);
  assert.deepEqual(g.members_preview.map((m) => m.name), ['Dash Owner', 'Dash Mate']);
  assert.deepEqual(r.body.suggested_settlements, [
    {
      group_id: DG,
      group_name: 'Dash Trip',
      from_user_id: dashMate.id,
      to_user_id: dashOwner.id,
      from_name: 'Dash Mate',
      to_name: 'Dash Owner',
      amount_paise: 4000,
    },
  ]);
});

test('recent_activity is newest-first and includes both expenses and settlements', async () => {
  const r = await api.get('/api/groups/dashboard').set('Authorization', `Bearer ${dashOwner.token}`);
  const items = r.body.recent_activity;
  assert.equal(items.length, 2);
  assert.equal(items[0].type, 'settlement');
  assert.equal(items[0].title, 'Dashboard settlement');
  assert.equal(items[0].actor_name, 'Dash Mate');
  assert.equal(items[0].counterparty_name, 'Dash Owner');
  assert.equal(items[0].amount_paise, 500);
  assert.ok(items[0].timestamp >= items[1].timestamp);
  assert.equal(items[1].type, 'expense');
  assert.equal(items[1].title, 'Dash cab');
  assert.equal(items[1].actor_name, 'Dash Owner');
  assert.equal(items[1].amount_paise, 9000);
});

test('dashboard is strictly membership-scoped; members see exactly their shared data', async () => {
  const out = await api.get('/api/groups/dashboard').set('Authorization', `Bearer ${dashOther.token}`);
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.totals, {
    owed_to_me_paise: 0,
    i_owe_paise: 0,
    group_count: 0,
    unique_member_count: 0,
    total_expense_count: 0,
  });
  assert.deepEqual(out.body.groups, []);
  assert.deepEqual(out.body.suggested_settlements, []);
  assert.deepEqual(out.body.recent_activity, []);
  assert.ok(!JSON.stringify(out.body).includes('Dash Trip'), 'no leakage of other groups');

  const mate = await api.get('/api/groups/dashboard').set('Authorization', `Bearer ${dashMate.token}`);
  assert.equal(mate.status, 200);
  assert.equal(mate.body.totals.owed_to_me_paise, 0);
  assert.equal(mate.body.totals.i_owe_paise, 4000);
  assert.equal(mate.body.suggested_settlements.length, 1);
  assert.equal(mate.body.suggested_settlements[0].from_user_id, dashMate.id);
  assert.equal(mate.body.groups.length, 1);
});

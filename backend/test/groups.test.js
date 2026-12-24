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

test('group admin can delete a group; cascade removes expenses, splits, settlements, members', async () => {
  const group = await createGroup(api, bob, 'Admin Doomed');
  await addMember(api, bob, group.id, 'carol@t.test');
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

  const adminDel = await api.delete(`/api/groups/${group.id}`).set('Authorization', `Bearer ${carol.token}`);
  assert.equal(adminDel.status, 204, 'admin may delete the group');

  const gid = group.id;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses WHERE group_id = ?').get(gid).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expense_splits WHERE expense_id = ?').get(e.id).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM settlements WHERE group_id = ?').get(gid).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM group_members WHERE group_id = ?').get(gid).c, 0);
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

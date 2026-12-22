import './helpers/env.js';
import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { makeApi, registerUser } from './helpers/client.js';
import { db, closeDb } from '../src/db.js';
import { cleanupTestDb } from './helpers/env.js';

const api = makeApi();

after(() => {
  closeDb();
  cleanupTestDb();
});

test('register returns 201 with token and normalized email', async () => {
  const r = await api.post('/api/auth/register').send({ name: 'Riya', email: '  Riya@Test.COM ', password: 'SuperSecret1' });
  assert.equal(r.status, 201);
  assert.ok(r.body.token);
  assert.equal(r.body.user.email, 'riya@test.com');
  assert.equal(r.body.user.name, 'Riya');
});

test('duplicate email registration returns 409', async () => {
  const r = await api.post('/api/auth/register').send({ name: 'Riya 2', email: 'riya@test.com', password: 'SuperSecret1' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'Email already registered');
});

test('register validates name, email, and password length', async () => {
  const cases = [
    { name: '', email: 'a@b.co', password: 'SuperSecret1' },
    { name: 'X', email: 'not-an-email', password: 'SuperSecret1' },
    { name: 'X', email: 'a@b.co', password: 'short' },
    { name: 'X', email: 'a@b.co', password: 'SuperSecret1'.repeat(30) },
    { email: 'a@b.co', password: 'SuperSecret1' },
    { name: 'X', password: 'SuperSecret1' },
    { name: 'X', email: 'a@b.co' },
  ];
  for (const body of cases) {
    const r = await api.post('/api/auth/register').send(body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
});

test('login succeeds with correct credentials', async () => {
  const r = await api.post('/api/auth/login').send({ email: 'riya@test.com', password: 'SuperSecret1' });
  assert.equal(r.status, 200);
  assert.ok(r.body.token);
  assert.equal(r.body.user.email, 'riya@test.com');
});

test('login rejects wrong password generically', async () => {
  const wrong = await api.post('/api/auth/login').send({ email: 'riya@test.com', password: 'WrongPassword' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, 'Invalid email or password');

  const ghost = await api.post('/api/auth/login').send({ email: 'ghost@nowhere.test', password: 'Whatever123' });
  assert.equal(ghost.status, 401);
  assert.equal(ghost.body.error, wrong.body.error, 'identical error — no email enumeration');
});

test('/me works with a valid token and verifies the user still exists', async () => {
  const user = await registerUser(api, 'Mia', 'mia@test.com');
  const me = await api.get('/api/auth/me').set('Authorization', `Bearer ${user.token}`);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, user.id);

  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  const deleted = await api.get('/api/auth/me').set('Authorization', `Bearer ${user.token}`);
  assert.equal(deleted.status, 401);
  assert.equal(deleted.body.error, 'Unauthorized');
});

test('missing, malformed, and garbage tokens all yield identical 401 bodies', async () => {
  const bodies = [];
  const noToken = await api.get('/api/auth/me');
  bodies.push(noToken.body);
  const badHeader = await api.get('/api/auth/me').set('Authorization', 'Token abc');
  bodies.push(badHeader.body);
  const garbage = await api.get('/api/auth/me').set('Authorization', 'Bearer garbage.token.here');
  bodies.push(garbage.body);
  const tampered = await api
    .get('/api/auth/me')
    .set('Authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjF9.tampered-signature');
  bodies.push(tampered.body);
  for (const b of bodies) assert.deepEqual(b, { error: 'Unauthorized' });
  for (const status of [noToken.status, badHeader.status, garbage.status, tampered.status]) {
    assert.equal(status, 401);
  }
});

test('password_hash never appears in any response', async () => {
  const email = 'hashcheck@test.com';
  const reg = await api.post('/api/auth/register').send({ name: 'Hash', email, password: 'SuperSecret1' });
  const login = await api.post('/api/auth/login').send({ email, password: 'SuperSecret1' });
  const me = await api.get('/api/auth/me').set('Authorization', `Bearer ${login.body.token}`);

  const stored = db.prepare('SELECT password_hash FROM users WHERE email = ?').get(email);
  assert.ok(stored.password_hash.startsWith('$2'), 'hash stored bcrypt-style');
  const prefix = stored.password_hash.slice(0, 12);
  for (const res of [reg, login, me]) {
    assert.ok(!JSON.stringify(res.body).includes(prefix), 'hash prefix absent');
    assert.ok(!JSON.stringify(res.body).includes('password_hash'), 'password_hash key absent');
  }
});

test('invalid JSON body maps to 400 with a friendly message', async () => {
  const r = await api.post('/api/auth/login').set('Content-Type', 'application/json').send('{"broken":');
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'Invalid JSON body');
});

test('oversized body maps to 413', async () => {
  const big = { name: 'x'.repeat(200000), email: 'big@test.com', password: 'SuperSecret1' };
  const r = await api.post('/api/auth/register').send(big);
  assert.equal(r.status, 413);
  assert.equal(r.body.error, 'Request body too large');
});

test('change-password requires authentication', async () => {
  const r = await api.post('/api/auth/change-password').send({ current_password: 'Whatever1', new_password: 'NewPassword1' });
  assert.equal(r.status, 401);
  assert.deepEqual(r.body, { error: 'Unauthorized' });
});

test('change-password rejects a wrong current password; old password still logs in', async () => {
  const u = await registerUser(api, 'Pw Wrong', 'pw-wrong@test.com', 'OldPassword1');
  const r = await api.post('/api/auth/change-password').set('Authorization', `Bearer ${u.token}`).send({
    current_password: 'WrongCurrent1', new_password: 'NewPassword1',
  });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'Current password is incorrect.');

  const stillWorks = await api.post('/api/auth/login').send({ email: 'pw-wrong@test.com', password: 'OldPassword1' });
  assert.equal(stillWorks.status, 200, 'failed attempt must not change the hash');
});

test('change-password validates the new password with the signup rule', async () => {
  const u = await registerUser(api, 'Pw Rule', 'pw-rule@test.com', 'OldPassword1');
  const auth = { Authorization: `Bearer ${u.token}` };
  for (const new_password of [undefined, null, 12345678, 'short', 'x'.repeat(201)]) {
    const r = await api.post('/api/auth/change-password').set(auth).send({ current_password: 'OldPassword1', new_password });
    assert.equal(r.status, 400, JSON.stringify(new_password));
    assert.ok(r.body.error, 'error message present');
  }
});

test('change-password rejects a new password identical to the current one', async () => {
  const u = await registerUser(api, 'Pw Same', 'pw-same@test.com', 'SamePass99');
  const r = await api.post('/api/auth/change-password').set('Authorization', `Bearer ${u.token}`).send({
    current_password: 'SamePass99', new_password: 'SamePass99',
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'New password must be different from your current password.');
});

test('spoofed user_id / email in the body is ignored — only the JWT caller rotates', async () => {
  const a = await registerUser(api, 'Pw Caller', 'pw-caller@test.com', 'OldPassword1');
  const b = await registerUser(api, 'Pw Target', 'pw-target@test.com', 'TargetPass1');
  const r = await api.post('/api/auth/change-password').set('Authorization', `Bearer ${a.token}`).send({
    current_password: 'OldPassword1',
    new_password: 'NewPassword1',
    user_id: b.id,
    email: b.email,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.message, 'Password updated successfully.');

  const bUnchanged = await api.post('/api/auth/login').send({ email: 'pw-target@test.com', password: 'TargetPass1' });
  assert.equal(bUnchanged.status, 200, 'target user password untouched');
  const bNotRotated = await api.post('/api/auth/login').send({ email: 'pw-target@test.com', password: 'NewPassword1' });
  assert.equal(bNotRotated.status, 401);
});

test('change-password happy path: old login fails, new login succeeds', async () => {
  const u = await registerUser(api, 'Pw Happy', 'pw-happy@test.com', 'OldPassword1');
  const r = await api.post('/api/auth/change-password').set('Authorization', `Bearer ${u.token}`).send({
    current_password: 'OldPassword1', new_password: 'NewPassword1',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.message, 'Password updated successfully.');

  const oldLogin = await api.post('/api/auth/login').send({ email: 'pw-happy@test.com', password: 'OldPassword1' });
  assert.equal(oldLogin.status, 401);
  const newLogin = await api.post('/api/auth/login').send({ email: 'pw-happy@test.com', password: 'NewPassword1' });
  assert.equal(newLogin.status, 200);
  assert.ok(newLogin.body.token);
});

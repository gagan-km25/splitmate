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

import './helpers/env.js';
import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { makeApi, registerUser } from './helpers/client.js';
import { db, closeDb } from '../src/db.js';
import { setTestOutbox } from '../src/utils/mailer.js';
import { cleanupTestDb } from './helpers/env.js';

const api = makeApi();

// In-memory outbox: no SMTP, no network, no .env. The hook captures the full
// message, including the raw reset URL the email would carry.
const outbox = [];
setTestOutbox((msg) => outbox.push(msg));

after(() => {
  closeDb();
  cleanupTestDb();
});

const GENERIC_200 =
  'If an account exists for that email, a password reset link has been sent.';
const GENERIC_400 = 'This reset link is invalid or has expired.';

const ru = await registerUser(api, 'Reset User', 'reset@t.test', 'OldPass123');

function latestRawToken() {
  const url = outbox[outbox.length - 1].resetUrl;
  return new URL(url).searchParams.get('token');
}

test('forgot-password validates the email (missing and malformed rejected)', async () => {
  const missing = await api.post('/api/auth/forgot-password').send({});
  assert.equal(missing.status, 400);
  assert.ok(missing.body.error);

  const malformed = await api.post('/api/auth/forgot-password').send({ email: 'not-an-email' });
  assert.equal(malformed.status, 400);
  assert.ok(malformed.body.error);
});

test('known and unknown emails get the identical generic 200; only known emails send', async () => {
  const before = outbox.length;
  const unknown = await api.post('/api/auth/forgot-password').send({ email: 'ghost@t.test' });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body, { message: GENERIC_200 });
  assert.equal(outbox.length, before, 'unknown email sends nothing');
  assert.ok(!JSON.stringify(unknown.body).includes('token'), 'no token in HTTP response');

  const known = await api.post('/api/auth/forgot-password').send({ email: ru.email });
  assert.equal(known.status, 200);
  assert.deepEqual(known.body, unknown.body, 'identical body for known and unknown emails');
  assert.equal(outbox.length, before + 1, 'known email sends exactly one email');
  assert.equal(outbox[outbox.length - 1].to, ru.email);
});

test('database stores only the SHA-256 hash — the raw token appears nowhere', async () => {
  await api.post('/api/auth/forgot-password').send({ email: ru.email });
  const raw = latestRawToken();
  assert.match(raw, /^[0-9a-f]{64}$/, 'raw token is 32 random bytes hex');

  const rows = db.prepare('SELECT * FROM password_reset_tokens').all();
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.match(row.token_hash, /^[0-9a-f]{64}$/, 'stored digest is SHA-256 hex');
    assert.notEqual(row.token_hash, raw, 'raw token never stored in token_hash');
  }
  assert.ok(!JSON.stringify(rows).includes(raw), 'raw token absent from every stored column');
});

test('missing or unknown reset tokens are rejected with the generic error', async () => {
  const missing = await api.post('/api/auth/reset-password').send({ new_password: 'NewPass123' });
  assert.equal(missing.status, 400);
  assert.ok(missing.body.error);

  const unknown = await api.post('/api/auth/reset-password').send({ token: 'deadbeef'.repeat(8), new_password: 'NewPass123' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, GENERIC_400);
});

test('expired tokens are rejected with the same generic error', async () => {
  await api.post('/api/auth/forgot-password').send({ email: ru.email });
  const raw = latestRawToken();
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(raw).digest('hex');
  db.prepare('UPDATE password_reset_tokens SET expires_at = ? WHERE token_hash = ?')
    .run('2000-01-01T00:00:00.000Z', hash);

  const r = await api.post('/api/auth/reset-password').send({ token: raw, new_password: 'NewPass123' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, GENERIC_400);
});

test('invalid new_password leaves the token unburned and still usable', async () => {
  await api.post('/api/auth/forgot-password').send({ email: ru.email });
  const raw = latestRawToken();

  const bad = await api.post('/api/auth/reset-password').send({ token: raw, new_password: 'short' });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.error);

  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(raw).digest('hex');
  const row = db.prepare('SELECT used_at FROM password_reset_tokens WHERE token_hash = ?').get(hash);
  assert.equal(row.used_at, null, 'validation failure must not consume the token');

  const ok = await api.post('/api/auth/reset-password').send({ token: raw, new_password: 'NewPass123' });
  assert.equal(ok.status, 200);
});

test('happy path: reset succeeds, old login fails, new login succeeds', async () => {
  const u = await registerUser(api, 'Reset Happy', 'reset-happy@t.test', 'OldPass123');
  await api.post('/api/auth/forgot-password').send({ email: u.email });
  const raw = latestRawToken();

  const r = await api.post('/api/auth/reset-password').send({ token: raw, new_password: 'NewPass123' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { message: 'Password has been reset. You can now sign in.' });

  const oldLogin = await api.post('/api/auth/login').send({ email: u.email, password: 'OldPass123' });
  assert.equal(oldLogin.status, 401);
  const newLogin = await api.post('/api/auth/login').send({ email: u.email, password: 'NewPass123' });
  assert.equal(newLogin.status, 200);
  assert.ok(newLogin.body.token);
});

test('reset tokens are single-use: reuse gets the generic error', async () => {
  const u = await registerUser(api, 'Reset Once', 'reset-once@t.test', 'OldPass123');
  await api.post('/api/auth/forgot-password').send({ email: u.email });
  const raw = latestRawToken();

  const first = await api.post('/api/auth/reset-password').send({ token: raw, new_password: 'NewPass123' });
  assert.equal(first.status, 200);

  const second = await api.post('/api/auth/reset-password').send({ token: raw, new_password: 'AnotherPass1' });
  assert.equal(second.status, 400);
  assert.equal(second.body.error, GENERIC_400);
});

test('a newer reset link invalidates all earlier unused links', async () => {
  const u = await registerUser(api, 'Reset Latest', 'reset-latest@t.test', 'OldPass123');
  await api.post('/api/auth/forgot-password').send({ email: u.email });
  const first = latestRawToken();
  await api.post('/api/auth/forgot-password').send({ email: u.email });
  const second = latestRawToken();
  assert.notEqual(first, second);

  const stale = await api.post('/api/auth/reset-password').send({ token: first, new_password: 'NewPass123' });
  assert.equal(stale.status, 400);
  assert.equal(stale.body.error, GENERIC_400);

  const fresh = await api.post('/api/auth/reset-password').send({ token: second, new_password: 'NewPass123' });
  assert.equal(fresh.status, 200);
});

test('password_reset_tokens has zero REAL/FLOAT columns (integer/TEXT only)', () => {
  for (const col of db.prepare('PRAGMA table_info(password_reset_tokens)').all()) {
    assert.ok(['INTEGER', 'TEXT'].includes(col.type), `${col.name}=${col.type}`);
  }
});

import { strict as assert } from 'node:assert';
import express from 'express';
import supertest from 'supertest';
import authRouter from '../../src/routes/auth.js';
import groupsRouter from '../../src/routes/groups.js';
import { ApiError } from '../../src/utils/errors.js';

// The same wiring app.js uses (minus static serving, which tests don't need).
export function buildApp() {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/groups', groupsRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) return res.status(err.status).json({ error: err.message });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}

export function makeApi() {
  return supertest(buildApp());
}

export async function registerUser(api, name, email, password = 'SuperSecret1') {
  const r = await api.post('/api/auth/register').send({ name, email, password });
  assert.equal(r.status, 201, `register ${email}: ${JSON.stringify(r.body)}`);
  return { id: r.body.user.id, token: r.body.token, email, name };
}

export async function createGroup(api, user, name = 'Test Group') {
  const r = await api
    .post('/api/groups')
    .set('Authorization', `Bearer ${user.token}`)
    .send({ name });
  assert.equal(r.status, 201, `createGroup: ${JSON.stringify(r.body)}`);
  return r.body.group;
}

export async function addMember(api, owner, groupId, email) {
  const r = await api
    .post(`/api/groups/${groupId}/members`)
    .set('Authorization', `Bearer ${owner.token}`)
    .send({ email });
  assert.equal(r.status, 201, `addMember ${email}: ${JSON.stringify(r.body)}`);
  return r.body.member;
}

export async function createExpense(api, user, groupId, body) {
  const r = await api
    .post(`/api/groups/${groupId}/expenses`)
    .set('Authorization', `Bearer ${user.token}`)
    .send(body);
  assert.equal(r.status, 201, `createExpense: ${JSON.stringify(r.body)}`);
  return r.body.expense;
}

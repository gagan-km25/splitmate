import './helpers/env.js';
import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { requireDate, todayInAppTimezone } from '../src/utils/validate.js';
import { closeDb } from '../src/db.js';
import { cleanupTestDb } from './helpers/env.js';

after(() => {
  closeDb();
  cleanupTestDb();
});

test('requireDate accepts real calendar dates, including leap days', () => {
  for (const d of ['2026-12-22', '2028-02-29', '2024-02-29', '2000-02-29']) {
    assert.equal(requireDate(d, 'date'), d, d);
  }
});

test('requireDate rejects impossible dates: Feb 30, Apr 31, non-leap Feb 29', () => {
  for (const d of ['2026-02-30', '2026-04-31', '2027-02-29', '1900-02-29', '2026-06-31']) {
    assert.throws(() => requireDate(d, 'date'), /real calendar date/, d);
  }
});

test('requireDate rejects malformed strings and non-string values', () => {
  for (const v of ['2026/01/01', '2026-1-1', '2026-13-01', '2026-00-10', '26-01-01', 20260101, null, undefined]) {
    assert.throws(() => requireDate(v, 'date'), /YYYY-MM-DD format|real calendar date|must be a string|characters/, String(v));
  }
});

test('notFuture option rejects tomorrow and accepts today in APP_TIMEZONE', () => {
  const today = todayInAppTimezone();
  const [y, m, d] = today.split('-').map(Number);
  const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);

  assert.equal(requireDate(today, 'date', { notFuture: true }), today);
  assert.equal(requireDate(yesterday, 'date', { notFuture: true }), yesterday);
  assert.throws(() => requireDate(tomorrow, 'date', { notFuture: true }), /must not be in the future/);
  // Without the option a future date is fine (e.g. range filters).
  assert.equal(requireDate(tomorrow, 'date'), tomorrow);
});

test('todayInAppTimezone returns a strict YYYY-MM-DD calendar string', () => {
  assert.match(todayInAppTimezone(), /^\d{4}-\d{2}-\d{2}$/);
  assert.doesNotThrow(() => requireDate(todayInAppTimezone(), 'date', { notFuture: true }));
});

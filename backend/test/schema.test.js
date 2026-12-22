import './helpers/env.js';
import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { db, closeDb } from '../src/db.js';
import { cleanupTestDb } from './helpers/env.js';

after(() => {
  closeDb();
  cleanupTestDb();
});

const USER_TABLES = ['users', 'groups', 'group_members', 'expenses', 'expense_splits', 'settlements', 'password_reset_tokens'];

test('all application tables exist', () => {
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all()
    .map((r) => r.name);
  assert.deepEqual(tables.sort(), USER_TABLES.sort());
});

test('zero REAL/FLOAT/NUMERIC columns anywhere — money is INTEGER paise only', () => {
  const bad = [];
  for (const t of USER_TABLES) {
    for (const col of db.prepare(`PRAGMA table_info(${t})`).all()) {
      if (!['INTEGER', 'TEXT'].includes(col.type)) {
        bad.push(`${t}.${col.name}=${col.type}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('every monetary column is INTEGER with a CHECK constraint', () => {
  const moneyColumns = [
    ['expenses', 'amount_paise'],
    ['expense_splits', 'share_paise'],
    ['settlements', 'amount_paise'],
  ];
  for (const [t, c] of moneyColumns) {
    const info = db.prepare(`PRAGMA table_info(${t})`).all().find((col) => col.name === c);
    assert.ok(info, `${t}.${c} exists`);
    assert.equal(info.type, 'INTEGER');
    const sql = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name=?`).get(t).sql;
    assert.match(sql, new RegExp(`${c}[^,]*CHECK`, 'i'), `${t}.${c} has a CHECK constraint`);
  }
});

test('required pragmas: foreign_keys ON, WAL journal, busy_timeout', () => {
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  assert.equal(db.pragma('busy_timeout', { simple: true }), 5000);
});

test('expected indexes exist', () => {
  const indexes = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'`)
    .all()
    .map((r) => r.name);
  for (const expected of [
    'idx_expenses_group_date',
    'idx_expenses_group_category',
    'idx_expenses_paid_by',
    'idx_splits_expense',
    'idx_splits_user',
    'idx_members_user',
    'idx_settlements_group',
  ]) {
    assert.ok(indexes.includes(expected), `index ${expected}`);
  }
});

test('foreign keys are enforced (insert with unknown parent fails)', () => {
  assert.throws(() => {
    db.prepare(
      `INSERT INTO expenses (group_id, paid_by, created_by, description, category, amount_paise, expense_date, split_type)
       VALUES (999999, 999999, 999999, 'x', 'Other', 100, '2026-01-01', 'equal')`
    ).run();
  }, /FOREIGN KEY constraint failed/);
});

test('schema CHECK constraints reject bad money values', () => {
  const user = db
    .prepare(`INSERT INTO users (email, name, password_hash) VALUES ('ck@t.test', 'CK', '${'x'.repeat(30)}')`)
    .run();
  const group = db.prepare(`INSERT INTO groups (name, created_by) VALUES ('CK', ?)`).run(user.lastInsertRowid);
  const gid = group.lastInsertRowid;
  db.prepare(`INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'owner')`).run(gid, user.lastInsertRowid);

  assert.throws(() => {
    db.prepare(
      `INSERT INTO expenses (group_id, paid_by, created_by, description, category, amount_paise, expense_date, split_type)
       VALUES (?, ?, ?, 'negative', 'Other', -5, '2026-01-01', 'equal')`
    ).run(gid, user.lastInsertRowid, user.lastInsertRowid);
  }, /CHECK constraint failed/);

  assert.throws(() => {
    db.prepare(
      `INSERT INTO expenses (group_id, paid_by, created_by, description, category, amount_paise, expense_date, split_type)
       VALUES (?, ?, ?, 'zero', 'Other', 0, '2026-01-01', 'equal')`
    ).run(gid, user.lastInsertRowid, user.lastInsertRowid);
  }, /CHECK constraint failed/);

  assert.throws(() => {
    db.prepare(
      `INSERT INTO expenses (group_id, paid_by, created_by, description, category, amount_paise, expense_date, split_type)
       VALUES (?, ?, ?, 'overcap', 'Other', 1000000000000001, '2026-01-01', 'equal')`
    ).run(gid, user.lastInsertRowid, user.lastInsertRowid);
  }, /CHECK constraint failed/);

  assert.throws(() => {
    db.prepare(
      `INSERT INTO settlements (group_id, from_user_id, to_user_id, amount_paise, created_by)
       VALUES (?, ?, ?, 100, ?)`
    ).run(gid, user.lastInsertRowid, user.lastInsertRowid, user.lastInsertRowid);
  }, /CHECK constraint failed/);

  // SQLite's INTEGER affinity alone cannot reject 10.5 (stored as REAL), so
  // float rejection is enforced by the API layer (assertSafePaise), verified
  // by the HTTP tests — the schema guarantees no REAL/FLOAT columns exist.
});

test('deleting a group cascades to expenses, splits, and settlements', () => {
  const user = db
    .prepare(`INSERT INTO users (email, name, password_hash) VALUES ('casc@t.test', 'Casc', '${'x'.repeat(30)}')`)
    .run();
  const uid = user.lastInsertRowid;
  const u2 = db
    .prepare(`INSERT INTO users (email, name, password_hash) VALUES ('casc2@t.test', 'C2', '${'x'.repeat(30)}')`)
    .run().lastInsertRowid;
  const gid = db.prepare(`INSERT INTO groups (name, created_by) VALUES ('Cascade', ?)`).run(uid).lastInsertRowid;
  db.prepare(`INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'owner')`).run(gid, uid);
  const eid = db
    .prepare(
      `INSERT INTO expenses (group_id, paid_by, created_by, description, category, amount_paise, expense_date, split_type)
       VALUES (?, ?, ?, 'Cab', 'Transport', 1000, '2026-01-01', 'equal')`
    )
    .run(gid, uid, uid).lastInsertRowid;
  db.prepare(`INSERT INTO expense_splits (expense_id, user_id, share_paise) VALUES (?, ?, 1000)`).run(eid, uid);
  db.prepare(
    `INSERT INTO settlements (group_id, from_user_id, to_user_id, amount_paise, created_by) VALUES (?, ?, ?, 100, ?)`
  ).run(gid, u2, uid, u2);

  db.prepare('DELETE FROM groups WHERE id = ?').run(gid);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expenses WHERE group_id = ?').get(gid).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM expense_splits WHERE expense_id = ?').get(eid).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM settlements WHERE group_id = ?').get(gid).c, 0);
});

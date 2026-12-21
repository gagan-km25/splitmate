import { Router } from 'express';
import { db } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { groupMemberGuard, getGroupMemberIds } from '../middleware/groups.js';
import { expenseNotFound, forbidden, badRequest } from '../utils/errors.js';
import {
  requireBody,
  requireString,
  optionalString,
  requireInt,
  requireOneOf,
  requireDate,
  requireQueryInt,
  escapeLike,
} from '../utils/validate.js';
import { parseRupeesToPaise } from '../utils/money.js';
import { buildSplits } from '../services/splits.js';

const router = Router({ mergeParams: true });

// Every 404 under /expenses says "Expense not found" — a non-member caller and
// a member asking for a nonexistent expense are indistinguishable.
router.use(requireAuth, groupMemberGuard(expenseNotFound));

function loadExpense(req, res, next) {
  const expenseId = Number(req.params.expenseId);
  if (!Number.isSafeInteger(expenseId) || expenseId <= 0) {
    return next(expenseNotFound());
  }
  const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
  // Mismatched expenseId/groupId is exactly as invisible as a nonexistent one.
  if (!expense || expense.group_id !== req.group.id) {
    return next(expenseNotFound());
  }
  req.expense = expense;
  next();
}

function canModify(expense, user, role) {
  return (
    expense.paid_by === user.id || expense.created_by === user.id || role === 'owner' || role === 'admin'
  );
}

function getExpenseWithSplits(expenseId) {
  const e = db
    .prepare(
      `SELECT e.*, u.name AS payer_name
       FROM expenses e JOIN users u ON u.id = e.paid_by
       WHERE e.id = ?`
    )
    .get(expenseId);
  const splits = db
    .prepare(
      `SELECT s.user_id, u.name, s.share_paise, s.percent_bp
       FROM expense_splits s JOIN users u ON u.id = s.user_id
       WHERE s.expense_id = ? ORDER BY s.user_id`
    )
    .all(expenseId);
  return {
    id: e.id,
    group_id: e.group_id,
    description: e.description,
    category: e.category,
    amount_paise: e.amount_paise,
    expense_date: e.expense_date,
    split_type: e.split_type,
    paid_by: e.paid_by,
    payer_name: e.payer_name,
    created_by: e.created_by,
    created_at: e.created_at,
    updated_at: e.updated_at,
    splits,
  };
}

function parseExpensePayload(req, { fallbackPaidBy }) {
  const body = requireBody(req);
  const description = requireString(body.description, 'description', { min: 1, max: 200 });
  const category =
    body.category === undefined || body.category === null
      ? 'Other'
      : requireString(body.category, 'category', { min: 1, max: 40 });
  const expenseDate = requireDate(body.expense_date, 'expense_date');
  const amountPaise = parseRupeesToPaise(body.amount, 'amount');
  const splitType = requireOneOf(
    body.split_type === undefined ? 'equal' : body.split_type,
    'split_type',
    ['equal', 'exact', 'percent']
  );
  const paidBy =
    body.paid_by === undefined || body.paid_by === null
      ? fallbackPaidBy
      : requireInt(body.paid_by, 'paid_by', { min: 1 });

  const memberIds = getGroupMemberIds(req.group.id);
  const memberSet = new Set(memberIds);
  if (!memberSet.has(paidBy)) {
    throw badRequest('paid_by must be a member of this group');
  }

  let participants = body.participants;
  if (splitType !== 'equal' && body.shares !== undefined) {
    participants = body.shares;
  }
  if (splitType === 'equal' && participants === undefined) {
    participants = [...memberSet].map((user_id) => ({ user_id }));
  }
  const splits = buildSplits({ amountPaise, splitType, participants });

  for (const s of splits) {
    if (!memberSet.has(s.user_id)) {
      throw badRequest('All participants must be active members of this group');
    }
  }

  return { description, category, expenseDate, amountPaise, splitType, paidBy, splits };
}

router.post('/', (req, res) => {
  const payload = parseExpensePayload(req, { fallbackPaidBy: req.user.id });

  const expenseId = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO expenses
           (group_id, paid_by, created_by, description, category, amount_paise, expense_date, split_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.group.id,
        payload.paidBy,
        req.user.id,
        payload.description,
        payload.category,
        payload.amountPaise,
        payload.expenseDate,
        payload.splitType
      );
    const splitStmt = db.prepare(
      'INSERT INTO expense_splits (expense_id, user_id, share_paise, percent_bp) VALUES (?, ?, ?, ?)'
    );
    for (const s of payload.splits) {
      splitStmt.run(info.lastInsertRowid, s.user_id, s.share_paise, s.percent_bp);
    }
    return info.lastInsertRowid;
  })();

  res.status(201).json({ expense: getExpenseWithSplits(expenseId) });
});

router.get('/', (req, res) => {
  const page = requireQueryInt(req, 'page', { min: 1 }) ?? 1;
  const limit = requireQueryInt(req, 'limit', { min: 1, max: 100 }) ?? 20;

  const where = ['e.group_id = ?'];
  const params = [req.group.id];
  if (req.query.category !== undefined) {
    where.push('e.category = ?');
    params.push(requireString(req.query.category, 'category', { min: 1, max: 40 }));
  }
  if (req.query.from !== undefined) {
    where.push('e.expense_date >= ?');
    params.push(requireDate(req.query.from, 'from'));
  }
  if (req.query.to !== undefined) {
    where.push('e.expense_date <= ?');
    params.push(requireDate(req.query.to, 'to'));
  }
  if (req.query.q !== undefined) {
    const q = requireString(req.query.q, 'q', { min: 1, max: 100 });
    where.push("e.description LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(q)}%`);
  }

  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS c FROM expenses e WHERE ${whereSql}`).get(...params).c;
  const rows = db
    .prepare(
      `SELECT e.id, e.description, e.category, e.amount_paise, e.expense_date, e.split_type,
              e.paid_by, e.created_at, u.name AS payer_name,
              (SELECT s.share_paise FROM expense_splits s WHERE s.expense_id = e.id AND s.user_id = ?)
                AS my_share_paise
       FROM expenses e JOIN users u ON u.id = e.paid_by
       WHERE ${whereSql}
       ORDER BY e.expense_date DESC, e.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(req.user.id, ...params, limit, (page - 1) * limit);

  res.json({
    expenses: rows,
    page,
    limit,
    total,
    total_pages: Math.max(1, Math.ceil(total / limit)),
  });
});

router.get('/:expenseId', loadExpense, (req, res) => {
  res.json({ expense: getExpenseWithSplits(req.expense.id) });
});

router.put('/:expenseId', loadExpense, (req, res) => {
  if (!canModify(req.expense, req.user, req.group.my_role)) {
    throw forbidden('You can only edit expenses you paid for or created');
  }
  const payload = parseExpensePayload(req, { fallbackPaidBy: req.expense.paid_by });

  // Atomic: expense row update + full splits replacement succeed or fail together.
  db.transaction(() => {
    db.prepare(
      `UPDATE expenses SET paid_by = ?, description = ?, category = ?, amount_paise = ?,
        expense_date = ?, split_type = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`
    ).run(
      payload.paidBy,
      payload.description,
      payload.category,
      payload.amountPaise,
      payload.expenseDate,
      payload.splitType,
      req.expense.id
    );
    db.prepare('DELETE FROM expense_splits WHERE expense_id = ?').run(req.expense.id);
    const splitStmt = db.prepare(
      'INSERT INTO expense_splits (expense_id, user_id, share_paise, percent_bp) VALUES (?, ?, ?, ?)'
    );
    for (const s of payload.splits) {
      splitStmt.run(req.expense.id, s.user_id, s.share_paise, s.percent_bp);
    }
  })();

  res.json({ expense: getExpenseWithSplits(req.expense.id) });
});

router.delete('/:expenseId', loadExpense, (req, res) => {
  if (!canModify(req.expense, req.user, req.group.my_role)) {
    throw forbidden('You can only delete expenses you paid for or created');
  }
  db.prepare('DELETE FROM expenses WHERE id = ?').run(req.expense.id);
  res.status(204).end();
});

export default router;

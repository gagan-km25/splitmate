import { Router } from 'express';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { groupMemberGuard, getGroupMemberIds } from '../middleware/groups.js';
import {
  settlementNotFound,
  badRequest,
  forbidden,
} from '../utils/errors.js';
import { requireBody, requireInt, requireString } from '../utils/validate.js';
import { assertSafePaise } from '../utils/money.js';
import { computeGroupBalances, suggestTransfers, getUserMap } from '../services/settlement.js';

const router = Router({ mergeParams: true });

router.use(requireAuth);

const memberAsGroup = groupMemberGuard(); // group-scoped 404s: "Group not found"
const memberAsSettlement = groupMemberGuard(settlementNotFound); // settlement-scoped 404s

function loadSettlement(req, res, next) {
  const settlementId = Number(req.params.settlementId);
  if (!Number.isSafeInteger(settlementId) || settlementId <= 0) {
    return next(settlementNotFound());
  }
  const st = db.prepare('SELECT * FROM settlements WHERE id = ?').get(settlementId);
  // Mismatched settlementId/groupId is exactly as invisible as a nonexistent one.
  if (!st || st.group_id !== req.group.id) {
    return next(settlementNotFound());
  }
  req.settlement = st;
  next();
}

// Net positions plus the simplified payer -> receiver plan, shared by
// GET /:groupId/balances and its singular alias GET /:groupId/settlement —
// both naming conventions return the identical greedy-planner output.
function settlementPlan(req) {
  const balances = computeGroupBalances(req.group.id);
  const users = getUserMap(balances.map((b) => b.user_id));
  const transfers = suggestTransfers(balances);
  return {
    balances: balances.map((b) => ({
      user_id: b.user_id,
      name: users.get(b.user_id)?.name ?? 'Former member',
      email: users.get(b.user_id)?.email ?? null,
      balance_paise: b.balance_paise,
    })),
    suggested_transfers: transfers.map((t) => ({
      from_user_id: t.from_user_id,
      to_user_id: t.to_user_id,
      from_name: users.get(t.from_user_id)?.name ?? 'Former member',
      to_name: users.get(t.to_user_id)?.name ?? 'Former member',
      amount_paise: t.amount_paise,
    })),
  };
}

router.get('/:groupId/settlement', memberAsGroup, (req, res) => {
  res.json(settlementPlan(req));
});

router.get('/:groupId/balances', memberAsGroup, (req, res) => {
  res.json(settlementPlan(req));
});

router.get('/:groupId/analytics', memberAsGroup, (req, res) => {
  const groupId = req.group.id;
  const total = db
    .prepare('SELECT COALESCE(SUM(amount_paise), 0) AS t, COUNT(*) AS c FROM expenses WHERE group_id = ?')
    .get(groupId);
  const categories = db
    .prepare(
      `SELECT category, SUM(amount_paise) AS total_paise, COUNT(*) AS count
       FROM expenses WHERE group_id = ? GROUP BY category ORDER BY total_paise DESC, category`
    )
    .all(groupId);
  // expense_date is the user's local calendar date (APP_TIMEZONE), so grouping
  // by its YYYY-MM prefix buckets spend by local month with no conversion.
  const months = db
    .prepare(
      `SELECT substr(expense_date, 1, 7) AS month, SUM(amount_paise) AS total_paise, COUNT(*) AS count
       FROM expenses WHERE group_id = ? GROUP BY month ORDER BY month`
    )
    .all(groupId);

  const paid = new Map();
  for (const r of db
    .prepare('SELECT paid_by AS user_id, SUM(amount_paise) AS p FROM expenses WHERE group_id = ? GROUP BY paid_by')
    .all(groupId)) {
    paid.set(r.user_id, r.p);
  }
  const owed = new Map();
  for (const r of db
    .prepare(
      `SELECT s.user_id, SUM(s.share_paise) AS p
       FROM expense_splits s JOIN expenses e ON e.id = s.expense_id
       WHERE e.group_id = ? GROUP BY s.user_id`
    )
    .all(groupId)) {
    owed.set(r.user_id, r.p);
  }
  const statIds = [...new Set([...paid.keys(), ...owed.keys(), ...getGroupMemberIds(groupId)])];
  const users = getUserMap(statIds);
  const member_stats = statIds
    .sort((a, b) => a - b)
    .map((id) => ({
      user_id: id,
      name: users.get(id)?.name ?? 'Former member',
      paid_paise: paid.get(id) ?? 0,
      share_paise: owed.get(id) ?? 0,
    }));

  res.json({
    timezone: config.appTimezone,
    total_spend_paise: total.t,
    expense_count: total.c,
    category_breakdown: categories,
    monthly_trend: months,
    member_stats,
  });
});

router.get('/:groupId/settlements', memberAsGroup, (req, res) => {
  const rows = db
    .prepare(
      `SELECT st.id, st.group_id, st.from_user_id, st.to_user_id, st.amount_paise, st.note, st.settled_at, st.created_by,
              uf.name AS from_name, ut.name AS to_name
       FROM settlements st
       JOIN users uf ON uf.id = st.from_user_id
       JOIN users ut ON ut.id = st.to_user_id
       WHERE st.group_id = ?
       ORDER BY st.settled_at DESC, st.id DESC`
    )
    .all(req.group.id);
  res.json({ settlements: rows });
});

router.post('/:groupId/settlements', memberAsGroup, (req, res) => {
  const body = requireBody(req);
  const fromUserId = requireInt(body.from_user_id, 'from_user_id', { min: 1 });
  const toUserId = requireInt(body.to_user_id, 'to_user_id', { min: 1 });
  if (fromUserId === toUserId) {
    throw badRequest('from_user_id and to_user_id must be different');
  }
  const amountPaise = assertSafePaise(body.amount_paise, 'amount_paise', { allowZero: false });

  const memberIds = new Set(getGroupMemberIds(req.group.id));
  if (!memberIds.has(fromUserId) || !memberIds.has(toUserId)) {
    throw badRequest('Both users must be members of this group');
  }
  const note = requireString(body.note, 'note', { min: 1, max: 200 });

  const names = getUserMap([fromUserId, toUserId]);
  const info = db
    .prepare(
      'INSERT INTO settlements (group_id, from_user_id, to_user_id, amount_paise, note, created_by) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(req.group.id, fromUserId, toUserId, amountPaise, note, req.user.id);
  const row = db
    .prepare(
      `SELECT st.*, uf.name AS from_name, ut.name AS to_name
       FROM settlements st
       JOIN users uf ON uf.id = st.from_user_id
       JOIN users ut ON ut.id = st.to_user_id
       WHERE st.id = ?`
    )
    .get(info.lastInsertRowid);
  res.status(201).json({ settlement: row });
});

// All 404s on this route say "Settlement not found" — whether the settlement
// does not exist, belongs to another group, or the caller cannot see the group.
router.delete('/:groupId/settlements/:settlementId', memberAsSettlement, loadSettlement, (req, res) => {
  const canDelete =
    req.settlement.created_by === req.user.id || req.group.my_role === 'owner' || req.group.my_role === 'admin';
  if (!canDelete) {
    throw forbidden('Only the creator or a group admin can delete a settlement');
  }
  db.prepare('DELETE FROM settlements WHERE id = ?').run(req.settlement.id);
  res.status(204).end();
});

export default router;

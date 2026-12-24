import { Router } from 'express';
import { db } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  requireGroupMember,
  groupMemberGuard,
  requireGroupAdmin,
  getGroupMemberIds,
  getGroupMemberMap,
} from '../middleware/groups.js';
import { ApiError, badRequest, conflict, forbidden, memberNotFound } from '../utils/errors.js';
import { requireBody, requireString, optionalString, requireEmail } from '../utils/validate.js';
import { computeGroupBalances, suggestTransfers, getUserMap } from '../services/settlement.js';
import expensesRouter from './expenses.js';
import settlementsRouter from './settlements.js';

const router = Router();

// Balance of the caller in one group, in integer paise:
// paid - owed - settlements received + settlements sent.
const MY_BALANCE_SQL = `
  (
    COALESCE((SELECT SUM(e.amount_paise) FROM expenses e
              WHERE e.group_id = g.id AND e.paid_by = ?), 0)
    - COALESCE((SELECT SUM(s.share_paise) FROM expense_splits s
                JOIN expenses e2 ON e2.id = s.expense_id
                WHERE e2.group_id = g.id AND s.user_id = ?), 0)
    - COALESCE((SELECT SUM(st.amount_paise) FROM settlements st
                WHERE st.group_id = g.id AND st.to_user_id = ?), 0)
    + COALESCE((SELECT SUM(st2.amount_paise) FROM settlements st2
                WHERE st2.group_id = g.id AND st2.from_user_id = ?), 0)
  ) AS my_balance_paise`;

// Pending-settlement summary used by GET /:groupId and the DELETE guard.
// Integer paise throughout; a group is deletable only when every balance is 0.
function getPendingSettlementSummary(groupId) {
  const balances = computeGroupBalances(groupId);
  const open_debt_paise = balances.reduce((s, b) => s + (b.balance_paise > 0 ? b.balance_paise : 0), 0);
  const pending_transfer_count = suggestTransfers(balances).length;
  const has_pending_settlements = balances.some((b) => b.balance_paise !== 0);
  return { has_pending_settlements, open_debt_paise, pending_transfer_count };
}

router.post('/', requireAuth, (req, res) => {
  const body = requireBody(req);
  const name = requireString(body.name, 'name', { min: 1, max: 80 });
  const description = optionalString(body.description, 'description', { max: 280 });

  // Atomic: group row + owner membership are created together or not at all.
  const groupId = db.transaction(() => {
    const info = db
      .prepare('INSERT INTO groups (name, description, created_by) VALUES (?, ?, ?)')
      .run(name, description, req.user.id);
    db.prepare("INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'owner')")
      .run(info.lastInsertRowid, req.user.id);
    return info.lastInsertRowid;
  })();

  const g = db.prepare('SELECT id, name, description, created_at FROM groups WHERE id = ?').get(groupId);
  res.status(201).json({
    group: { ...g, my_role: 'owner', member_count: 1, my_balance_paise: 0 },
  });
});

router.get('/', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT g.id, g.name, g.description, g.created_at, gm.role AS my_role,
        (SELECT COUNT(*) FROM group_members m2 WHERE m2.group_id = g.id) AS member_count,
        ${MY_BALANCE_SQL}
       FROM groups g JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ?
       ORDER BY g.created_at DESC, g.id DESC`
    )
    .all(req.user.id, req.user.id, req.user.id, req.user.id, req.user.id);
  res.json({ groups: rows });
});

// Membership-scoped dashboard summary for the signed-in caller. Registered
// above /:groupId so "dashboard" is never mistaken for an id. Everything is
// integer paise and every query is scoped through group_members.
router.get('/dashboard', requireAuth, (req, res) => {
  const uid = req.user.id;

  const groups = db
    .prepare(
      `SELECT g.id, g.name, g.description, g.created_at, gm.role AS my_role,
        (SELECT COUNT(*) FROM group_members m2 WHERE m2.group_id = g.id) AS member_count,
        (SELECT COUNT(*) FROM expenses e WHERE e.group_id = g.id) AS expense_count,
        (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.group_id = g.id) AS total_spend_paise,
        (SELECT COALESCE(MAX(ts), g.created_at) FROM (
           SELECT MAX(e2.updated_at) AS ts FROM expenses e2 WHERE e2.group_id = g.id
           UNION ALL
           SELECT MAX(e3.created_at) FROM expenses e3 WHERE e3.group_id = g.id
           UNION ALL
           SELECT MAX(st.settled_at) FROM settlements st WHERE st.group_id = g.id
         )) AS last_activity_at,
        ${MY_BALANCE_SQL}
       FROM groups g JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ?
       ORDER BY g.created_at DESC, g.id DESC`
    )
    .all(uid, uid, uid, uid, uid);

  const memberRows = db
    .prepare(
      `SELECT gm.group_id, u.id, u.name
       FROM group_members gm JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)
       ORDER BY gm.group_id, gm.joined_at, u.id`
    )
    .all(uid);
  const previewMap = new Map();
  for (const row of memberRows) {
    if (!previewMap.has(row.group_id)) previewMap.set(row.group_id, []);
    const list = previewMap.get(row.group_id);
    if (list.length < 4) list.push({ id: row.id, name: row.name });
  }

  let owed_to_me_paise = 0;
  let i_owe_paise = 0;
  const suggested_settlements = [];
  for (const g of groups) {
    const balances = computeGroupBalances(g.id);
    const mine = balances.find((b) => b.user_id === uid)?.balance_paise ?? 0;
    if (mine > 0) owed_to_me_paise += mine;
    if (mine < 0) i_owe_paise += -mine;
    g.open_debt_paise = balances.reduce((s, b) => s + (b.balance_paise > 0 ? b.balance_paise : 0), 0);
    g.members_preview = previewMap.get(g.id) ?? [];

    const users = getUserMap(balances.map((b) => b.user_id));
    for (const t of suggestTransfers(balances)) {
      if (t.from_user_id === uid || t.to_user_id === uid) {
        suggested_settlements.push({
          group_id: g.id,
          group_name: g.name,
          from_user_id: t.from_user_id,
          to_user_id: t.to_user_id,
          from_name: users.get(t.from_user_id)?.name ?? 'Former member',
          to_name: users.get(t.to_user_id)?.name ?? 'Former member',
          amount_paise: t.amount_paise,
        });
      }
    }
  }
  suggested_settlements.sort((a, b) => b.amount_paise - a.amount_paise);

  const unique_member_count = db
    .prepare(
      'SELECT COUNT(DISTINCT user_id) AS c FROM group_members WHERE group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)'
    )
    .get(uid).c;
  const total_expense_count = db
    .prepare('SELECT COUNT(*) AS c FROM expenses WHERE group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)')
    .get(uid).c;

  // Compound SELECT orders by output ordinals (10 = timestamp, 2 = id): named
  // refs do not resolve inside a UNION.
  const recent_activity = db
    .prepare(
      `SELECT 'expense' AS type, e.id, e.group_id, g.name AS group_name,
              e.description AS title, u.name AS actor_name, NULL AS counterparty_name,
              e.amount_paise, e.expense_date AS date, e.created_at AS timestamp
       FROM expenses e
       JOIN users u ON u.id = e.paid_by
       JOIN groups g ON g.id = e.group_id
       WHERE e.group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)
       UNION ALL
       SELECT 'settlement' AS type, st.id, st.group_id, g.name AS group_name,
              COALESCE(st.note, 'Settlement') AS title, uf.name AS actor_name, ut.name AS counterparty_name,
              st.amount_paise, substr(st.settled_at, 1, 10) AS date, st.settled_at AS timestamp
       FROM settlements st
       JOIN users uf ON uf.id = st.from_user_id
       JOIN users ut ON ut.id = st.to_user_id
       JOIN groups g ON g.id = st.group_id
       WHERE st.group_id IN (SELECT group_id FROM group_members WHERE user_id = ?)
       ORDER BY 10 DESC, 2 DESC
       LIMIT 8`
    )
    .all(uid, uid);

  res.json({
    groups,
    totals: {
      owed_to_me_paise,
      i_owe_paise,
      group_count: groups.length,
      unique_member_count,
      total_expense_count,
    },
    suggested_settlements,
    recent_activity,
  });
});

router.get('/:groupId', requireAuth, requireGroupMember, (req, res) => {
  const { id, name, description, created_by, created_at, my_role } = req.group;
  const members = [...getGroupMemberMap(id).values()].map((m) => ({
    id: m.id,
    name: m.name,
    email: m.email,
    role: m.role,
    joined_at: m.joined_at,
  }));
  res.json({
    group: { id, name, description, created_by, created_at, my_role, ...getPendingSettlementSummary(id) },
    members,
  });
});

router.patch('/:groupId', requireAuth, requireGroupMember, requireGroupAdmin, (req, res) => {
  const body = requireBody(req);
  const updates = {};
  if (body.name !== undefined) updates.name = requireString(body.name, 'name', { min: 1, max: 80 });
  if (body.description !== undefined) updates.description = optionalString(body.description, 'description', { max: 280 });
  if (Object.keys(updates).length === 0) {
    throw badRequest('Provide at least one of: name, description');
  }
  const setSql = Object.keys(updates)
    .map((k) => `${k} = ?`)
    .join(', ');
  db.prepare(`UPDATE groups SET ${setSql} WHERE id = ?`).run(...Object.values(updates), req.group.id);
  const g = db.prepare('SELECT id, name, description, created_at FROM groups WHERE id = ?').get(req.group.id);
  res.json({ group: { ...g, my_role: req.group.my_role } });
});

router.delete('/:groupId', requireAuth, requireGroupMember, requireGroupAdmin, (req, res) => {
  // Atomic check-and-delete. Auth/role gates run first, so non-members get the
  // usual indistinguishable 404 and plain members a bare 403 — only verified
  // admins/owners ever learn whether settlements are pending.
  db.transaction(() => {
    const summary = getPendingSettlementSummary(req.group.id);
    if (summary.has_pending_settlements) {
      throw conflict(
        `Cannot delete group: settlements are pending (${summary.open_debt_paise} paise unsettled across ${summary.pending_transfer_count} transfer${summary.pending_transfer_count === 1 ? '' : 's'}). Settle all balances to zero first.`
      );
    }
    db.prepare('DELETE FROM groups WHERE id = ?').run(req.group.id);
  })();
  res.status(204).end();
});

router.post('/:groupId/members', requireAuth, requireGroupMember, requireGroupAdmin, (req, res) => {
  const body = requireBody(req);
  const email = requireEmail(body.email);
  const user = db.prepare('SELECT id, name, email FROM users WHERE email = ?').get(email);
  if (!user) {
    throw new ApiError(404, 'No registered user with that email');
  }
  if (getGroupMemberIds(req.group.id).includes(user.id)) {
    throw conflict('User is already a member of this group');
  }
  db.prepare("INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'member')").run(
    req.group.id,
    user.id
  );
  res.status(201).json({ member: { id: user.id, name: user.name, email: user.email, role: 'member' } });
});

// Member-scope 404s all say "Member not found", even when the caller cannot
// see the group at all.
router.delete('/:groupId/members/:userId', requireAuth, groupMemberGuard(memberNotFound), (req, res) => {
  const targetId = Number(req.params.userId);
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    throw memberNotFound();
  }
  const target = getGroupMemberMap(req.group.id).get(targetId);
  if (!target) {
    throw memberNotFound();
  }

  // A member carrying a non-zero balance cannot leave or be removed — doing so
  // would strand debt/credit on a user with no access to the group. Settlement
  // first brings the balance to exactly 0.
  const isSelf = targetId === req.user.id;
  const targetBalance = computeGroupBalances(req.group.id).find((b) => b.user_id === targetId)?.balance_paise ?? 0;
  if (targetBalance !== 0) {
    throw conflict(
      isSelf
        ? `You still have an unsettled balance of ${targetBalance} paise — settle up to zero before leaving the group`
        : `${target.name} still has an unsettled balance of ${targetBalance} paise — settle up to zero before removing them`
    );
  }

  const ownerCount = db
    .prepare("SELECT COUNT(*) AS c FROM group_members WHERE group_id = ? AND role = 'owner'")
    .get(req.group.id).c;
  const soleOwner = target.role === 'owner' && ownerCount <= 1;
  const callerIsOwner = req.group.my_role === 'owner';
  const callerIsAdmin = callerIsOwner || req.group.my_role === 'admin';

  if (isSelf) {
    if (soleOwner) {
      throw conflict('You are the sole owner — promote another member to owner before leaving');
    }
  } else if (!callerIsAdmin) {
    throw forbidden('Only group admins or the owner can remove members');
  } else if (target.role === 'owner') {
    if (!callerIsOwner) throw forbidden('Only the group owner can remove an owner');
    if (soleOwner) throw conflict('The group must always keep at least one owner');
  } else if (target.role === 'admin') {
    if (!callerIsOwner) throw forbidden('Only the group owner can remove an admin');
  }

  db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(req.group.id, targetId);
  res.status(204).end();
});

// /api/groups/:groupId/expenses/... and balances, analytics, settlements
router.use('/:groupId/expenses', expensesRouter);
router.use('/', settlementsRouter);

export default router;

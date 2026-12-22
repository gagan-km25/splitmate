import { Router } from 'express';
import { db } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  requireGroupMember,
  groupMemberGuard,
  requireGroupAdmin,
  requireGroupOwner,
  getGroupMemberIds,
  getGroupMemberMap,
} from '../middleware/groups.js';
import { ApiError, badRequest, conflict, forbidden, memberNotFound } from '../utils/errors.js';
import { requireBody, requireString, optionalString, requireEmail } from '../utils/validate.js';
import { computeGroupBalances } from '../services/settlement.js';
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

router.get('/:groupId', requireAuth, requireGroupMember, (req, res) => {
  const { id, name, description, created_by, created_at, my_role } = req.group;
  const members = [...getGroupMemberMap(id).values()].map((m) => ({
    id: m.id,
    name: m.name,
    email: m.email,
    role: m.role,
    joined_at: m.joined_at,
  }));
  res.json({ group: { id, name, description, created_by, created_at, my_role }, members });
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

router.delete('/:groupId', requireAuth, requireGroupMember, requireGroupOwner, (req, res) => {
  db.prepare('DELETE FROM groups WHERE id = ?').run(req.group.id);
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

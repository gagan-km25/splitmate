import { db } from '../db.js';
import { forbidden, groupNotFound } from '../utils/errors.js';

export function getGroupMemberIds(groupId) {
  return db
    .prepare('SELECT user_id FROM group_members WHERE group_id = ?')
    .all(groupId)
    .map((r) => r.user_id);
}

export function getGroupMemberMap(groupId) {
  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.email, gm.role, gm.joined_at
       FROM group_members gm JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ? ORDER BY gm.joined_at, u.id`
    )
    .all(groupId);
  const map = new Map();
  for (const r of rows) map.set(r.id, r);
  return map;
}

// One middleware, one identical 404: a group the caller cannot see (because it
// does not exist OR because they are not a member) is indistinguishable.
// The message comes from the innermost resource scope, so nested routers pass
// their own notFound factory (e.g. expenses use "Expense not found" for every
// 404 under /expenses, never a different message for non-member callers).
export function groupMemberGuard(notFound = groupNotFound) {
  return function requireGroupMember(req, res, next) {
    const groupId = Number(req.params.groupId);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) {
      return next(notFound());
    }
    const row = db
      .prepare(
        `SELECT g.id, g.name, g.description, g.created_by, g.created_at, gm.role AS my_role
         FROM groups g JOIN group_members gm ON gm.group_id = g.id
         WHERE g.id = ? AND gm.user_id = ?`
      )
      .get(groupId, req.user.id);
    if (!row) {
      return next(notFound());
    }
    req.group = row;
    next();
  };
}

export const requireGroupMember = groupMemberGuard();

export function requireGroupAdmin(req, res, next) {
  if (req.group.my_role !== 'admin' && req.group.my_role !== 'owner') {
    return next(forbidden('Only group admins or the owner can perform this action'));
  }
  next();
}

export function requireGroupOwner(req, res, next) {
  if (req.group.my_role !== 'owner') {
    return next(forbidden('Only the group owner can perform this action'));
  }
  next();
}

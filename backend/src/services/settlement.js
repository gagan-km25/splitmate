import { db } from '../db.js';

function assertSafeSum(value, what, groupId) {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Balance invariant violated for group ${groupId}: ${what} is not a safe integer`);
  }
  return value;
}

// Net balance per user in integer paise:
//   paid(expenses) - owed(splits) - settlements received + settlements sent
// (A settlement moves cash from debtor to creditor, shrinking both balances
// toward zero: the sender's debt drops, the receiver's claim drops.)
// Positive = the group owes this user. The sum over all users must be exactly 0.
export function computeGroupBalances(groupId) {
  const balances = new Map();
  const add = (userId, delta) => balances.set(userId, (balances.get(userId) || 0) + delta);

  for (const r of db
    .prepare('SELECT paid_by AS user_id, SUM(amount_paise) AS p FROM expenses WHERE group_id = ? GROUP BY paid_by')
    .all(groupId)) {
    add(r.user_id, assertSafeSum(r.p, 'paid sum', groupId));
  }
  for (const r of db
    .prepare(
      `SELECT s.user_id, SUM(s.share_paise) AS p
       FROM expense_splits s JOIN expenses e ON e.id = s.expense_id
       WHERE e.group_id = ? GROUP BY s.user_id`
    )
    .all(groupId)) {
    add(r.user_id, -assertSafeSum(r.p, 'owed sum', groupId));
  }
  for (const r of db
    .prepare('SELECT to_user_id AS user_id, SUM(amount_paise) AS p FROM settlements WHERE group_id = ? GROUP BY to_user_id')
    .all(groupId)) {
    add(r.user_id, -assertSafeSum(r.p, 'settlements received sum', groupId));
  }
  for (const r of db
    .prepare('SELECT from_user_id AS user_id, SUM(amount_paise) AS p FROM settlements WHERE group_id = ? GROUP BY from_user_id')
    .all(groupId)) {
    add(r.user_id, assertSafeSum(r.p, 'settlements sent sum', groupId));
  }

  // Current members appear even at zero so the UI can render every member.
  const memberIds = db
    .prepare('SELECT user_id FROM group_members WHERE group_id = ?')
    .all(groupId)
    .map((r) => r.user_id);
  for (const id of memberIds) {
    if (!balances.has(id)) balances.set(id, 0);
  }

  const list = [...balances.entries()]
    .map(([user_id, balance_paise]) => ({ user_id, balance_paise: assertSafeSum(balance_paise, 'net balance', groupId) }))
    .sort((a, b) => a.user_id - b.user_id);

  const sum = list.reduce((acc, b) => acc + b.balance_paise, 0);
  if (sum !== 0) {
    throw new Error(`Balance invariant violated for group ${groupId}: balances sum to ${sum}, expected 0`);
  }
  return list;
}

// Greedy min-cash-flow: repeatedly pair the largest debtor with the largest
// creditor. Ties break by ascending user_id so output is deterministic.
export function suggestTransfers(balanceList) {
  const debtors = balanceList
    .filter((b) => b.balance_paise < 0)
    .map((b) => ({ ...b }))
    .sort((a, b) => a.balance_paise - b.balance_paise || a.user_id - b.user_id);
  const creditors = balanceList
    .filter((b) => b.balance_paise > 0)
    .map((b) => ({ ...b }))
    .sort((a, b) => b.balance_paise - a.balance_paise || a.user_id - b.user_id);

  const transfers = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = Math.min(-debtors[i].balance_paise, creditors[j].balance_paise);
    if (amount > 0) {
      transfers.push({
        from_user_id: debtors[i].user_id,
        to_user_id: creditors[j].user_id,
        amount_paise: amount,
      });
    }
    debtors[i].balance_paise += amount;
    creditors[j].balance_paise -= amount;
    if (debtors[i].balance_paise === 0) i++;
    if (creditors[j].balance_paise === 0) j++;
  }
  return transfers;
}

export function getUserMap(userIds) {
  const map = new Map();
  for (const id of userIds) {
    if (!map.has(id)) {
      const row = db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(id);
      if (row) map.set(id, row);
    }
  }
  return map;
}

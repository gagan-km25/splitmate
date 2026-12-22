import bcrypt from 'bcryptjs';
import { db } from './db.js';
import { config } from './config.js';
import { computeGroupBalances } from './services/settlement.js';
import { parseRupeesToPaise, parsePercentToBasisPoints } from './utils/money.js';

const DEMO_PASSWORD = 'Demo@1234!';

const USERS = [
  { name: 'Aarav Sharma', email: 'aarav@demo.in' },
  { name: 'Priya Nair', email: 'priya@demo.in' },
  { name: 'Rohan Gupta', email: 'rohan@demo.in' },
  { name: 'Meera Iyer', email: 'meera@demo.in' },
  { name: 'Vikram Rao', email: 'vikram@demo.in' },
  { name: 'Sneha Kulkarni', email: 'sneha@demo.in' },
];

const GOA = {
  name: 'Goa Trip Dec 2026',
  description: 'Five friends, one villa, too many seafood platters.',
  members: ['aarav@demo.in', 'priya@demo.in', 'rohan@demo.in', 'meera@demo.in', 'vikram@demo.in'],
  expenses: [
    {
      description: 'Flights to Goa',
      category: 'Travel',
      amount: '24750.00',
      expense_date: '2026-11-28',
      paid_by: 'aarav@demo.in',
      split_type: 'equal',
    },
    {
      description: 'Beach villa (3 nights)',
      category: 'Stay',
      amount: '42500.00',
      expense_date: '2026-11-30',
      paid_by: 'priya@demo.in',
      split_type: 'equal',
    },
    {
      description: 'Scooter rentals',
      category: 'Transport',
      amount: '3200.00',
      expense_date: '2026-12-01',
      paid_by: 'rohan@demo.in',
      split_type: 'equal',
      participants: ['aarav@demo.in', 'rohan@demo.in', 'meera@demo.in', 'vikram@demo.in'],
    },
    {
      description: "Seafood dinner at Britto's",
      category: 'Food',
      amount: '6480.00',
      expense_date: '2026-12-01',
      paid_by: 'meera@demo.in',
      split_type: 'percent',
      shares: [
        { email: 'aarav@demo.in', percent: '30' },
        { email: 'priya@demo.in', percent: '25' },
        { email: 'rohan@demo.in', percent: '20' },
        { email: 'meera@demo.in', percent: '15' },
        { email: 'vikram@demo.in', percent: '10' },
      ],
    },
    {
      description: 'Fort Aguada entry tickets',
      category: 'Travel',
      amount: '2150.00',
      expense_date: '2026-12-02',
      paid_by: 'vikram@demo.in',
      split_type: 'exact',
      shares: [
        { email: 'aarav@demo.in', amount_paise: 45000 },
        { email: 'priya@demo.in', amount_paise: 45000 },
        { email: 'rohan@demo.in', amount_paise: 40000 },
        { email: 'meera@demo.in', amount_paise: 40000 },
        { email: 'vikram@demo.in', amount_paise: 45000 },
      ],
    },
  ],
  settlements: [
    { from: 'rohan@demo.in', to: 'aarav@demo.in', amount_paise: 400000, note: 'UPI — partial' },
    { from: 'meera@demo.in', to: 'priya@demo.in', amount_paise: 250000, note: 'GPay' },
  ],
};

const FLAT = {
  name: 'Flat 42 — Rent & Bills',
  description: 'Three flatmates, one BESCOM bill.',
  members: ['priya@demo.in', 'aarav@demo.in', 'rohan@demo.in'],
  expenses: [
    {
      description: 'December rent',
      category: 'Rent',
      amount: '45000.00',
      expense_date: '2026-12-05',
      paid_by: 'priya@demo.in',
      split_type: 'equal',
    },
    {
      description: 'Groceries (BigBasket)',
      category: 'Groceries',
      amount: '3847.50',
      expense_date: '2026-12-07',
      paid_by: 'aarav@demo.in',
      split_type: 'equal',
    },
    {
      description: 'Wi-Fi (ACT Fibernet)',
      category: 'Utilities',
      amount: '1499.00',
      expense_date: '2026-12-10',
      paid_by: 'rohan@demo.in',
      split_type: 'equal',
    },
    {
      description: 'Electricity (BESCOM)',
      category: 'Utilities',
      amount: '2340.00',
      expense_date: '2026-12-12',
      paid_by: 'priya@demo.in',
      split_type: 'exact',
      shares: [
        { email: 'priya@demo.in', amount_paise: 78000 },
        { email: 'aarav@demo.in', amount_paise: 78000 },
        { email: 'rohan@demo.in', amount_paise: 78000 },
      ],
    },
  ],
  settlements: [{ from: 'aarav@demo.in', to: 'priya@demo.in', amount_paise: 500000, note: 'Rent share advance' }],
};

const OFFICE = {
  name: 'Office Lunch Club',
  description: 'Friday lunches and birthday cakes.',
  members: ['meera@demo.in', 'vikram@demo.in', 'sneha@demo.in', 'aarav@demo.in'],
  expenses: [
    {
      description: 'Team lunch at Kebab Korner',
      category: 'Food',
      amount: '3596.00',
      expense_date: '2026-12-04',
      paid_by: 'meera@demo.in',
      split_type: 'equal',
    },
    {
      description: 'Birthday cake (Rohan)',
      category: 'Celebration',
      amount: '1200.00',
      expense_date: '2026-12-11',
      paid_by: 'sneha@demo.in',
      split_type: 'percent',
      shares: [
        { email: 'meera@demo.in', percent: '25' },
        { email: 'vikram@demo.in', percent: '25' },
        { email: 'sneha@demo.in', percent: '25' },
        { email: 'aarav@demo.in', percent: '25' },
      ],
    },
    {
      description: 'Coffee runs',
      category: 'Food',
      amount: '960.00',
      expense_date: '2026-12-15',
      paid_by: 'vikram@demo.in',
      split_type: 'exact',
      shares: [
        { email: 'meera@demo.in', amount_paise: 36000 },
        { email: 'vikram@demo.in', amount_paise: 24000 },
        { email: 'sneha@demo.in', amount_paise: 20000 },
        { email: 'aarav@demo.in', amount_paise: 16000 },
      ],
    },
  ],
  settlements: [{ from: 'vikram@demo.in', to: 'sneha@demo.in', amount_paise: 50000, note: 'Cash' }],
};

const GROUPS = [GOA, FLAT, OFFICE];

// Equal split: deterministic remainder, +1 paise to the first `r` users by id.
function splitEqual(amountPaise, userIds) {
  const ordered = [...userIds].sort((a, b) => a - b);
  const base = Math.floor(amountPaise / ordered.length);
  const remainder = amountPaise - base * ordered.length;
  return ordered.map((user_id, i) => ({
    user_id,
    share_paise: base + (i < remainder ? 1 : 0),
    percent_bp: null,
  }));
}

// Percent split: integer basis points, floor shares via BigInt, remainder +1.
function splitPercent(amountPaise, rows) {
  const bpSum = rows.reduce((acc, r) => acc + r.percent_bp, 0);
  if (bpSum !== 10000) {
    throw new Error(`seed data error: percentages sum to ${bpSum}, expected 10000`);
  }
  let allocated = 0n;
  for (const r of rows) {
    r.share_paise = Number((BigInt(amountPaise) * BigInt(r.percent_bp)) / 10000n);
    allocated += BigInt(r.share_paise);
  }
  let remainder = amountPaise - Number(allocated);
  rows.sort((a, b) => a.user_id - b.user_id);
  for (const r of rows) {
    if (remainder <= 0) break;
    r.share_paise += 1;
    remainder -= 1;
  }
  return rows;
}

function seed() {
  if (db.prepare('SELECT id FROM users WHERE email = ?').get('aarav@demo.in')) {
    return { seeded: false };
  }

  const hash = bcrypt.hashSync(DEMO_PASSWORD, config.bcryptRounds);
  db.transaction(() => {
    const userStmt = db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)');
    for (const u of USERS) userStmt.run(u.email, u.name, hash);

    const ids = new Map(db.prepare('SELECT id, email FROM users').all().map((r) => [r.email, r.id]));

    for (const groupSpec of GROUPS) {
      const groupId = db
        .prepare('INSERT INTO groups (name, description, created_by) VALUES (?, ?, ?)')
        .run(groupSpec.name, groupSpec.description, ids.get(groupSpec.members[0])).lastInsertRowid;

      const memberStmt = db.prepare("INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'owner')");
      for (const email of groupSpec.members) memberStmt.run(groupId, ids.get(email));

      const expenseStmt = db.prepare(
        `INSERT INTO expenses (group_id, paid_by, created_by, description, category, amount_paise, expense_date, split_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const splitStmt = db.prepare(
        'INSERT INTO expense_splits (expense_id, user_id, share_paise, percent_bp) VALUES (?, ?, ?, ?)'
      );

      for (const e of groupSpec.expenses) {
        const paidBy = ids.get(e.paid_by);
        const amountPaise = parseRupeesToPaise(e.amount, `seed expense "${e.description}"`);
        let splits;
        if (e.split_type === 'equal') {
          const emails = e.participants ?? groupSpec.members;
          const missing = emails.filter((x) => !groupSpec.members.includes(x));
          if (missing.length > 0) throw new Error(`seed data error: ${missing} are not group members`);
          splits = splitEqual(amountPaise, emails.map((x) => ids.get(x)));
        } else {
          const rows = e.shares.map((s) => ({
            user_id: ids.get(s.email),
            share_paise: s.amount_paise ?? 0,
            percent_bp: s.percent !== undefined ? parsePercentToBasisPoints(s.percent) : null,
          }));
          if (e.split_type === 'percent') {
            splits = splitPercent(amountPaise, rows);
          } else {
            splits = rows;
            if (splits.reduce((acc, r) => acc + r.share_paise, 0) !== amountPaise) {
              throw new Error(`seed data error: "${e.description}" exact shares do not sum to the amount`);
            }
          }
        }

        const info = expenseStmt.run(
          groupId, paidBy, paidBy, e.description, e.category, amountPaise, e.expense_date, e.split_type
        );
        for (const s of splits) splitStmt.run(info.lastInsertRowid, s.user_id, s.share_paise, s.percent_bp);
      }

      const settlementStmt = db.prepare(
        'INSERT INTO settlements (group_id, from_user_id, to_user_id, amount_paise, note, created_by) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const s of groupSpec.settlements) {
        settlementStmt.run(groupId, ids.get(s.from), ids.get(s.to), s.amount_paise, s.note, ids.get(s.from));
      }
    }
  })();

  return { seeded: true };
}

const result = seed();
if (!result.seeded) {
  console.log('Database already seeded — nothing to do.');
} else {
  console.log('Seeded SplitMate demo data.\n');
  console.log('Demo logins (password for every account: Demo@1234!)');
  console.log('  aarav@demo.in   — Aarav Sharma  (owns "Goa Trip Dec 2026")');
  console.log('  priya@demo.in   — Priya Nair    (owns "Flat 42 — Rent & Bills")');
  console.log('  rohan@demo.in   — Rohan Gupta');
  console.log('  meera@demo.in   — Meera Iyer    (owns "Office Lunch Club")');
  console.log('  vikram@demo.in  — Vikram Rao');
  console.log('  sneha@demo.in   — Sneha Kulkarni');
  console.log(`\nDatabase: ${config.dbPath}\n`);
}

// Self-audit: every group's balances must sum to exactly 0.
const groups = db.prepare('SELECT id, name FROM groups ORDER BY id').all();
for (const g of groups) {
  const balances = computeGroupBalances(g.id);
  const sum = balances.reduce((acc, b) => acc + b.balance_paise, 0);
  if (sum !== 0) {
    console.error(`INVARIANT VIOLATION in "${g.name}": balances sum to ${sum}`);
    db.close();
    process.exit(1);
  }
  console.log(`${g.name}: ${balances.length} balance entries, sum = ${sum} paise`);
}

db.close();

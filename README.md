# SplitMate

Split expenses with friends, flatmates, and coworkers — in **integer paise**, never floats.
Node.js + Express 5 + SQLite (better-sqlite3) on the backend, React 19 + Vite 8 + Recharts on the frontend.

## Features

- **Groups** with owners, admins, and members; strict membership isolation on every route. Members (or admins removing someone) **cannot leave at a non-zero balance** — `409` until settled to zero.
- **Expenses** with three split types:
  - **Equal** — deterministic remainder (+1 paise to the first `r` participants ordered by `user_id`; ₹100 / 3 → `3334 + 3333 + 3333`).
  - **Exact** — per-member amounts that must add up to the total exactly.
  - **Percent** — percentage strings parsed to integer basis points (must sum to exactly 10000 bp; `33.33 + 33.33 + 33.34` passes, `33.3 × 3` is rejected), zero float math.
  - Expense dates must be **real calendar dates** (`2026-02-30` rejected) and **not in the future** (`APP_TIMEZONE`).
  - Editing can include members who joined after the expense; splits are replaced atomically.
- **Balances & settlement engine** — net positions (paid − owed − received + sent, always summing to 0) and a greedy min-cash-flow plan (largest debtor ↔ largest creditor, tie-break by `user_id`; ≤ n−1 transfers; the true minimum-transfer problem is NP-hard — see `docs/settlement-algorithm.md` for the counterexample). Plan is served at both `GET /:id/balances` and `GET /:id/settlement`, plus a ledger of recorded settlements.
- **Analytics** — total spend, category breakdown, monthly trend (in `APP_TIMEZONE`), and paid-vs-share per member, charted with Recharts.
- **UI** — live split preview shows exact integer paise alongside ₹ before submitting; every balance and amount renders via `Intl.NumberFormat('en-IN')`. Date fields are literal `YYYY-MM-DD` text inputs with an attached calendar button, capped at today in `APP_TIMEZONE`, and tables display the same `YYYY-MM-DD` values the API stores.
- **Dashboard** — redesigned overview fed entirely by `GET /api/groups/dashboard` (real SQLite data, integer paise): topbar search, settlement notification bell, filter tabs, rich KPI cards, group cards with member-avatar stacks and settled-percentage bars, suggested-settlement actions reusing the shared settle modal, and a recent-activity feed.
- **Demo seed** — a Goa trip, flat 42's rent and bills, and an office lunch club with realistic ₹ amounts.
- **Forgot / reset password** — email-based reset links (optional SMTP; without it, dev prints the link to the terminal), single-use SHA-256-hashed tokens, generic responses that never reveal whether an account exists.

## Documentation

| Doc | Contents |
|---|---|
| `docs/requirements.md` | Full FR/security/NFR traceability matrix → routes, files, tests; intentional-differences register |
| `docs/api-reference.md` | Every endpoint: auth/role rules, JSON examples, status codes, exact error formats |
| `docs/database-design.md` | Schema specs, constraints/indexes, integer-paise rationale, Mermaid ER diagram |
| `docs/settlement-algorithm.md` | Net-balance formula, greedy walkthrough, worked example, complexity, NP-hard limitation |
| `docs/test-plan.md` | Test strategy, no-`.env` harness proof, coverage map of all 134 checks, manual UI checklist, security matrix |

## Security guarantees

- Passwords hashed with `bcryptjs` (`BCRYPT_ROUNDS`, default 12). `password_hash` is **never** returned by any API.
- JWT (`jsonwebtoken`) with a **required** `JWT_SECRET` — the server refuses to start without a 32+ character secret (except in tests).
- `GET /api/auth/me` re-checks the user still exists on every call; stale tokens for deleted accounts are rejected.
- Login returns one generic *"Invalid email or password"* for unknown emails and wrong passwords — no account enumeration.
- **Identical 404s**: a nonexistent resource and a resource you're not allowed to see return the *same* HTTP status and *same* JSON body (`{"error":"Group not found"}`, `"Expense not found"`, `"Settlement not found"`, `"Member not found"` per URL scope). The API never leaks which IDs exist. `403` is used only for verified members attempting admin-only actions.
- Helmet, a strict CORS allowlist (`CORS_ORIGINS`), and a 100 kb JSON body limit; the centralized error handler never leaks stack traces or raw SQLite errors.
- Parameterized SQL everywhere — no string interpolation of user values, ever.

## Integer-paise design

- **Zero** `REAL`/`FLOAT`/`NUMERIC` columns exist in the schema — every monetary column is `INTEGER *_paise` with `CHECK` constraints (positive, capped at 10¹⁵ paise = ₹10 trillion).
- Rupee input strings are parsed with strict decimal grammar: `"19.99" → 1999`, rejecting signs, commas, exponents, >2 decimal places, `NaN`/`Infinity`, and out-of-range values. `parseFloat(x) * 100` appears nowhere.
- Invariants maintained in transactions and asserted at runtime:
  - `SUM(expense_splits.share_paise)` per expense **===** `expenses.amount_paise`
  - `SUM(net balances)` per group **===** `0`
- All UI money renders through `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`.
- Database pragmas: `foreign_keys = ON`, `journal_mode = WAL`, `busy_timeout = 5000`.

## Project layout

```
SplitMate/
├── frontend/               # React 19 + Vite 8 (plain JSX, no TypeScript)
│   └── src/
│       ├── api.js          # fetch wrapper, JWT persistence, 401 → login redirect
│       ├── auth.jsx        # auth context (login/register/logout/me)
│       ├── utils/money.js  # frontend twin of the backend's paise math
│       └── components/     # Login, Register, Dashboard, GroupDetail tabs, modals
└── backend/
    ├── src/
    │   ├── app.js          # Express 5 wiring: Helmet, CORS, /api/health, SPA fallback
    │   ├── index.js        # listen + clean SIGINT/SIGTERM DB close
    │   ├── seed.js         # idempotent demo data (balance sums asserted === 0)
    │   ├── config.js       # env loading; hard JWT_SECRET requirement
    │   ├── db.js           # better-sqlite3 + pragmas + schema migration
    │   ├── schema.sql      # INTEGER-paise schema, CHECKs, indexes
    │   ├── middleware/     # requireAuth, groupMemberGuard(role/scoped 404s)
    │   ├── routes/         # auth, groups, expenses, settlements/balances/analytics
    │   ├── services/       # splits.js (split math), settlement.js (balances + greedy)
    │   └── utils/          # errors.js, money.js, validate.js
    └── test/               # node:test + supertest, temp DB per suite
```

## Local setup (Windows / PowerShell)

Requirements: Node.js 20+ (built on Node 26), npm.

```powershell
git clone <your-repo-url> SplitMate
cd SplitMate

# 1. install everything (backend + frontend)
npm run install:all

# 2. configure environment
Copy-Item .env.example backend\.env
#   then edit backend\.env and set JWT_SECRET to a long random string, e.g.:
#   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" > tmp ; # paste into JWT_SECRET

# 3. seed demo data (creates backend\data\splitmate.db)
npm run seed

# 4a. development — two terminals:
npm run dev:backend    # API on http://127.0.0.1:3001
npm run dev:frontend   # Vite dev server on http://localhost:5173 (proxies /api)

# 4b. production-ish — one process serving the built client:
npm run build:frontend
npm start              # http://127.0.0.1:3001 serves frontend/dist + API

# tests
npm test               # node:test suite (temp SQLite DBs, never touches ./data)
```

### Demo logins (after `npm run seed`)

Password for every account: **`Demo@1234!`**

| Email | Name | Notes |
|---|---|---|
| `aarav@demo.in` | Aarav Sharma | owns "Goa Trip Dec 2026" |
| `priya@demo.in` | Priya Nair | owns "Flat 42 — Rent & Bills" |
| `rohan@demo.in` | Rohan Gupta | |
| `meera@demo.in` | Meera Iyer | owns "Office Lunch Club" |
| `vikram@demo.in` | Vikram Rao | |
| `sneha@demo.in` | Sneha Kulkarni | |

## Environment variables (backend/.env)

| Variable | Default | Meaning |
|---|---|---|
| `JWT_SECRET` | *(required)* | 32+ chars; server refuses to start without it |
| `JWT_EXPIRES_IN` | `7d` | token lifetime |
| `PORT` | `3001` | API port |
| `HOST` | `127.0.0.1` | bind address |
| `DB_PATH` | `./data/splitmate.db` | SQLite file (created if missing) |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | comma-separated allowlist |
| `BCRYPT_ROUNDS` | `12` | password hashing cost (lower in tests) |
| `APP_TIMEZONE` | `Asia/Kolkata` | reporting timezone for analytics |
| `APP_URL` | `http://localhost:5173` | public frontend origin; password reset links point here |
| `PASSWORD_RESET_TTL_MINUTES` | `30` | reset-link validity in minutes (positive integer) |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | *(empty)* / `587` / `false` | optional SMTP for reset emails (e.g. `smtp.gmail.com` + App Password) |
| `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM` | *(empty)* | SMTP credentials and From address; all three required for real sends |

## npm scripts (root)

| Script | What it does |
|---|---|
| `npm run install:all` | installs backend and frontend dependencies |
| `npm run dev:backend` | `node --watch` API server |
| `npm run dev:frontend` | Vite dev server with `/api` proxy |
| `npm run build:frontend` | production build into `frontend/dist` |
| `npm start` | API + static client on `PORT` |
| `npm run seed` | idempotent demo data |
| `npm test` | backend test suite (134 checks) |

## API summary

All routes are JSON, authenticated via `Authorization: Bearer <jwt>`.

### Auth
- `POST /api/auth/register` — `{name, email, password}` → `{token, user}`
- `POST /api/auth/login` — `{email, password}` → `{token, user}`
- `POST /api/auth/change-password` — `{current_password, new_password}` → `{message}` (Bearer; verifies the current password, signup password rules, new ≠ current)
- `POST /api/auth/forgot-password` — `{email}` → always the same generic `{message}` (no account enumeration); emails a reset link valid `PASSWORD_RESET_TTL_MINUTES`
- `POST /api/auth/reset-password` — `{token, new_password}` → `{message}`; tokens are single-use, stored only as SHA-256 hashes, invalidated by newer links
- `GET /api/auth/me` → `{user}` (verifies the account still exists)

### Groups (`/api/groups`)
- `GET /dashboard` — membership-scoped summary: `groups` (role, member_count, expense_count, total_spend_paise, my_balance_paise, open_debt_paise, members_preview, last_activity_at), integer-paise `totals`, caller-relevant `suggested_settlements`, and the latest 8 `recent_activity` items (expenses + settlements)
- `POST /` `{name, description?}` — atomic group + owner membership
- `GET /` — caller's groups with `member_count` and `my_balance_paise`
- `GET /:groupId` — group + members + pending-settlement summary (`has_pending_settlements`, `open_debt_paise`, `pending_transfer_count`); 404 for nonexistent *and* non-member
- `PATCH /:groupId` — owner/admin
- `DELETE /:groupId` — owner/admin, **blocked with `409` until every balance is settled to 0 paise** (transactional guard, exact pending totals in the error; UI: disabled button + “Settlements are pending” callout; cascade removes expenses, splits, settlements, members)
- `POST /:groupId/members` `{email}` — owner/admin, registered users only (`404` unknown email, `409` already a member)
- `DELETE /:groupId/members/:userId` — role-aware; sole owner cannot be removed; **`409` while the target's balance is non-zero** (settle to zero first, works for self-leave too)

### Expenses (`/api/groups/:groupId/expenses`)
- `GET /` — `page`, `limit` (≤100), `category`, `from`, `to` (YYYY-MM-DD), `q` (search)
- `POST /` — `{description, amount, category?, expense_date, paid_by?, split_type, participants? | shares?}`
  - equal → `participants: [userId]` (default: all members)
  - exact → `shares: [{user_id, amount_paise}]` (sum must equal the amount)
  - percent → `shares: [{user_id, percent: "33.33"}]` (must sum to 100%)
- `GET|PUT|DELETE /:expenseId` — payer/creator or group admin may modify; all writes atomic

### Balances, settlements, analytics (`/api/groups/:groupId/...`)
- `GET /balances` — per-member net balances (sum asserted 0) + greedy suggested transfers
- `GET /settlement` — singular alias returning the identical plan body
- `POST /settlements` `{from_user_id, to_user_id, amount_paise, note}` — distinct members, positive paise, and a required `note` (trimmed, 1–200 chars; labeled “Description” in the UI; legacy pre-change rows may display “—”)
- `GET /settlements`, `DELETE /settlements/:settlementId` — creator or group admin
- `GET /analytics` — total spend, category breakdown, monthly trend, paid-vs-share

### Misc
- `GET /api/health` — liveness

## Tests

`npm test` runs 134 checks across 10 suites (`node:test` + `supertest`):

- schema audit (zero REAL/FLOAT/NUMERIC columns, pragmas, CHECKs, cascade, FK enforcement)
- money parser & split-math conservation (equal/exact/percent remainders, BigInt-safe percent math)
- auth flows + `password_hash` exposure scan on every response
- atomic rollback (failed expense writes leave zero orphan rows, incl. forced mid-transaction failures)
- membership isolation (identical 404 status **and** body for non-member vs nonexistent IDs, swept across every group-scoped endpoint)
- balance-gated membership (remove/leave at non-zero balance → 409) + greedy settlement conservation
- date validation (real calendar dates, no future dates) and identity-spoofing rejection
- analytics accuracy + validation edge cases

Each suite runs in its own process with a throwaway SQLite database in the OS temp dir — `./data/splitmate.db` is never touched, and the suite passes with **no `.env` file at all** (harness-injected `JWT_SECRET`/`DB_PATH`). Full coverage map: `docs/test-plan.md`.

## Caveats

- The production bundle is a single ~730 kB chunk (Recharts); code-splitting is an easy follow-up.
- Graceful `SIGINT`/`SIGTERM` shutdown is wired in `backend/src/index.js`, but Windows cannot deliver real POSIX signals from Git Bash — verified by code review rather than a signal test.
- Vite's dev server proxies `/api` to `http://127.0.0.1:3001`; if you change `PORT`, update `frontend/vite.config.js`.

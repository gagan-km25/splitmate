# Test Plan

Command: **`npm test`** (root) → `node --test test/` inside `backend/`.
Current state: **134 checks, 10 suites, 0 failures** (node:test + supertest, Node 20+).

## Strategy

- **Per-suite isolation**: each test file is its own OS process (`node --test`), imports `test/helpers/env.js` **first** — which sets `NODE_ENV=test`, a throwaway `JWT_SECRET`, `BCRYPT_ROUNDS=4`, and a fresh temp SQLite `DB_PATH` (created with `fs.mkdtempSync`) — *before* any import can evaluate `config.js`/`db.js`. Every suite therefore runs against an empty database it alone owns; `backend/data/splitmate.db` is never touched.
- **HTTP-level assertions**: API suites drive a real Express app (`test/helpers/client.js` `buildApp()` — the same routers and error handler as production) through supertest; assertions check status codes, JSON bodies, and post-condition row counts via the `db` handle.
- **Pure-unit edges**: `money.test.js` and `validate.test.js` exercise the parsers/splitters/validators directly (incl. BigInt behavior near the safe-integer bound).
- **Determinism**: remainder distribution is asserted byte-identical across 5 identical API calls; greedy transfer plans are asserted exactly (including tie-break order).
- **Rejection = zero writes**: every rejected write asserts `expenses`/`expense_splits` row counts are unchanged, plus two tests that force a failure *inside* an open transaction by stubbing `db.prepare` to throw on the splits INSERT — proving rollback of both the create and edit paths.
- **Dynamic dates**: future-date tests compute *tomorrow* in `APP_TIMEZONE` at runtime (`todayInAppTimezone()`), so the suite never rots as calendar days pass.

## No-`.env` guarantee (clean-clone behavior)

`backend/.env` is **never required** to run the suite:

1. `test/helpers/env.js` sets `process.env.JWT_SECRET` and `process.env.DB_PATH` before `config.js` is imported; `dotenv/config` (config.js:1) never overrides pre-set variables.
2. Even with no env at all, `config.js:17-19` falls back to a test-only secret when `NODE_ENV=test`.
3. `audit.test.js › "suite boots on harness-injected env"` asserts `config.jwtSecret === process.env.JWT_SECRET` (the harness value) and that `config.dbPath` points into a `splitmate-test-*` temp dir — i.e. values from a `.env` file are demonstrably unused.
4. **Command-line proof**: the suite passes when invoked from a working directory containing no `.env` at all: `node --test backend/test/` from the repo root (which only has `.env.example`) → 134/134 pass.

## Coverage map (134 checks)

### audit.test.js — 25 checks (spec-audit scenarios)
Worked settlement example: equal-split balances A +200/B −70/C −130 · plan is exactly 2 transfers (B→A 70, C→A 130) · exact-split 40/20 variant reproducing the assignment's −80/−120 with B→A 80, C→A 120 ·
balance-gated membership: admin remove at non-zero balance → 409 · voluntary leave at non-zero balance → 409 · settlement zeroes debtor immediately · member leaves at zero → 204 ·
split math: remainder determinism ×5 byte-identical · 33.3×3 rejection with `(got 99.90%)` message · 33.33+33.33+33.34 accepted & conserved ·
atomicity: forced failure inside create transaction → zero rows · forced failure inside edit transaction → original intact ·
dates: impossible calendar dates rejected · malformed dates rejected · future dates rejected + today accepted ·
identity: spoofed `user_id`/`group_id`/`created_by` ignored ·
error formats: exact got/expected paise in exact-split message · exact percent total in percent message ·
routes: `GET /settlement` alias equals `GET /balances` body · alias 404 indistinguishable · READ-endpoint 404 sweep (7 endpoints) · WRITE-endpoint 404 sweep (9 endpoints) · unknown API + non-GET routes → JSON `{error}` · unknown GET serves SPA shell · harness env isolation.

### password-reset.test.js — 10 checks
Forgot-password: email validation (missing/malformed 400) · identical generic 200 for known vs unknown emails (zero sends for unknown, no token in any HTTP body) · DB stores only the 64-hex SHA-256 digest (raw token absent from every column) ·
Reset-password: missing/unknown token → generic 400 · expired token → same generic 400 · invalid `new_password` 400 leaves the token unburned and usable · happy path 200 (old login 401, new login 200) · single-use reuse → generic 400 · a newer link invalidates the earlier unused one · zero REAL/FLOAT columns in `password_reset_tokens`.

### validate.test.js — 5 checks
`requireDate` accepts real dates incl. leap days · rejects impossible dates (Feb 30, Apr 31, non-leap Feb 29, 1900-02-29, Jun 31) · rejects malformed/non-string values · `notFuture` accepts today/yesterday, rejects tomorrow · `todayInAppTimezone` strict `YYYY-MM-DD`.

### money.test.js — 24 checks
Rupee parsing: `"19.99"→1999`, `"1000"→100000`, `"19.5"→1950`, `"0.01"→1`, whitespace trim · rejects negatives, 3+ decimals, NaN/Infinity/non-numeric, zero & over-cap · percent bp: `"33.33"→3333`, `"100"→10000`, rejects 0/>100/3 decimals · `assertSafePaise` matrix · `formatPaiseINR` en-IN render · equal split `[334,333,333]` · remainder conservation over many amounts · exact sum enforcement · percent conservation `33.33/33.33/33.34` of 9999 · percent sum rejection · zero float math near MAX_SAFE_INTEGER · splits reject unknown types/duplicates/unknown users · greedy pairing order + settle-to-zero.

### auth.test.js — 16 checks
Register 201 + email normalization · duplicate 409 · field validation matrix · login success · generic 401 (no enumeration) · `/me` + deleted-user 401 · all malformed token shapes → identical 401 body · `password_hash` never in any response · bad JSON → 400 friendly · oversized body → 413 · change-password: unauthenticated 401 · wrong current password 401 (old password still logs in) · new-password signup-rule matrix 400 · identical new password 400 · spoofed `user_id`/`email` ignored (only the JWT caller rotates) · happy path 200 (old login 401, new login 200).

### expenses.test.js — 13 checks
Equal default-all-members + deterministic remainder · exact with payer override · exact mismatch rejected · percent conserved + wrong sum rejected · rollback on non-member participant · rollback on exact-sum failure · invalid rupee strings rejected pre-write · list pagination/category/date/search filters · expense isolation 404s (incl. mismatched group/expense pair) · PUT atomic replace + permission matrix · DELETE cascade + 403 · PUT non-member rollback · **PUT accepts a member added after creation; balances sum to 0**.

### groups.test.js — 9 checks
Creator = sole `owner` atomically · list scoping + balances · detail 404 indistinguishable · PATCH role matrix + invisible-group 404 · **DELETE: member 403 / non-member 404 `Group not found` / owner 204 then gone** · **admin-promoted member deletes the group (204) with expenses/splits/settlements/members all cascaded to zero rows** · add-member rules (admin-only, 404 unknown email, 409 duplicate) · removal rules (member 403, member-scoped 404 identical, sole-owner 409, leave 204) · plain members appear in balances · **dashboard endpoint: unauthenticated 401 · exact integer totals (owed/i-owe/group_count/unique_member_count/total_expense_count) · per-group summary (balances, open_debt, members_preview, last_activity) · caller-filtered suggested_settlements · newest-first recent_activity with both expenses and settlements · strict outsider isolation with zero leakage** · **pending-settlement deletion guard: GET summary lifecycle (false/0/0 → true/open/1 → false/0/0), owner+admin 409 with exact paise while pending, member 403 + outsider 404 even while pending, group fully intact after blocked deletes, owner+admin 204 after full settlement**.

### settlements.test.js — 9 checks
Hand-computed balances + sum-zero · greedy transfers settle everyone to 0 · settlement validation (self/non-member/bad amounts) · recording updates balances exactly · deletion permission + revert · balances/analytics/settlements 404 indistinguishability (+ POST) · settlement-detail 404 across nonexistent/non-member/mismatched/real-in-other-group · body validation · **required description**: missing/empty/whitespace-only/non-string/null all 400 with the exact error, and a valid note is trimmed and returned on 201.

### analytics.test.js — 6 checks
Exact totals · category aggregation order · local-calendar month bucketing · paid-vs-share stats · empty-group zeros · query-param validation.

### schema.test.js — 8 checks
All tables exist · **zero REAL/FLOAT/NUMERIC columns** · money columns INTEGER + CHECK · pragmas (FK/WAL/busy_timeout) · indexes exist · FK enforcement · CHECK constraint rejections (negative/zero/over-cap/self-settlement) · group delete cascades.

## Manual UI checklist (FR-5; not covered by automated tests)

1. `npm run dev:backend` + `npm run dev:frontend` → login with a seeded account (`aarav@demo.in` / `Demo@1234!`).
2. Dashboard: KPI cards "You are owed"/"You owe"; each group card shows member count and your net balance (₹, en-IN grouping).
3. Group detail → Expenses: newest first; pagination; category/date/search filters; Add expense → type ₹5312.00 on Equal with 3 members → live preview shows `₹1,770.67 (177067 paise)`-style exact paise per person before submit.
4. Edit an existing expense: participant checkboxes are clickable (all three tabs); untick everyone → "Select at least one participant." error; newly added members appear unchecked on old expenses and can be ticked.
5. Exact tab: shares must sum to the amount or the error shows both paise totals; Percent tab: 33.33/33.33/33.34 passes, 33.3×3 shows the 99.90% error.
6. Balances & Settle Up: bars per member, suggested transfers, "Settle up" prefills the modal; recording flips both balances immediately; delete reverses.
7. Analytics: category pie, monthly line (Kolkata-local months), paid-vs-share bars, all ₹ en-IN.
8. Members: add by email (unknown email error surfaces), remove shows the non-zero-balance 409 message when applicable, leave/sole-owner rules hold.
9. Theme toggle, login/logout, 401 → redirect to login on token expiry.

## Security verification matrix

| Threat | Control | Verified by |
|---|---|---|
| Password theft | bcrypt (cost 12 prod), hash never serialized | auth.test.js hash-exposure scan |
| Credential enumeration | single generic 401 message | auth.test.js |
| Token forgery/expiry | HS256 JWT, secret ≥ 32 chars required | auth.test.js token matrix |
| Cross-group data access | membership JOIN gate on every `:groupId` route | 404 sweeps (READ 7 + WRITE 9 endpoints, audit.test.js) |
| Existence oracle (404 probing) | identical status+body for nonexistent vs non-member, per URL scope | groups/expenses/settlements isolation tests + sweeps |
| Privilege escalation | role gates (owner/admin/member) with explicit 403s | groups/expenses/settlements permission tests |
| Identity spoofing via body | identity only from JWT + URL; body ids validated as members | audit.test.js spoof test |
| SQL injection | parameterized `db.prepare` everywhere; `escapeLike` for LIKE | full source audit (SEC-3); validation tests |
| Partial writes / corruption | `db.transaction` on every mutation | rollback + forced-failure tests |
| Money corruption | INTEGER-paise schema CHECKs + runtime zero-sum assert | schema.test.js, settlement invariant tests |
| Oversized payloads | 100 kb JSON limit | auth.test.js 413 |
| XSS (stored) | React JSX escaping; no `dangerouslySetInnerHTML` in `frontend/src` | source audit + manual checklist |

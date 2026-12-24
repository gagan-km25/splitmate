# Requirements & Traceability Matrix

SplitMate — expense splitting in **integer paise**, never floats.
Every requirement below is traced to the code that implements it and the automated test(s) that verify it. Tests live in `backend/test/` (134 checks across 10 suites; run with `npm test`).

Conventions: **FR** = functional requirement, **SEC** = security requirement, **NFR** = non-functional requirement. "Intentional difference" marks where the implementation deliberately deviates from the original assignment wording — the deviation is documented, tested, and safe (no breaking change to the seeded local database).

---

## Domain model & money math

| ID | Requirement | Implementation | Tests |
|---|---|---|---|
| DM-1 | Tables for users, groups, memberships (M:N with role), expenses, splits, settlements | `backend/src/schema.sql` — `users`, `groups`, `group_members` (M:N, role, composite PK), `expenses`, `expense_splits`, `settlements`. *Intentional differences:* table named `group_members` (not `memberships`); `expenses.paid_by` (not `paid_by_user_id`); `settlements.settled_at` (not `paid_at`); splits table is `expense_splits` (allowed by spec). | schema.test.js › "all application tables exist" |
| DM-2 | Zero `REAL`/`FLOAT` columns anywhere | `schema.sql:2` comment + every column is `INTEGER`/`TEXT`; enforced by PRAGMA audit | schema.test.js › "zero REAL/FLOAT/NUMERIC columns anywhere" |
| DM-3 | Money is integer paise end-to-end; floats only inside the final `Intl.NumberFormat` render | `backend/src/utils/money.js` (strict string grammar, `Number.isSafeInteger` guards), `services/splits.js` (BigInt percent math), `services/settlement.js` (integer SUMs + `assertSafeSum`); the only division is `paise / 100` inside `formatPaiseINR` at the render boundary | money.test.js (24 checks), schema.test.js › CHECK constraints, audit.test.js › paise-exact messages |
| DM-4 | Percentages as integer basis points (100.00% = 10000 bp) | `money.js` `parsePercentToBasisPoints`; `expense_splits.percent_bp` CHECK 1..10000 | money.test.js › basis-point checks; audit.test.js › 33.3×3 rejection / 33.33+33.33+33.34 acceptance |

## FR-1 — Auth & users

| ID | Requirement | Implementation | Tests |
|---|---|---|---|
| FR1-1 | Email/password signup and login issuing JWT Bearer tokens; bcrypt hashing | `backend/src/routes/auth.js:15-60`, `middleware/auth.js:5-8` (`jwt.sign({sub})`), bcryptjs with `BCRYPT_ROUNDS` | auth.test.js (10 checks) |
| FR1-2 | Duplicate email → `409` | auth.js:26-28 + UNIQUE fallback 35-39 | auth.test.js › "duplicate email registration returns 409" |
| FR1-3 | Bad credentials → generic `401`, identical message for unknown email vs wrong password (no enumeration) | auth.js:53-58 | auth.test.js › "login rejects wrong password generically" |
| FR1-4 | `password_hash` never returned; stale tokens for deleted users rejected | `publicUser()` whitelist; `requireAuth` re-queries users each call (auth.js middleware 25-30) | auth.test.js › hash exposure scan, `/me` deleted-user test |
| FR1-5 | Change password: `POST /api/auth/change-password` — JWT identity only (body `user_id`/`email` ignored), current password verified with bcrypt, signup password rule via shared `requirePassword`, new ≠ current, same bcrypt cost | `routes/auth.js` `POST /change-password` (requireAuth); `utils/validate.js` `requirePassword` used by signup + rotation; frontend `ChangePasswordButton.jsx` in both topbars | auth.test.js › 6 change-password checks (unauth 401, wrong current 401, rule 400, identical 400, spoofed ids ignored, happy path) |
| FR1-6 | Forgot/reset password: `POST /api/auth/forgot-password` (identical generic response for known/unknown emails — no enumeration; 32-byte token, only its SHA-256 hash stored, TTL `PASSWORD_RESET_TTL_MINUTES`, new link invalidates old ones) and `POST /api/auth/reset-password` (atomic single-use claim, same generic error for unknown/expired/used, bcrypt rotation, burns other outstanding links); optional SMTP via `utils/mailer.js` with in-memory test outbox | `routes/auth.js`; `schema.sql` `password_reset_tokens` (created additively on existing DBs); `PasswordReset.jsx` views | password-reset.test.js › 10 checks (enumeration parity, hash-only storage, expiry, single-use, invalidation chain, zero-REAL) |

## FR-2 — Groups & memberships

| ID | Requirement | Implementation | Tests |
|---|---|---|---|
| FR2-1 | Create group; creator becomes first admin-capable role | `routes/groups.js:34-53` — creator inserted with role `'owner'` inside one transaction. *Intentional difference:* the role string is `'owner'`, a super-admin above `'admin'` (`requireGroupAdmin` accepts both). Renaming `'owner'` → `'admin'` in place would require migrating the seeded local DB (`group_members.role` CHECK + rows) and is therefore kept, not broken. | groups.test.js › "creating a group atomically makes the creator the sole owner" |
| FR2-2 | Add existing user by email; `404` unknown user, `409` already member | groups.js:101-116 | groups.test.js › "adding members requires admin, existing registration, and no duplication" |
| FR2-3 | Admin-only remove member; **`409` if the member has a non-zero balance** | groups.js (DELETE `/:groupId/members/:userId`) — `computeGroupBalances` guard before role logic: removal with non-zero balance → `conflict(...)` 409 | audit.test.js › "admin cannot remove a member whose balance is non-zero (409)"; groups.test.js › role matrix |
| FR2-4 | Voluntary leave; **`409` if caller has a non-zero balance** | same guard with the self-branch message. There is **no path** to leave/remove at a non-zero balance any more — former members can only exist in old data and appear in balances as "Former member" with their historical rows. | audit.test.js › "voluntary leave with a non-zero balance is rejected (409)"; "after settling to zero the member can leave (204)" |
| FR2-5 | Sole owner cannot leave/be removed (group keeps an owner) | groups.js sole-owner checks → 409 | groups.test.js › "member removal rules…" |
| FR2-7 | Group deletion: owner **or** group admin (`DELETE /:groupId` → 204 + full cascade) **but blocked with 409 until every balance is 0 paise** (transactional pending-settlement guard after auth/role gates; plain member 403 and non-member identical 404 even while pending); UI: disabled button + “Settlements are pending” warn callout with a jump to Balances | `routes/groups.js` (`getPendingSettlementSummary` reusing `computeGroupBalances`/`suggestTransfers`); `GroupDetail.jsx` guarded button + callout | groups.test.js › "DELETE group: member 403, non-member 404, owner 204 then gone"; › "group admin can delete a fully settled group…pending blocks first"; › "group detail exposes the pending settlement summary…"; › "owner can delete a group once every balance is settled to zero" |
| FR2-6 | Membership gate first on every `/api/groups/:id/*` route; non-members get 404s identical to nonexistent groups; `403` only for verified non-admin members | `middleware/groups.js` `groupMemberGuard` (single JOIN-scoped query); per-scope 404 factories (Group/Expense/Member/Settlement not found) | audit.test.js › READ + WRITE 404-indistinguishability sweeps (every group-scoped endpoint); groups.test.js; expenses.test.js; settlements.test.js isolation tests |

## FR-3 — Shared expenses, flexible splits

| ID | Requirement | Implementation | Tests |
|---|---|---|---|
| FR3-1 | Three split modes validated server-side: equal / exact / percent | `routes/expenses.js` `parseExpensePayload` + `services/splits.js` `buildSplits` | expenses.test.js (13 checks), audit.test.js |
| FR3-2 | `SUM(splits) === amount_paise` strictly on every write | equal: remainder +1 to first `r` users by `user_id` (splits.js:35-45); exact: hard sum check (splits.js:63-68); percent: BigInt floor + remainder (splits.js:91-101) | expenses.test.js › conservation tests; audit.test.js › determinism + percent conservation |
| FR3-3 | Equal split of ₹100 among 3 = 3334 + 3333 + 3333, deterministic documented rule | splits.js:22-30,35-45 — `+1` paise to the first `remainder` participants ordered by ascending `user_id` | audit.test.js › "equal remainder distribution is byte-identical across 5 identical runs"; money.test.js › remainder tests |
| FR3-4 | Percent mode rejects `33.3 ×3`; integer-hundredths rule `33.33+33.33+33.34 = 10000 bp` supported | percent strings parsed to bp; `bpSum !== 10000` → 400 with `(got X%)` | audit.test.js › both percent tests; expenses.test.js › percent tests |
| FR3-5 | Expense + splits written in one `db.transaction(...)`; rejected writes leave zero partial rows | expenses.js POST (transaction 123-147), PUT (transaction 211-232) | expenses.test.js › two rollback tests; audit.test.js › forced mid-transaction failure stubs |
| FR3-6 | Editing allows members who joined later; validates active membership; replaces splits atomically | PUT validates every participant against live `getGroupMemberIds`; DELETE+INSERT inside the transaction | expenses.test.js › "PUT accepts a member added after the expense was created"; "updating an expense with a non-member participant rolls back completely" |

## FR-4 — Balances & simplified settlement

| ID | Requirement | Implementation | Tests |
|---|---|---|---|
| FR4-1 | `GET /:groupId/balances` — per-member net position (paid − owed − settlements received + settlements sent), summing to 0 | `services/settlement.js:15-62` `computeGroupBalances`; runtime zero-sum invariant assert | settlements.test.js › hand-computed balances; audit.test.js › worked examples |
| FR4-2 | Settlement plan endpoint returning minimum-style `payer → receiver → amount` | `GET /:groupId/balances` **and** `GET /:groupId/settlement` (singular alias added in this audit; both return the identical greedy plan) | audit.test.js › alias body-equality + isolation tests |
| FR4-3 | Documented algorithm: greedy largest-debtor↔largest-creditor, tie-break `user_id`; NP-hard limitation documented | `services/settlement.js:64-94`; algorithm + limitation + counterexample in `docs/settlement-algorithm.md` | settlements.test.js › greedy transfer tests; audit.test.js › 2-transfer worked example |
| FR4-4 | Worked example test: A paid 300 (A/B/C), B paid 60 (B/C) → 2 transfers, not 3. Equal-split reading gives A +200, B −70, C −130 → B→A 70, C→A 130; the assignment's printed −80/−120 corresponds to an exact 40/20 split of B's 60 and is asserted too | audit.test.js › three worked-example tests | audit.test.js |
| FR4-5 | `POST /:groupId/settlements` records the transfer and updates balances immediately; `note` (description) is required — trimmed, 1–200 chars — while the column stays nullable so legacy rows display “—” | settlements.js:140-173 (membership checks first, then `requireString(body.note, {min:1, max:200})`); UI `SettleModal` requires it before submit | settlements.test.js › "settlement description (note) is required and trimmed"; settlements.test.js › "recording a settlement updates balances accurately"; audit.test.js › debtor zeroed immediately |

## FR-5 — Views & UX

| ID | Requirement | Implementation | Tests/UI |
|---|---|---|---|
| FR5-1 | Group list shows caller's net balance | `routes/groups.js` GET `/` (`my_balance_paise` subqueries 21-32); `frontend/src/components/Dashboard.jsx:84-90` | groups.test.js › list test; manual UI checklist (test-plan.md) |
| FR5-2 | Group detail: expenses newest-first, balances panel, settlement plan, add/edit expense form with live exact-paise preview | `ExpensesTab.jsx` (live split preview shows `₹X (N paise)` per person before submit), `BalancesTab.jsx` (bars + suggested transfers + ledger), server `ORDER BY e.expense_date DESC, e.id DESC` | manual UI checklist; money.test.js for the preview math |
| FR5-3 | Monthly per-group spending chart | `routes/settlements.js` analytics (`substr(expense_date,1,7)` month buckets in APP_TIMEZONE); `AnalyticsTab.jsx` Recharts LineChart | analytics.test.js; manual UI checklist |
| FR5-4 | All money via `Intl.NumberFormat('en-IN')` from integer paise | `frontend/src/utils/money.js:54-59` (`formatPaiseINR`), used by every component | manual UI checklist |
| FR5-5 | Redesigned dashboard backed by `GET /api/groups/dashboard` (membership-scoped; integer-paise `totals`, per-group summaries with `open_debt_paise`/`members_preview`/`last_activity_at`, caller-filtered `suggested_settlements`, newest-first `recent_activity`) with real notification-bell badge, filter tabs, and settle flow reusing the shared `SettleModal` | `routes/groups.js` `GET /dashboard` (above `/:groupId`); `Dashboard.jsx`; exported `SettleModal` from `BalancesTab.jsx` | groups.test.js › 4 dashboard checks (401, exact totals, newest-first activity incl. both types, strict outsider isolation) |

## FR-6 — Validation & errors

| ID | Requirement | Implementation | Tests |
|---|---|---|---|
| FR6-1 | `amount > 0`; `expense_date` is `YYYY-MM-DD`, a **real calendar date**, **not in the future** (APP_TIMEZONE) | `utils/validate.js` `requireDate` (+ `todayInAppTimezone`); `routes/expenses.js` passes `{ notFuture: true }`; schema CHECK re-validates range/positivity | validate.test.js (5 checks); audit.test.js › impossible/malformed/future date tests |
| FR6-2 | Every error on every route is `{ "error": "friendly message" }` — incl. 400 bad JSON, 404 unknown route, 413 oversized, 500 handler, split-math rejections with exact paise | `app.js` error handler (58-76) + API catch-all + terminal JSON 404 (new); `ApiError` everywhere; messages carry exact paise (`got 99999, expected 100000`) | auth.test.js › bad JSON 400, 413; audit.test.js › unknown-route JSON tests, message-format tests; centralized error handler tested on every suite |
| FR6-3 | `user_id`/`group_id` in bodies never trusted; identity only from JWT + URL params | routes read `req.user` (JWT) and `req.params.groupId` (URL); body `paid_by` is a validated business field, not identity | audit.test.js › spoofed user_id/group_id/created_by test |

## Security (§4)

| ID | Requirement | Implementation | Tests |
|---|---|---|---|
| SEC-1 | Every group query scoped through `group_members` | `middleware/groups.js` `groupMemberGuard` JOIN; all nested routers mount under it | 404-indistinguishability sweeps (READ + WRITE, every endpoint) |
| SEC-2 | Non-member probing cannot distinguish nonexistent vs non-member (status + JSON body) | identical 404 factories per scope (`utils/errors.js:16-19`) | audit.test.js sweeps; groups/expenses/settlements isolation tests |
| SEC-3 | Parameterized SQL everywhere | every `db.prepare` uses `?` placeholders; the only dynamic SQL is the PATCH whitelist (`name`/`description` keys are hardcoded) and static WHERE assembly of parameterized fragments; `escapeLike` guards LIKE inputs | code audit of `backend/src/**` (no value interpolation found); injections rejected by validation tests |
| SEC-4 | Atomic money mutations; forced mid-transaction failure leaves zero partial rows | `db.transaction` around expense create/edit/delete + group create + seed | expenses.test.js rollback tests; **audit.test.js › `db.prepare` stub forced-failure tests (create + edit)** |
| SEC-5 | JWT secret hard-required in production; test harness injects its own | `config.js:16-27`; `test/helpers/env.js` sets `NODE_ENV=test`, `JWT_SECRET`, temp `DB_PATH` before any import | audit.test.js › harness isolation test; suite proven to pass with **no `.env` anywhere** (run from a `.env`-less cwd) |

## Non-functional

| ID | Requirement | Implementation | Tests |
|---|---|---|---|
| NFR-1 | Test suite ≥ 100 checks, self-contained, no `.env` | 134 checks, 10 suites, throwaway SQLite per suite in OS temp dir | `npm test`; clean-cwd run proof (see test-plan.md) |
| NFR-2 | DB pragmas: `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout=5000` | `db.js:15-17` | schema.test.js › pragma test |
| NFR-3 | Idempotent demo seed with balance-sum self-audit | `backend/src/seed.js` (guards on existing user; asserts sum 0 per group) | seed self-audit runs on `npm run seed` |
| NFR-4 | Production build serves SPA from `frontend/dist` via Express static + SPA fallback | `backend/src/app.js:48-54` | audit.test.js › SPA-shell test; verified by `npm start` smoke test |

## Intentional differences register

| Spec wording | Actual | Why kept |
|---|---|---|
| `memberships` table | `group_members` | Same M:N semantics; renaming would require a destructive DB migration of the seeded file. Documented everywhere. |
| `paid_by_user_id` column | `expenses.paid_by` | Same semantics; naming only. |
| `paid_at` column | `settlements.settled_at` | Same semantics; naming only. |
| `splits` table | `expense_splits` | Explicitly allowed by the spec ("`splits` (or `expense_splits`)"). |
| Creator role `'admin'` | Creator role `'owner'` (super-admin; passes every admin gate) | The role string is baked into the schema CHECK and the seeded DB rows. Renaming would break the local database file; semantics already satisfy "creator is first admin". |
| `GET /:id/settlement` | Added as an alias of `GET /:id/balances` (both return the identical plan) | Non-breaking addition; plural resource kept for the existing UI. |

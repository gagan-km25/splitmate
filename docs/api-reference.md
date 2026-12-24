# API Reference

Base URL: `http://127.0.0.1:3001` (PORT/HOST from `backend/.env`).
All routes are JSON over HTTPS-shaped HTTP with `Authorization: Bearer <jwt>` (except register/login/health).

## Universal conventions

**Success** — 2xx with a JSON body (204 deletes have no body).
**Every error — every route, every status** — returns exactly:

```json
{ "error": "friendly human message" }
```

| Status | When | Example body |
|---|---|---|
| 400 | Validation failure, malformed JSON body | `{"error":"Invalid JSON body"}` |
| 401 | Missing/garbage/tampered token, or deleted user | `{"error":"Unauthorized"}` |
| 403 | Verified member attempting an admin-only action | `{"error":"Only group admins or the owner can perform this action"}` |
| 404 | Nonexistent resource **or** a resource the caller cannot see (identical bodies by design) | `{"error":"Group not found"}` / `"Expense not found"` / `"Member not found"` / `"Settlement not found"` / `"Not found"` (unmatched route) |
| 409 | Duplicate email, duplicate member, sole-owner violation, **non-zero balance on remove/leave** | `{"error":"Email already registered"}` |
| 413 | JSON body over 100 kb | `{"error":"Request body too large"}` |
| 500 | Unexpected server failure (never leaks stack traces) | `{"error":"Internal server error"}` |

404 scoping: the innermost URL scope names the resource — under `/expenses` everything is `"Expense not found"`, under `/members` `"Member not found"`, under `/settlements/:id` `"Settlement not found"`, otherwise `"Group not found"`. A nonexistent ID and a real ID the caller can't see are byte-identical within a scope. Unmatched paths: `/api/*` and any non-GET request answer `{"error":"Not found"}`; unmatched GET pages serve the SPA shell.

**Identity**: never taken from the body. The caller is the JWT `sub` (re-checked against `users` on every request); the group is always the URL `:groupId`. `paid_by`, `from_user_id`, `to_user_id`, `participants[].user_id` are *business fields* (who pays/receives), each validated against current group membership.

**Money**: all paise fields are JSON integers. Rupee inputs are strict decimal strings (`"19.99"`; no signs, commas, exponents, > 2 decimals). Percent inputs are strings parsed to integer basis points (max 2 decimals).

---

## Auth — `/api/auth`

### POST /api/auth/register
```json
{ "name": "Riya", "email": "riya@test.com", "password": "SuperSecret1" }
```
→ `201`
```json
{ "token": "<jwt>", "user": { "id": 1, "name": "Riya", "email": "riya@test.com", "created_at": "..." } }
```
Errors: 400 (name length 1-80, invalid email, password < 8 or > 200), **409** `"Email already registered"`, 413.

### POST /api/auth/login
```json
{ "email": "riya@test.com", "password": "SuperSecret1" }
```
→ `200` same shape as register. Unknown email and wrong password return the **identical** `401 {"error":"Invalid email or password"}` (no account enumeration).

### POST /api/auth/change-password
Bearer token required. Body keys are snake_case like every other endpoint:
```json
{ "current_password": "OldPassword1", "new_password": "NewPassword1" }
```
→ `200 {"message": "Password updated successfully."}`

- Identity comes **only** from the verified JWT; any `user_id`/`email` in the body is ignored (never trusted).
- `new_password` is validated with the exact signup rule (string, 8–200 chars) via the shared `requirePassword` helper; hashing uses the same `BCRYPT_ROUNDS` cost as signup.
- Errors: `400 {"error":"current_password is required"}` · `400 {"error":"new_password must be at least 8 characters"}` (or `at most 200 characters`) · `400 {"error":"New password must be different from your current password."}` · `401 {"error":"Current password is incorrect."}` · `401 {"error":"Unauthorized"}` (no/invalid token, or the account vanished mid-session).
- **Stateless JWT note:** existing tokens are not revoked by a rotation — they remain valid until `JWT_EXPIRES_IN` expiry. Only the stored bcrypt hash changes.

### POST /api/auth/forgot-password
Unauthenticated. Body:
```json
{ "email": "you@example.com" }
```
→ `200` — **always** this exact body, whether or not the account exists (no account enumeration):
```json
{ "message": "If an account exists for that email, a password reset link has been sent." }
```
- Malformed/missing email → `400 {"error":"email must be a valid email address"}` (this is the only 400 — a well-formed email for an unknown account still returns the generic 200 and sends nothing).
- For existing users: earlier unused reset links are invalidated, a fresh 32-byte random token is generated, and only its **SHA-256 hex hash** is stored in `password_reset_tokens` with `expires_at = now + PASSWORD_RESET_TTL_MINUTES` (default 30). The raw token travels only inside the emailed link: `{APP_URL}/reset-password?token=<raw>`.
- Email delivery is optional: with `SMTP_HOST`+`SMTP_USER`+`SMTP_PASS` set, a plain-text + simple HTML mail goes out via nodemailer; without SMTP, development logs the link to the backend terminal, production logs a warning (never the token), and SMTP failures are logged without echoing the token — the generic 200 is unaffected.
- A best-effort in-memory cooldown (one request per IP+email per minute, bypassed in tests) blunts repeat abuse.

### POST /api/auth/reset-password
Unauthenticated. Body:
```json
{ "token": "<raw token from the link>", "new_password": "NewPassword1" }
```
→ `200 {"message": "Password has been reset. You can now sign in."}`

- `token` must be a non-empty string; `new_password` uses the shared signup rule (`requirePassword`, 8–200 chars).
- The token is hashed with SHA-256 and claimed atomically in one transaction: a single conditional `UPDATE … WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?` must affect exactly 1 row, else the whole transaction rolls back and returns `400 {"error":"This reset link is invalid or has expired."}` — the **identical** message for unknown, malformed, expired, and already-used tokens.
- On success: the user's `password_hash` is re-bcrypted with the signup cost factor, and any other outstanding unused links for that user are burned in the same transaction.
- Invalid `new_password` validates **before** the claim, so a rejected attempt never consumes a token.
- Stateless-JWT note: tokens issued before the reset remain valid until their own expiry — reset rotates the stored hash only.
- Frontend flow: `/reset-password?token=…` (SPA fallback) collects the new password, scrubs the token from the URL via `history.replaceState` on success, and links back to sign-in.

### GET /api/auth/me
→ `200 {"user": {...}}`. Verifies the account still exists on every call; deleted users get `401`.
Auth errors (missing header, `Token` scheme, garbage, tampered signature) are all `401 {"error":"Unauthorized"}`.

---

## Groups — `/api/groups`

### POST /api/groups
```json
{ "name": "Goa Trip", "description": "optional, ≤ 280 chars" }
```
→ `201`
```json
{ "group": { "id": 1, "name": "Goa Trip", "description": null, "created_at": "...",
             "my_role": "owner", "member_count": 1, "my_balance_paise": 0 } }
```
Group + owner membership are created in one transaction. The creator's role is `'owner'` (super-admin; passes every admin gate).

### GET /api/groups
→ `200 {"groups": [ ...each with member_count, my_role, my_balance_paise ]}` — only the caller's groups, newest first.

### GET /api/groups/:groupId
→ `200 {"group": {...,"my_role","has_pending_settlements","open_debt_paise","pending_transfer_count"}, "members": [{"id","name","email","role","joined_at"}]}`.
404 (identical) if the group doesn't exist or the caller isn't a member. Pending-settlement summary (integer paise): `has_pending_settlements` is true while any member balance is non-zero, `open_debt_paise` sums positive balances, `pending_transfer_count` is the greedy plan size.

### PATCH /api/groups/:groupId
Body: at least one of `{ "name", "description" }`. → `200 {"group": {...}}`.
Role: owner/admin (`403` for plain members, `404` for non-members).

### GET /api/groups/dashboard
Bearer required. Membership-scoped summary for the caller (registered before `/:groupId`, so `dashboard` is never parsed as an id). Returns `200` with:
```json
{
  "groups": [{
    "id": 1, "name": "Goa Trip", "description": null, "created_at": "...", "my_role": "owner",
    "member_count": 5, "my_balance_paise": 4000, "expense_count": 12, "total_spend_paise": 81676,
    "last_activity_at": "2026-12-24T05:34:25.803Z",
    "members_preview": [{ "id": 1, "name": "Aarav Sharma" }],
    "open_debt_paise": 9000
  }],
  "totals": {
    "owed_to_me_paise": 4000, "i_owe_paise": 0, "group_count": 1,
    "unique_member_count": 5, "total_expense_count": 12
  },
  "suggested_settlements": [{
    "group_id": 1, "group_name": "Goa Trip", "from_user_id": 2, "to_user_id": 1,
    "from_name": "Bharat", "to_name": "Aarti", "amount_paise": 4000
  }],
  "recent_activity": [{
    "type": "settlement", "id": 3, "group_id": 1, "group_name": "Goa Trip",
    "title": "UPI transfer", "actor_name": "Bharat", "counterparty_name": "Aarti",
    "amount_paise": 500, "date": "2026-12-24", "timestamp": "2026-12-24T05:34:25.803Z"
  }]
}
```
Every query is scoped through `group_members` for the caller — a non-member sees only their own groups, zeros, and empty lists (zero leakage). All money is integer paise. `suggested_settlements` includes only greedy transfers where the caller is payer or receiver, sorted by `amount_paise` DESC. `recent_activity` merges expenses and settlements newest-first (max 8).

### DELETE /api/groups/:groupId
**Owner or group admin** (plain members → `403 {"error":"Only group admins or the owner can perform this action"}`; non-members/nonexistent → indistinguishable `404 {"error":"Group not found"}`). **Pending-settlement guard: if any member balance is non-zero, a transactional check-and-delete returns `409 {"error":"Cannot delete group: settlements are pending (<open_debt_paise> paise unsettled across <N> transfers). Settle all balances to zero first."}`** — the group, expenses, splits, and settlements stay fully intact. The guard runs after the auth/role gates, so only verified admins/owners ever learn settlement state. Once every balance is exactly 0, deletion returns `204` and cascades to expenses, splits, settlements, memberships. UI: the header button is disabled with the title “Settlements are pending — settle all balances to zero before deleting this group” and a warn callout (“Settlements are pending.” + unsettled total + a “Go to Balances & Settle Up” shortcut); the confirm modal still surfaces a `409` if balances change mid-confirm.

### POST /api/groups/:groupId/members
Admin/owner. Body `{ "email": "user@t.test" }` (must be a registered user).
→ `201 {"member": {"id","name","email","role":"member"}}`.
Errors: `404 {"error":"No registered user with that email"}`, `409 {"error":"User is already a member of this group"}`, 403 non-admin member.

### GET /api/groups/dashboard
Bearer required. Membership-scoped summary for the caller (registered before `/:groupId`, so `dashboard` is never parsed as an id). Returns `200` with:
```json
{
  "groups": [{
    "id": 1, "name": "Goa Trip", "description": null, "created_at": "...", "my_role": "owner",
    "member_count": 5, "my_balance_paise": 4000, "expense_count": 12, "total_spend_paise": 81676,
    "last_activity_at": "2026-12-24T05:34:25.803Z",
    "members_preview": [{ "id": 1, "name": "Aarav Sharma" }],
    "open_debt_paise": 9000
  }],
  "totals": {
    "owed_to_me_paise": 4000, "i_owe_paise": 0, "group_count": 1,
    "unique_member_count": 5, "total_expense_count": 12
  },
  "suggested_settlements": [{
    "group_id": 1, "group_name": "Goa Trip", "from_user_id": 2, "to_user_id": 1,
    "from_name": "Bharat", "to_name": "Aarti", "amount_paise": 4000
  }],
  "recent_activity": [{
    "type": "settlement", "id": 3, "group_id": 1, "group_name": "Goa Trip",
    "title": "UPI transfer", "actor_name": "Bharat", "counterparty_name": "Aarti",
    "amount_paise": 500, "date": "2026-12-24", "timestamp": "2026-12-24T05:34:25.803Z"
  }]
}
```
Every query is scoped through `group_members` for the caller — a non-member sees only their own groups, zeros, and empty lists (zero leakage). All money is integer paise. `suggested_settlements` includes only greedy transfers where the caller is payer or receiver, sorted by `amount_paise` DESC. `recent_activity` merges expenses and settlements newest-first (max 8).

### DELETE /api/groups/:groupId/members/:userId
Removes another member (admin rules) or self-leave. **Balance guard runs first: any removal/leave at a non-zero balance → `409`**, e.g.
```json
{ "error": "Bharat still has an unsettled balance of -7000 paise — settle up to zero before removing them" }
```
Self variant: `"You still have an unsettled balance of N paise — settle up to zero before leaving the group"`.
Then role rules: plain member removing someone → `403`; removing an owner requires owner; removing an admin requires owner; sole owner cannot leave/be removed → `409`. Success → `204`.

### GET /api/groups/:groupId/balances
→ `200`
```json
{
  "balances": [
    { "user_id": 1, "name": "Aarti", "email": "a@t.test", "balance_paise": 20000 },
    { "user_id": 2, "name": "Bharat", "email": "b@t.test", "balance_paise": -7000 }
  ],
  "suggested_transfers": [
    { "from_user_id": 2, "to_user_id": 1, "from_name": "Bharat", "to_name": "Aarti", "amount_paise": 7000 }
  ]
}
```
`balance_paise` = paid − owed − settlements received + settlements sent (positive = the group owes this user). The array always sums to exactly 0 (runtime-invariant; former members appear only if legacy rows exist, named `"Former member"`).

### GET /api/groups/:groupId/settlement
**Singular alias** of `GET /balances` — returns the byte-identical plan body (balances + greedy `suggested_transfers`). Added for spec naming compatibility; both endpoints run the same planner.

### GET /api/groups/:groupId/settlements
→ `200 {"settlements": [{"id","group_id","from_user_id","to_user_id","amount_paise","note","settled_at","created_by","from_name","to_name"}]}` newest first.

### POST /api/groups/:groupId/settlements
Body:
```json
{ "from_user_id": 2, "to_user_id": 1, "amount_paise": 7000, "note": "UPI transfer" }
```
→ `201 {"settlement": {...}}`. Validated: distinct (`400`), both are **current** members (`400 {"error":"Both users must be members of this group"}`), `amount_paise` positive safe integer paise (`400`), and **`note` is required** — a string of 1–200 characters after trimming; missing, `null`, non-string, `""`, whitespace-only, and >200-char values all return `400 {"error":"note must be ..."}`. The UI labels this field **“Description”**; the `settlements.note` *column* stays nullable so legacy pre-change rows may display “—” in the ledger. Balances reflect the transfer immediately (they derive from this ledger).

**Dates everywhere are `YYYY-MM-DD`** — request/response bodies, filters, and table cells — and the frontend date inputs are literal `YYYY-MM-DD` text fields with an attached calendar picker, capped at today in `APP_TIMEZONE` via `max`.

### GET /api/groups/dashboard
Bearer required. Membership-scoped summary for the caller (registered before `/:groupId`, so `dashboard` is never parsed as an id). Returns `200` with:
```json
{
  "groups": [{
    "id": 1, "name": "Goa Trip", "description": null, "created_at": "...", "my_role": "owner",
    "member_count": 5, "my_balance_paise": 4000, "expense_count": 12, "total_spend_paise": 81676,
    "last_activity_at": "2026-12-24T05:34:25.803Z",
    "members_preview": [{ "id": 1, "name": "Aarav Sharma" }],
    "open_debt_paise": 9000
  }],
  "totals": {
    "owed_to_me_paise": 4000, "i_owe_paise": 0, "group_count": 1,
    "unique_member_count": 5, "total_expense_count": 12
  },
  "suggested_settlements": [{
    "group_id": 1, "group_name": "Goa Trip", "from_user_id": 2, "to_user_id": 1,
    "from_name": "Bharat", "to_name": "Aarti", "amount_paise": 4000
  }],
  "recent_activity": [{
    "type": "settlement", "id": 3, "group_id": 1, "group_name": "Goa Trip",
    "title": "UPI transfer", "actor_name": "Bharat", "counterparty_name": "Aarti",
    "amount_paise": 500, "date": "2026-12-24", "timestamp": "2026-12-24T05:34:25.803Z"
  }]
}
```
Every query is scoped through `group_members` for the caller — a non-member sees only their own groups, zeros, and empty lists (zero leakage). All money is integer paise. `suggested_settlements` includes only greedy transfers where the caller is payer or receiver, sorted by `amount_paise` DESC. `recent_activity` merges expenses and settlements newest-first (max 8).

### DELETE /api/groups/:groupId/settlements/:settlementId
Creator or owner/admin → `204`; other members `403`; everything invisible → `404 {"error":"Settlement not found"}`. Balances revert instantly.

### GET /api/groups/:groupId/analytics
→ `200`
```json
{
  "timezone": "Asia/Kolkata",
  "total_spend_paise": 81676,
  "expense_count": 12,
  "category_breakdown": [{ "category": "Food", "total_paise": 4796, "count": 2 }],
  "monthly_trend": [{ "month": "2026-12", "total_paise": 81676, "count": 12 }],
  "member_stats": [{ "user_id": 1, "name": "Aarti", "paid_paise": 30000, "share_paise": 10000 }]
}
```
Months are the raw `YYYY-MM` prefixes of `expense_date` (the user's local calendar date), so no timezone conversion ever happens.

---

## Expenses — `/api/groups/:groupId/expenses`

### GET /
Query: `page` (≥1), `limit` (1..100, default 20), `category`, `from`/`to` (`YYYY-MM-DD`), `q` (LIKE search, escaped).
→ `200 {"expenses":[...],"page","limit","total","total_pages"}` — newest first; each row carries `my_share_paise`.

### POST /
```json
{
  "description": "Dinner (1-200 chars)",
  "amount": "5312.00",
  "category": "Food",
  "expense_date": "2026-12-21",
  "paid_by": 2,
  "split_type": "equal",
  "participants": [1, 2, 3]
}
```
- `category` optional (default `"Other"`); `paid_by` optional (defaults to caller) but must be a current member.
- `expense_date` must be a real calendar date, **not in the future** (APP_TIMEZONE).
- `split_type`:
  - `equal` — `participants: [userId]`; omitted ⇒ all current members. Remainder rule: `+1` paise to the first `amount mod n` participants by ascending `user_id` (₹100 / 3 → `3334 + 3333 + 3333`).
  - `exact` — `shares: [{"user_id","amount_paise"}]`; must sum **exactly** to `amount_paise`, else `400 {"error":"Exact split shares must add up to the expense amount exactly (got 99999, expected 100000)"}`.
  - `percent` — `shares: [{"user_id","percent":"33.33"}]`; parsed to integer basis points, must total exactly `10000` bp (`33.33+33.33+33.34` ✓; `33.3×3` → `400 {"error":"Percentages must sum to exactly 100% (got 99.90%)"}`). Shares floored via BigInt; remainder `+1` by ascending `user_id`.
- No duplicate user IDs (`400`). Unknown/non-member participants → `400 {"error":"All participants must be active members of this group"}` — before any row is written.
→ `201 {"expense": {...with splits[]}}`. Expense + all splits are written in a single `db.transaction`; any rejection leaves zero rows.

### GET /:expenseId
→ `200 {"expense": { ..., "splits": [{"user_id","name","share_paise","percent_bp"}] }}`.

### PUT /:expenseId
Same payload grammar as POST. Permission: payer, creator, owner, or admin (`403` otherwise, message "You can only edit expenses you paid for or created"). Participants may include members who joined after creation (validated against current membership); the whole row + full splits replacement is one atomic transaction (old splits DELETEd, new INSERTed; integer paise summing exactly to `amount_paise`).

### DELETE /:expenseId
Same permission rule → `204`; splits cascade.

---

## Misc

### GET /api/health
→ `200 {"status":"ok","env":"development","time":"<iso>"}` — no auth.

### Unmatched routes
- `/api/<anything>` → `404 {"error":"Not found"}`.
- Non-GET to any unknown path → `404 {"error":"Not found"}`.
- GET to unknown non-API paths → the SPA shell (`200 text/html`) for client-side routing.

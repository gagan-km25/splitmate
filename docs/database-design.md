# Database Design

Source of truth: `backend/src/schema.sql`, applied by `backend/src/db.js` (better-sqlite3) at startup. The pragmas set on every connection:

```sql
PRAGMA foreign_keys = ON;   -- db.js:15
PRAGMA journal_mode = WAL;  -- db.js:16
PRAGMA busy_timeout = 5000; -- db.js:17
```

## Tables

### users
| Column | Type | Constraints |
|---|---|---|
| id | INTEGER | PK, AUTOINCREMENT |
| email | TEXT | NOT NULL, UNIQUE (login identity, lowercased by the API) |
| name | TEXT | NOT NULL, `length 1..80` |
| password_hash | TEXT | NOT NULL, `length >= 20` (bcrypt; never returned by any API) |
| created_at | TEXT | NOT NULL, default `strftime('%Y-%m-%dT%H:%M:%fZ','now')` |

### groups
| Column | Type | Constraints |
|---|---|---|
| id | INTEGER | PK, AUTOINCREMENT |
| name | TEXT | NOT NULL, `length 1..80` |
| description | TEXT | NULL or `length <= 280` |
| currency | TEXT | NOT NULL DEFAULT `'INR'`, CHECK `currency = 'INR'` |
| created_by | INTEGER | FK → users(id) `ON DELETE RESTRICT` |
| created_at | TEXT | NOT NULL, ISO default |

### group_members (the memberships table)
| Column | Type | Constraints |
|---|---|---|
| group_id | INTEGER | FK → groups(id) `ON DELETE CASCADE`, part of composite PK |
| user_id | INTEGER | FK → users(id) `ON DELETE CASCADE`, part of composite PK |
| role | TEXT | NOT NULL DEFAULT `'member'`, CHECK `role IN ('owner','admin','member')` |
| joined_at | TEXT | NOT NULL, ISO default |

`PRIMARY KEY (group_id, user_id)` makes membership unique; `idx_members_user(user_id)` supports "groups of user" lookups. The group creator is inserted with role `'owner'` in the same transaction as the group row.

### expenses
| Column | Type | Constraints |
|---|---|---|
| id | INTEGER | PK, AUTOINCREMENT |
| group_id | INTEGER | FK → groups(id) `ON DELETE CASCADE` |
| paid_by | INTEGER | FK → users(id) `ON DELETE RESTRICT` |
| created_by | INTEGER | FK → users(id) `ON DELETE RESTRICT` |
| description | TEXT | NOT NULL, `length 1..200` |
| category | TEXT | NOT NULL DEFAULT `'Other'`, `length 1..40` |
| amount_paise | INTEGER | NOT NULL, CHECK `> 0 AND <= 1,000,000,000,000,000` (10¹⁵ paise = ₹10 trillion) |
| expense_date | TEXT | NOT NULL, CHECK GLOB `[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]`; the API additionally enforces real-calendar validity and non-future dates |
| split_type | TEXT | NOT NULL DEFAULT `'equal'`, CHECK `IN ('equal','exact','percent')` |
| created_at / updated_at | TEXT | ISO defaults; updated_at bumped on PUT |

### expense_splits (the splits table)
| Column | Type | Constraints |
|---|---|---|
| id | INTEGER | PK, AUTOINCREMENT |
| expense_id | INTEGER | FK → expenses(id) `ON DELETE CASCADE` |
| user_id | INTEGER | FK → users(id) `ON DELETE RESTRICT` |
| share_paise | INTEGER | NOT NULL, CHECK `>= 0 AND <= 10¹⁵` |
| percent_bp | INTEGER | NULL, or CHECK `1..10000` (100.00% = 10000 basis points) |
| — | — | `UNIQUE (expense_id, user_id)` — one split row per member per expense |

### settlements
| Column | Type | Constraints |
|---|---|---|
| id | INTEGER | PK, AUTOINCREMENT |
| group_id | INTEGER | FK → groups(id) `ON DELETE CASCADE` |
| from_user_id | INTEGER | FK → users(id) `ON DELETE RESTRICT` (debtor) |
| to_user_id | INTEGER | FK → users(id) `ON DELETE RESTRICT` (creditor) |
| amount_paise | INTEGER | NOT NULL, CHECK `> 0 AND <= 10¹⁵` |
| note | TEXT | NULL or `length <= 200` |
| settled_at | TEXT | NOT NULL, ISO default (the payment timestamp) |
| created_by | INTEGER | FK → users(id) `ON DELETE RESTRICT` |
| — | — | CHECK `from_user_id <> to_user_id` |

### password_reset_tokens
| Column | Type | Constraints |
|---|---|---|
| id | INTEGER | PK, AUTOINCREMENT |
| user_id | INTEGER | FK → users(id) `ON DELETE CASCADE` |
| token_hash | TEXT | NOT NULL, UNIQUE, CHECK `length = 64` — SHA-256 hex digest of the raw token (the raw token is never stored) |
| expires_at | TEXT | NOT NULL (ISO, comparable against `strftime('%Y-%m-%dT%H:%M:%fZ','now')` output) |
| used_at | TEXT | NULL = unclaimed; set when claimed |
| created_at | TEXT | NOT NULL, ISO default |

Issued by `POST /api/auth/forgot-password` (raw token only ever exists inside the emailed link), claimed atomically by `POST /api/auth/reset-password` (`used_at` set only when `used_at IS NULL AND expires_at > now`). Indexes: `idx_reset_tokens_user(user_id)`, `idx_reset_tokens_expires(expires_at)`. Additive migration: created by `CREATE TABLE IF NOT EXISTS` on boot, so the seeded `data/splitmate.db` gains the table without touching existing rows.

## Indexes

```sql
idx_expenses_group_date     ON expenses(group_id, expense_date DESC)  -- newest-first lists
idx_expenses_group_category ON expenses(group_id, category)           -- category filter
idx_expenses_paid_by        ON expenses(paid_by)                      -- paid sums
idx_splits_expense          ON expense_splits(expense_id)
idx_splits_user             ON expense_splits(user_id)                -- owed sums / my_share
idx_members_user            ON group_members(user_id)
idx_settlements_group       ON settlements(group_id, settled_at DESC)
```

## Why integer paise

SQLite has no native DECIMAL type: a `REAL` column stores IEEE-754 binary floats, and ₹ sums develop cent-level drift (`0.1 + 0.2 !== 0.3`) that poisons balance invariants. SplitMate therefore:

1. Stores **every** monetary column as `INTEGER` paise — a schema audit test asserts no `REAL`/`FLOAT`/`NUMERIC` column exists and that each money column carries a `CHECK` constraint (`backend/test/schema.test.js`).
2. Parses rupee **strings** (`"19.99"`) into integer paise with a strict grammar in `backend/src/utils/money.js` — `parseFloat(x) * 100` appears nowhere in the codebase.
3. Keeps all arithmetic integer (equal: integer floor + remainder; percent: `BigInt(amount) * bp / 10000n` floors, then integer remainder) so `SUM(share_paise) === amount_paise` holds exactly.
4. Converts to float only at the final render step, inside `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })` (`formatPaiseINR`, `paise / 100`), which never feeds back into storage or math.

The invariant `SUM(net balances) === 0` per group is asserted at runtime by `computeGroupBalances` (`services/settlement.js:57-60`) and after every seed run.

## Cascade behavior

`DELETE groups` cascades to `group_members`, `expenses` (→ `expense_splits`), and `settlements` — verified by `schema.test.js › "deleting a group cascades..."`. User deletes are intentionally `RESTRICT`ed from money rows (financial history must not vanish silently); the auth layer instead disables tokens of deleted users.

## Mermaid ER diagram

```mermaid
erDiagram
    USERS ||--o{ GROUPS : "creates"
    USERS ||--o{ GROUP_MEMBERS : "joins"
    GROUPS ||--o{ GROUP_MEMBERS : "has"
    GROUPS ||--o{ EXPENSES : "contains"
    GROUPS ||--o{ SETTLEMENTS : "contains"
    USERS ||--o{ EXPENSES : "pays (paid_by)"
    USERS ||--o{ EXPENSES : "enters (created_by)"
    USERS ||--o{ EXPENSE_SPLITS : "owes"
    EXPENSES ||--o{ EXPENSE_SPLITS : "split into"
    USERS ||--o{ SETTLEMENTS : "sends (from_user_id)"
    USERS ||--o{ SETTLEMENTS : "receives (to_user_id)"
    USERS ||--o{ PASSWORD_RESET_TOKENS : "requests"

    PASSWORD_RESET_TOKENS {
        INTEGER id PK
        INTEGER user_id FK "CASCADE"
        TEXT token_hash "UNIQUE, SHA-256 hex (64)"
        TEXT expires_at
        TEXT used_at "NULL = unclaimed"
        TEXT created_at
    }

    USERS {
        INTEGER id PK
        TEXT email UK "NOT NULL, login identity"
        TEXT name "CHECK 1-80"
        TEXT password_hash "bcrypt, never returned"
        TEXT created_at "ISO8601"
    }
    GROUPS {
        INTEGER id PK
        TEXT name "CHECK 1-80"
        TEXT description "NULL or <=280"
        TEXT currency "DEFAULT INR, CHECK = INR"
        INTEGER created_by FK
        TEXT created_at
    }
    GROUP_MEMBERS {
        INTEGER group_id PK,FK "CASCADE"
        INTEGER user_id PK,FK "CASCADE"
        TEXT role "owner|admin|member"
        TEXT joined_at
    }
    EXPENSES {
        INTEGER id PK
        INTEGER group_id FK "CASCADE"
        INTEGER paid_by FK "RESTRICT"
        INTEGER created_by FK "RESTRICT"
        TEXT description "CHECK 1-200"
        TEXT category "DEFAULT Other, 1-40"
        INTEGER amount_paise "CHECK >0, <=1e15"
        TEXT expense_date "YYYY-MM-DD GLOB"
        TEXT split_type "equal|exact|percent"
        TEXT created_at
        TEXT updated_at
    }
    EXPENSE_SPLITS {
        INTEGER id PK
        INTEGER expense_id FK "CASCADE"
        INTEGER user_id FK "RESTRICT"
        INTEGER share_paise "CHECK >=0, <=1e15"
        INTEGER percent_bp "NULL or 1-10000"
    }
    SETTLEMENTS {
        INTEGER id PK
        INTEGER group_id FK "CASCADE"
        INTEGER from_user_id FK "debtor, RESTRICT"
        INTEGER to_user_id FK "creditor, RESTRICT"
        INTEGER amount_paise "CHECK >0, <=1e15"
        TEXT note "NULL or <=200"
        TEXT settled_at
        INTEGER created_by FK
    }
```

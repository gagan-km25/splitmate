-- SplitMate schema. Money is stored exclusively as INTEGER paise.
-- There must be no REAL / FLOAT / NUMERIC columns anywhere.

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT    NOT NULL UNIQUE,
  name          TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  password_hash TEXT    NOT NULL CHECK (length(password_hash) >= 20),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS groups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description TEXT    CHECK (description IS NULL OR length(description) <= 280),
  currency    TEXT    NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  created_by  INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id  INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  role      TEXT    NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  joined_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS expenses (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id     INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  paid_by      INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_by   INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  description  TEXT    NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  category     TEXT    NOT NULL DEFAULT 'Other' CHECK (length(category) BETWEEN 1 AND 40),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0 AND amount_paise <= 1000000000000000),
  expense_date TEXT    NOT NULL CHECK (expense_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  split_type   TEXT    NOT NULL DEFAULT 'equal' CHECK (split_type IN ('equal', 'exact', 'percent')),
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS expense_splits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id  INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  share_paise INTEGER NOT NULL CHECK (share_paise >= 0 AND share_paise <= 1000000000000000),
  percent_bp  INTEGER CHECK (percent_bp IS NULL OR (percent_bp >= 1 AND percent_bp <= 10000)),
  UNIQUE (expense_id, user_id)
);

CREATE TABLE IF NOT EXISTS settlements (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id     INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  to_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0 AND amount_paise <= 1000000000000000),
  note         TEXT    CHECK (note IS NULL OR length(note) <= 200),
  settled_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by   INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  CHECK (from_user_id <> to_user_id)
);

-- Password reset flow: only SHA-256 hex digests of raw tokens are stored.
-- used_at IS NULL means unclaimed; a token is single-use and expires.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT    NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  expires_at TEXT    NOT NULL,
  used_at    TEXT,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_expenses_group_date     ON expenses(group_id, expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_group_category ON expenses(group_id, category);
CREATE INDEX IF NOT EXISTS idx_expenses_paid_by        ON expenses(paid_by);
CREATE INDEX IF NOT EXISTS idx_splits_expense          ON expense_splits(expense_id);
CREATE INDEX IF NOT EXISTS idx_splits_user             ON expense_splits(user_id);
CREATE INDEX IF NOT EXISTS idx_members_user            ON group_members(user_id);
CREATE INDEX IF NOT EXISTS idx_settlements_group       ON settlements(group_id, settled_at DESC);
CREATE INDEX IF NOT EXISTS idx_reset_tokens_user       ON password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_reset_tokens_expires    ON password_reset_tokens(expires_at);

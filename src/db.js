const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- A note set is the catalogue item: the unit that gets checked out.
-- "copies" is how many friends may borrow it at the same time.
CREATE TABLE IF NOT EXISTS note_sets (
  id          INTEGER PRIMARY KEY,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  course      TEXT NOT NULL,
  topic       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  copies      INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 1),
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sets_course_topic ON note_sets(course, topic);

CREATE TABLE IF NOT EXISTS notes (
  id         INTEGER PRIMARY KEY,
  set_id     INTEGER NOT NULL REFERENCES note_sets(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- status: active | returned | expired
CREATE TABLE IF NOT EXISTS loans (
  id             INTEGER PRIMARY KEY,
  set_id         INTEGER NOT NULL REFERENCES note_sets(id) ON DELETE CASCADE,
  borrower_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checked_out_at INTEGER NOT NULL,
  due_at         INTEGER NOT NULL,
  renewals       INTEGER NOT NULL DEFAULT 0,
  ended_at       INTEGER,
  status         TEXT NOT NULL DEFAULT 'active'
);
CREATE INDEX IF NOT EXISTS idx_loans_active ON loans(status, due_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_loan
  ON loans(set_id, borrower_id) WHERE status = 'active';

-- status: waiting | ready | fulfilled | cancelled | lapsed
-- "ready" means a copy is reserved for this person until pickup_by.
CREATE TABLE IF NOT EXISTS holds (
  id         INTEGER PRIMARY KEY,
  set_id     INTEGER NOT NULL REFERENCES note_sets(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  placed_at  INTEGER NOT NULL,
  ready_at   INTEGER,
  pickup_by  INTEGER,
  ended_at   INTEGER,
  status     TEXT NOT NULL DEFAULT 'waiting'
);
CREATE INDEX IF NOT EXISTS idx_holds_queue ON holds(set_id, status, placed_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_hold
  ON holds(set_id, user_id) WHERE status IN ('waiting', 'ready');

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  set_id     INTEGER REFERENCES note_sets(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read_at);
`;

function open(path) {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

module.exports = { open };

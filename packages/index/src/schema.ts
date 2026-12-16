// The derived SQLite index schema for the vault notes and records of packages/schema. A rebuild empties every table and
// fills it again from the vault.
// 3: calendar dates in occurred_on and core-validated note reads.
// 4: one table fewer, and a version change drops every table the old index holds.
export const SCHEMA_VERSION = '4';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS notes (
  path TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
  status TEXT, org TEXT, date TEXT, front JSON NOT NULL,
  mtime INTEGER NOT NULL, hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS aliases (alias TEXT NOT NULL, path TEXT NOT NULL REFERENCES notes(path) ON DELETE CASCADE,
  PRIMARY KEY (alias, path));

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  note TEXT NOT NULL REFERENCES notes(path) ON DELETE CASCADE,
  heading TEXT NOT NULL, line INTEGER NOT NULL, text TEXT NOT NULL,
  state TEXT,
  occurred_on TEXT, due TEXT, completed_on TEXT, recorded_at TEXT,
  valid_from TEXT, valid_to TEXT,
  fields JSON NOT NULL,
  source TEXT, author TEXT
);
CREATE INDEX IF NOT EXISTS items_kind_state ON items(kind, state);
CREATE INDEX IF NOT EXISTS items_dates ON items(occurred_on, due);
CREATE INDEX IF NOT EXISTS items_note ON items(note);

CREATE TABLE IF NOT EXISTS links (
  src TEXT NOT NULL, dst TEXT NOT NULL, rel TEXT NOT NULL,
  PRIMARY KEY (src, dst, rel)
);
CREATE INDEX IF NOT EXISTS links_dst ON links(dst, rel);

CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(id UNINDEXED, kind UNINDEXED, note UNINDEXED, text,
  tokenize = 'unicode61 remove_diacritics 2');

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

// The tables a rebuild empties, children before the notes they reference.
export const TABLES = ['links', 'fts', 'aliases', 'items', 'notes', 'meta'] as const;

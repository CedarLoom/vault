// The derived SQLite index of the vault's line records and note bodies, for search. A rebuild empties every table and
// fills it again from the vault.
// 6: notes_fts holds each note's body; a version change drops every table the old index holds.
export const SCHEMA_VERSION = '6';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS notes (path TEXT PRIMARY KEY, mtime INTEGER NOT NULL, hash TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  note TEXT NOT NULL REFERENCES notes(path) ON DELETE CASCADE,
  heading TEXT NOT NULL, line INTEGER NOT NULL, text TEXT NOT NULL,
  state TEXT, occurred_on TEXT
);
CREATE INDEX IF NOT EXISTS items_note ON items(note);

CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(id UNINDEXED, kind UNINDEXED, note UNINDEXED, text,
  tokenize = 'unicode61 remove_diacritics 2');

-- A note's text without its front matter, under the rowid of its notes row (https://www.sqlite.org/fts5.html).
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(path UNINDEXED, body, tokenize = 'unicode61 remove_diacritics 2');

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

// The tables a rebuild empties, children before the notes they reference.
export const TABLES = ['fts', 'items', 'notes_fts', 'notes', 'meta'] as const;

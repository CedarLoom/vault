// The index of a vault's line records and note bodies, for search: an incremental sync of the notes whose hash changed. It reads the vault
// and writes only index.sqlite (with its -wal and -shm files) in the config folder. An incremental update gives the rows
// a rebuild would give.
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import {
  ConflictError, type Item, loadSchema, normalized, notePaths, parse, read, records, type Schema, type Snapshot,
  type VaultRules,
} from '../core/index.ts';
import { SCHEMA, SCHEMA_VERSION, TABLES } from './schema.ts';

type NoteRow = { path: string; mtime: number; hash: string };
type ItemRow = {
  id: string; kind: string; note: string; heading: string; line: number; text: string; state: string | null;
  occurred_on: string | null;
};

const leadingDate = /^(\d{4}-\d{2}-\d{2})(?!\d)/;

const sha = (algorithm: string, data: string) => createHash(algorithm).update(data).digest('hex');
const realDate = (date: string) => !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
  new Date(`${date}T00:00:00Z`).toISOString().startsWith(date);
function calendarDate(value: string | undefined) {
  const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value ?? '');
  if (!parts || parts[1] === undefined || parts[2] === undefined || parts[3] === undefined) return null;
  const [, year, month, day] = parts;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return realDate(date) ? date : null;
}
// Path order: the code unit order of notePaths.
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const mtime = ({ stat }: Snapshot) => Number(stat.mtimeNs / 1_000_000n);

// A note as read: its row, its body without front matter and its records before their ids.
type Read = { note: NoteRow; body: string; items: Item[] };
type Skipped = { note: string; reason: string };

function readable(vault: string, path: string, skipped?: Skipped[]) {
  try {
    return read(vault, path);
  } catch (error) {
    if (error instanceof ConflictError || (error as NodeJS.ErrnoException).code !== undefined) throw error;
    skipped?.push({ note: path, reason: (error as Error).message });
    return undefined;
  }
}

// A record of the note at `path` as an index row.
function itemRow(id: string, path: string, { kind, heading, line, parts, record }: Item): ItemRow {
  if (parts === undefined) {
    return { id, kind, note: path, heading, line, text: `${record.time} ${record.title}`, state: null, occurred_on: calendarDate(record.date) };
  }
  const { fields } = parts;
  const text = parts.text.trim();
  const state = parts.checkbox === undefined ? fields.status?.at(-1) ?? null : record.state ?? null;
  return {
    id, kind, note: path, heading, line, text, state,
    occurred_on: calendarDate(leadingDate.exec(text)?.[1]) ?? calendarDate(fields.due?.[0]) ??
      calendarDate(fields.completion?.[0]),
  };
}

// First use of a block id keeps it. For provisional ids, count earlier records of this note with the same normalized text.
function* identified(path: string, items: Item[], held: (block: string) => boolean) {
  const seen = new Map<string, number>();
  for (const item of items) {
    const { parts, record } = item;
    const key = parts === undefined ? `${record.time} ${record.title}`.replace(/\s+/g, ' ').trim() : normalized(parts);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const block = record.id;
    const id = block !== undefined && !held(block) ? block : `h:${sha('sha1', `${path}\0${key}\0${n}`)}`;
    yield { id, item };
  }
}

// Resolves the ids search assigns against the current vault without opening the index.
export function findIndexedItem(vault: string, id: string) {
  const schema = loadSchema(vault);
  const skipped: Skipped[] = [];
  const taken = new Set<string>();
  let found: { note: string; line: number; text: string; record: Item['record'] } | undefined;
  for (const note of notePaths(vault)) {
    const snapshot = readable(vault, note, skipped);
    if (!snapshot || found) continue;
    const items = records(schema, parse(snapshot.text), note);
    for (const entry of identified(note, items, (block) => taken.has(block))) {
      if (entry.id === id) {
        const { line, record } = entry.item;
        found = { note, line, text: snapshot.text.split(/\r?\n/)[line - 1] ?? '', record };
        break;
      }
      taken.add(entry.id);
    }
  }
  return { found, skipped };
}

function readNote(schema: Schema, snapshot: Snapshot): Read {
  const { path, text } = snapshot;
  const note = parse(text);
  // Front matter that never closes takes the whole note: its text is then all body, as no properties are read.
  const front = (note.front?.lines ?? []).join('');
  const body = front.length === text.length ? text : text.slice(front.length);
  return { note: { path, mtime: mtime(snapshot), hash: sha('sha256', text) }, body, items: records(schema, note, path) };
}

// Indexes the notes at `paths` as they are now, each read from `cache`, else from the vault when `listed` names it a
// note, else gone, and the notes whose rows depend on theirs:
// - a later note whose block id a changed note now holds, as the first note in path order keeps it;
// - a note with a copy of a block id that a changed note no longer holds, as the first copy gets it.
function update(db: DatabaseSync, vault: string, schema: Schema, paths: string[], listed: (path: string) => boolean,
  cache = new Map<string, Snapshot>()) {
  const statements = new Map<string, StatementSync>();
  const sql = (text: string) => {
    let stmt = statements.get(text);
    if (stmt === undefined) {
      stmt = db.prepare(text);
      statements.set(text, stmt);
    }
    return stmt;
  };
  const all = <T>(text: string, ...params: SQLInputValue[]) => sql(text).all(...params) as T[];
  const work = new Map<string, Read | null>();
  const queue = [...paths];
  const vanished = new Set<string>();
  while (queue.length > 0) {
    for (let path; (path = queue.pop()) !== undefined;) {
      if (work.has(path)) continue;
      const snapshot = cache.get(path) ?? (listed(path) ? readable(vault, path) : undefined);
      const read = snapshot === undefined ? null : readNote(schema, snapshot);
      work.set(path, read);
      const blocks = new Set(read?.items.flatMap(({ record }) => record.id ?? []));
      for (const block of blocks) {
        const owner = all<{ note: string }>('SELECT note FROM items WHERE id = ?', block)[0]?.note;
        if (owner !== undefined && owner > path) queue.push(owner);
      }
      for (const { id } of all<{ id: string }>('SELECT id FROM items WHERE note = ?', path)) {
        if (!id.startsWith('h:') && !blocks.has(id)) vanished.add(id);
      }
    }
    if (vanished.size > 0) {
      // A block id as a whole token, so ^t1 finds no ^t10.
      const ids = new RegExp(`\\^(?:${[...vanished].join('|')})(?![A-Za-z0-9-])`);
      for (const path of notePaths(vault).filter((path) => !work.has(path))) {
        const snapshot = cache.get(path) ?? readable(vault, path);
        if (snapshot && ids.test(snapshot.text)) {
          cache.set(path, snapshot);
          queue.push(path);
        }
      }
      vanished.clear();
    }
  }

  for (const path of work.keys()) {
    // An fts row has the rowid of its item, as its note column has no index.
    sql('DELETE FROM fts WHERE rowid IN (SELECT rowid FROM items WHERE note = ?)').run(path);
    sql('DELETE FROM items WHERE note = ?').run(path);
    // A notes_fts row has the rowid of its notes row.
    sql('DELETE FROM notes_fts WHERE rowid IN (SELECT rowid FROM notes WHERE path = ?)').run(path);
    sql('DELETE FROM notes WHERE path = ?').run(path);
  }
  // A block id copied into a second line keeps the first line in path order; the copy gets a provisional id.
  const taken = new Set<string>();
  const held = (block: string) => taken.has(block) || all('SELECT 1 FROM items WHERE id = ?', block).length > 0;
  for (const [path, read] of [...work].sort(([a], [b]) => byPath(a, b))) {
    if (read === null) continue;
    const { lastInsertRowid: note } = sql('INSERT INTO notes VALUES (?, ?, ?)').run(read.note.path, read.note.mtime, read.note.hash);
    sql('INSERT INTO notes_fts (rowid, path, body) VALUES (?, ?, ?)').run(note, read.note.path, read.body);
    for (const { id, item } of identified(path, read.items, held)) {
      const row = itemRow(id, path, item);
      taken.add(id);
      const { lastInsertRowid } = sql('INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(row.id, row.kind, row.note, row.heading, row.line, row.text, row.state, row.occurred_on);
      sql('INSERT INTO fts (rowid, id, kind, note, text) VALUES (?, ?, ?, ?, ?)')
        .run(lastInsertRowid, row.id, row.kind, row.note, row.text);
    }
  }
}

// Empties the index and fills it from the vault, by the vault's schema, whose hash it keeps.
function fill(db: DatabaseSync, vault: string, schema: VaultRules) {
  for (const table of TABLES) db.exec(`DELETE FROM ${table}`);
  const paths = notePaths(vault);
  const listed = new Set(paths);
  update(db, vault, schema, paths, (path) => listed.has(path));
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('schema_version', SCHEMA_VERSION);
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('vault_schema', schema.hash);
}

// Runs `change` on the index in `home`/index.sqlite in one transaction, by the vault's schema.json, so a reader sees
// the old or the new index and never a part. An index of another schema version or of another schema.json, or none
// yet, is filled from the vault instead.
function transact(vault: string, home: string, change: (db: DatabaseSync, schema: VaultRules) => void) {
  // The native real paths, in the case stored on disk, so ~/Brain on a case-insensitive volume is still the vault ~/brain.
  const up = relative(realpathSync.native(vault), realpathSync.native(home));
  if (up.split(sep)[0] !== '..' && !isAbsolute(up)) {
    throw new Error(`the config folder ${home} lies in the vault; the index is written outside the vault only`);
  }
  const file = join(home, 'index.sqlite');
  // A symbolic link there could point into the vault, and SQLite and chmod follow it.
  for (const path of [file, `${file}-wal`, `${file}-shm`]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`${path} is a symbolic link; the index is written to regular files outside the vault only`);
    }
  }
  const schema = loadSchema(vault);
  // The index holds the text of the user's notes: only its owner reads it. SQLite gives its -wal and -shm files the
  // mode of the database file.
  closeSync(openSync(file, 'a', 0o600));
  chmodSync(file, 0o600);
  // A reader or another writer may hold the lock for a moment.
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec('BEGIN IMMEDIATE');
    try {
      const hasMeta = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'").get();
      const meta = (key: string) => hasMeta && db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value;
      if (meta('schema_version') === SCHEMA_VERSION && meta('vault_schema') === schema.hash) change(db, schema);
      else {
        // Every table the file holds goes, those of older versions too; dropping a virtual table drops its shadow tables.
        // notes goes last, so the tables that reference it are gone before its rows would cascade into them.
        const tables = db.prepare(`SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual')
          AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name = 'notes'`).all() as { name: string }[];
        for (const { name } of tables) db.exec(`DROP TABLE IF EXISTS "${name.replaceAll('"', '""')}"`);
        db.exec(SCHEMA);
        fill(db, vault, schema);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

// Updates the index to the vault: the rows of each note whose hash changed, which is new or which is gone, and of the
// notes that depend on them. A note whose hash is unchanged keeps its rows and gets its new mtime.
export function sync(vault: string, home: string) {
  transact(vault, home, (db, schema) => {
    const paths = notePaths(vault);
    const listed = new Set<string>();
    const stored = new Map((db.prepare('SELECT path, hash, mtime FROM notes').all() as { path: string; hash: string; mtime: number }[])
      .map((row) => [row.path, row]));
    const cache = new Map<string, Snapshot>();
    const touch = db.prepare('UPDATE notes SET mtime = ? WHERE path = ?');
    for (const path of paths) {
      const snapshot = readable(vault, path);
      if (!snapshot) continue;
      listed.add(path);
      const row = stored.get(path);
      if (row?.hash !== sha('sha256', snapshot.text)) cache.set(path, snapshot);
      else {
        const now = mtime(snapshot);
        if (now !== row.mtime) touch.run(now, path);
      }
    }
    const gone = [...stored.keys()].filter((path) => !listed.has(path));
    update(db, vault, schema, [...cache.keys(), ...gone], (path) => listed.has(path), cache);
  });
}

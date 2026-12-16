// The index of a vault by templates/core.md and packages/schema: a full rebuild, an incremental sync of the notes whose hash
// changed, and the update for a core write event. Each reads the vault and writes only index.sqlite (with its -wal and
// -shm files) in the config folder. An incremental update gives the rows a rebuild would give.
import { createHash } from 'node:crypto';
import {
  chmodSync, closeSync, lstatSync, openSync, readdirSync, realpathSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import {
  ConflictError, type Item, loadSchema, normalized, noteKind, notePaths, parse, read, records, type Schema, type Snapshot,
  unfenced, type VaultEvent, type VaultRules,
} from '@vault/core';
import { SCHEMA, SCHEMA_VERSION, TABLES } from './schema.ts';

type Fields = Record<string, string[]>;
type NoteRow = {
  path: string; kind: string; name: string; front: Record<string, unknown>; lines: string[]; mtime: number; hash: string;
};
type ItemRow = {
  id: string; kind: string; note: string; heading: string; line: number; text: string; state: string | null;
  occurred_on: string | null; recorded_at: string | null; fields: Fields; json: string; source: string | null;
  author: string | null;
};

const isoDate = /\d{4}-\d{2}-\d{2}/;
const leadingDate = /^(\d{4}-\d{2}-\d{2})(?!\d)/;
const wikilink = /\[\[([^[\]]+)\]\]/g;

const sha = (algorithm: string, data: string) => createHash(algorithm).update(data).digest('hex');
const strings = (value: unknown) =>
  (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');
const text = (value: unknown) => (typeof value === 'string' ? value : null);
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

// A note as read: its row and its records before their ids.
type Read = { note: NoteRow; items: Item[] };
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
  const json = JSON.stringify(record.fields ?? {});
  if (parts === undefined) {
    return {
      id, kind, note: path, heading, line, text: `${record.time} ${record.title}`, state: null,
      occurred_on: calendarDate(record.date), recorded_at: null, fields: Object.create(null), json, source: null, author: null,
    };
  }
  const { fields, source } = parts;
  const text = parts.text.trim();
  const state = parts.checkbox === undefined ? fields.status?.at(-1) ?? null : record.state ?? null;
  return {
    id, kind, note: path, heading, line, text, state,
    occurred_on: calendarDate(leadingDate.exec(text)?.[1]) ?? calendarDate(fields.due?.[0]) ??
      calendarDate(fields.completion?.[0]),
    recorded_at: source?.match(isoDate)?.[0] ?? null,
    fields, json, source: source ?? null, author: parts.author,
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
  // A byte order mark counts only at the start of the file, so a later line that starts with one opens no fence.
  const source = text.replace(/^\uFEFF/, '');
  const parsed = parse(text);
  const front = parsed.front && 'data' in parsed.front ? parsed.front.data : {};
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const note = {
    path, kind: noteKind(path), name: path.slice(path.lastIndexOf('/') + 1, -'.md'.length), front,
    lines: lines.slice(parsed.front?.lines.length ?? 0), mtime: mtime(snapshot),
    hash: sha('sha256', text),
  };
  return { note, items: records(schema, parsed, path) };
}

// Whether notePaths lists the path: a Markdown file outside inbox/ and archive/, without a hidden part, a symbolic
// link on its way or a part in another case than on disk.
function isNote(vault: string, path: string) {
  const parts = path.split('/');
  if (!path.endsWith('.md') || parts.some((part) => part === '' || part.startsWith('.')) ||
    (parts.length > 1 && (parts[0] === 'inbox' || parts[0] === 'archive'))) return false;
  return parts.every((part, i) => {
    const entry = readdirSync(join(vault, ...parts.slice(0, i)), { withFileTypes: true }).find((e) => e.name === part);
    return i < parts.length - 1 ? entry?.isDirectory() : entry?.isFile();
  });
}

// The vault path of the note as the disk spells it: the gateway takes a path in another case on a case-insensitive
// volume and names it so in its event. A path outside the vault starts with `..`, which isNote refuses; a path that
// is gone stays as given.
function onDisk(vault: string, path: string) {
  try {
    return relative(realpathSync.native(vault), realpathSync.native(join(vault, path))).split(sep).join('/');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path;
    throw error;
  }
}

// The lookup key of a link target, a name or an alias, without case as Obsidian compares them.
const key = (target: string) => target.trim().replace(/\.md$/i, '').toLowerCase();
// The keys a note is found by, each after the number of its map: its path, its name and its aliases.
const noteKeys = (path: string, name: string, aliases: string[]) => [
  `0:${path.slice(0, -'.md'.length).toLowerCase()}`, `1:${name.toLowerCase()}`,
  ...aliases.map((alias) => `2:${alias.toLowerCase()}`),
];

// The note paths of the index by key, and their kinds. A path wins over a name and a name over an alias; among equals
// the first note in path order.
export function resolver(db: DatabaseSync) {
  const notes = (db.prepare('SELECT path, kind, name FROM notes').all() as { path: string; kind: string; name: string }[])
    .sort((a, b) => byPath(a.path, b.path));
  const aliases = new Map<string, string[]>();
  for (const { alias, path } of db.prepare('SELECT alias, path FROM aliases').all() as { alias: string; path: string }[]) {
    aliases.set(path, [...aliases.get(path) ?? [], alias]);
  }
  const maps: [Map<string, string>, Map<string, string>, Map<string, string>] = [
    new Map<string, string>(), new Map<string, string>(), new Map<string, string>(),
  ];
  for (const { path, name } of notes) {
    for (const tagged of noteKeys(path, name, aliases.get(path) ?? [])) {
      const map = maps[Number(tagged[0])];
      if (map !== undefined && !map.has(tagged.slice(2))) map.set(tagged.slice(2), path);
    }
  }
  const find = (k: string) => maps[0].get(k) ?? maps[1].get(k) ?? maps[2].get(k);
  return { find, resolve: (target: string) => find(key(target)), kinds: new Map(notes.map((n) => [n.path, n.kind])) };
}

// Vault links by templates/core.md and packages/schema. A target that matches no note stays as written: a person, org or
// criterion without a note is a name. A block reference, `[[note#^id]]`, points at the id; a claim's `src` at
// `<note>#<source id>`.
function links({ resolve, kinds }: ReturnType<typeof resolver>, notes: NoteRow[], rows: ItemRow[]) {
  const out: [string, string, string][] = [];
  const node = (value: string) => {
    const link = /^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/.exec(value.trim())?.[1];
    const name = link !== undefined ? link.trim() : value.trim();
    return resolve(name) ?? name;
  };
  const wikilinks = (src: string, from: string, text: string) => {
    for (const [, inner] of text.matchAll(wikilink)) {
      if (inner === undefined) continue;
      const [file = '', sub] = (inner.split('|')[0] ?? '').split('#');
      const dst = sub?.startsWith('^') ? sub.slice(1) : file.trim() === '' ? from : node(file);
      out.push([src, dst, 'links_to']);
      if (src !== from && kinds.get(dst) === 'person') out.push([src, dst, 'involves']);
    }
  };
  for (const note of notes) {
    const { path, front } = note;
    for (const person of strings(front.people)) out.push([path, node(person), 'involves']);
    const org = text(front.org);
    if (org !== null && note.kind === 'person') out.push([path, node(org), 'member_of']);
    if (org !== null && note.kind === 'project') out.push([path, node(org), 'for_org']);
    for (const goal of strings(front.goals)) out.push([path, goal, 'advances']);
    for (const target of strings(front.merged_into)) out.push([path, node(target), 'merged_into']);
    wikilinks(path, path, unfenced(note.lines).join(''));
  }
  for (const row of rows) {
    const { id, fields } = row;
    out.push([id, row.note, 'belongs_to']);
    wikilinks(id, row.note, row.text);
    for (const key of ['owe', 'wait', 'seen']) for (const person of fields[key] ?? []) out.push([id, node(person), 'involves']);
    for (const criterion of fields.criterion ?? []) out.push([id, criterion, 'evidences']);
    for (const goal of fields.goal ?? []) out.push([id, goal, 'advances']);
    for (const decision of fields.supersedes ?? []) out.push([id, decision, 'supersedes']);
    for (const src of fields.src ?? []) out.push([id, `${row.note}#${src}`, 'cites']);
    if (row.source !== null) out.push([id, row.source, 'derived_from']);
  }
  return out;
}

// The validity window that a row holds alone: a task or commitment from its created date
// to its completion or cancellation, a decision from its date. A decision's end, the date of the first decision that
// supersedes it, is set by `ends` from the links.
function validity(row: ItemRow): [string | null, string | null] {
  if (row.kind === 'task' || row.kind === 'commitment') {
    return [row.fields.created?.[0] ?? row.recorded_at, row.fields.completion?.[0] ?? row.fields.cancelled?.[0] ?? null];
  }
  if (row.kind === 'decision') return [row.occurred_on ?? row.recorded_at, null];
  return [null, null];
}

// Indexes the notes at `paths` as they are now, each read from `cache`, else from the vault when `listed` names it a
// note, else gone, and the notes whose rows depend on theirs:
// - a note with a link whose target key a changed note gains or loses, as a path, a name or an alias;
// - a later note whose block id a changed note now holds, as the first note in path order keeps it;
// - a note with a copy of a block id that a changed note no longer holds, as the first copy gets it.
// The decisions that a changed row supersedes, or did, get their end again.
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
  const before = resolver(db);
  let unresolved: Map<string, string[]> | undefined;
  // The link targets that match no note, by key.
  const named = (k: string) => {
    unresolved ??= Map.groupBy(all<{ dst: string }>('SELECT DISTINCT dst FROM links').map((row) => row.dst)
      .filter((dst) => before.find(key(dst)) === undefined), key);
    return unresolved.get(k) ?? [];
  };
  const work = new Map<string, Read | null>();
  const queue = [...paths];
  const vanished = new Set<string>();
  while (queue.length > 0) {
    for (let path; (path = queue.pop()) !== undefined;) {
      if (work.has(path)) continue;
      const snapshot = cache.get(path) ?? (listed(path) ? readable(vault, path) : undefined);
      const read = snapshot === undefined ? null : readNote(schema, snapshot);
      work.set(path, read);
      const name = all<{ name: string }>('SELECT name FROM notes WHERE path = ?', path)[0]?.name;
      const old = name === undefined ? [] :
        noteKeys(path, name, all<{ alias: string }>('SELECT alias FROM aliases WHERE path = ?', path).map((row) => row.alias));
      const now = read ? noteKeys(path, read.note.name, strings(read.note.front.aliases)) : [];
      const changed = new Set([...old.filter((k) => !now.includes(k)), ...now.filter((k) => !old.includes(k))]);
      for (const k of new Set([...changed].map((tagged) => tagged.slice(2)))) {
        const target = before.find(k);
        for (const dst of target === undefined ? named(k) : [target]) {
          for (const { src } of all<{ src: string }>("SELECT DISTINCT src FROM links WHERE dst = ? AND rel <> 'belongs_to'", dst)) {
            queue.push(all<{ note: string }>('SELECT note FROM items WHERE id = ?', src)[0]?.note ?? src);
          }
        }
      }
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

  // The decisions whose end may change: those a removed or added row supersedes, and the added ones.
  const ends = new Set<string>();
  for (const path of work.keys()) {
    const items = 'SELECT id FROM items WHERE note = ?';
    for (const { dst } of all<{ dst: string }>(`SELECT dst FROM links WHERE rel = 'supersedes' AND src IN (${items})`, path)) ends.add(dst);
    sql(`DELETE FROM links WHERE src IN (${items})`).run(path);
    sql('DELETE FROM links WHERE src = ?').run(path);
    // An fts row has the rowid of its item, as its note column has no index.
    sql(`DELETE FROM fts WHERE rowid IN (SELECT rowid FROM items WHERE note = ?)`).run(path);
    sql('DELETE FROM aliases WHERE path = ?').run(path);
    sql('DELETE FROM items WHERE note = ?').run(path);
    sql('DELETE FROM notes WHERE path = ?').run(path);
  }
  const notes: NoteRow[] = [];
  const rows: ItemRow[] = [];
  // A block id copied into a second line keeps the first line in path order; the copy gets a provisional id.
  const taken = new Set<string>();
  const held = (block: string) => taken.has(block) || all('SELECT 1 FROM items WHERE id = ?', block).length > 0;
  for (const [path, read] of [...work].sort(([a], [b]) => byPath(a, b))) {
    if (read === null) continue;
    notes.push(read.note);
    for (const { id, item } of identified(path, read.items, held)) {
      const row = itemRow(id, path, item);
      taken.add(id);
      rows.push(row);
      if (row.kind === 'decision') ends.add(id);
      for (const decision of row.fields.supersedes ?? []) ends.add(decision);
    }
  }
  const insert = (table: string, values: SQLInputValue[], verb = 'INSERT') =>
    sql(`${verb} INTO ${table} VALUES (${values.map(() => '?').join(', ')})`).run(...values);
  for (const note of notes) {
    const { front } = note;
    insert('notes', [note.path, note.kind, note.name, text(front.status), text(front.org), text(front.date),
      JSON.stringify(front), note.mtime, note.hash]);
    for (const alias of strings(front.aliases)) insert('aliases', [alias, note.path], 'INSERT OR IGNORE');
  }
  for (const row of rows) {
    const [from, to] = validity(row);
    const { lastInsertRowid } = insert('items', [row.id, row.kind, row.note, row.heading, row.line, row.text, row.state,
      row.occurred_on, row.fields.due?.[0] ?? null, row.fields.completion?.[0] ?? null, row.recorded_at, from, to,
      row.json, row.source, row.author]);
    sql('INSERT INTO fts (rowid, id, kind, note, text) VALUES (?, ?, ?, ?, ?)')
      .run(lastInsertRowid, row.id, row.kind, row.note, row.text);
  }
  for (const link of links(resolver(db), notes, rows)) insert('links', link, 'INSERT OR IGNORE');
  const end = sql(`UPDATE items SET valid_to = (SELECT min(coalesce(i.occurred_on, i.recorded_at)) FROM links l
    JOIN items i ON i.id = l.src WHERE l.dst = items.id AND l.rel = 'supersedes') WHERE id = ? AND kind = 'decision'`);
  for (const id of ends) end.run(id);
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

// Empties the index in `home`/index.sqlite and fills it from the vault.
export function rebuild(vault: string, home: string) {
  transact(vault, home, (db, schema) => fill(db, vault, schema));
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

// Applies a core write event to the index: the rows of the note it names, and of the notes that depend on them, as the
// note is now. No other note is read unless a block id left the note, when the notes holding a copy of it are found.
// A `rule.blocked` event changes nothing: its batch wrote nothing to the vault, nor does a `sync.failed` event, whose
// batch's writes have their own events. A `person.forgotten` event names no note,
// so the whole index is synced, and no row keeps the forgotten text.
export function apply(vault: string, home: string, event: VaultEvent) {
  if (event.type === 'rule.blocked' || event.type === 'sync.failed') return;
  if (event.type === 'person.forgotten') return sync(vault, home);
  transact(vault, home, (db, schema) => update(db, vault, schema, [onDisk(vault, event.note)], (path) => isNote(vault, path)));
}

import {
  cpSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { withSchema } from '../core/shipped.ts';
import { sync } from '../../src/index/index.ts';

const golden = fileURLToPath(new URL('../golden/', import.meta.url));

// A scratch folder per test for the config folder and any vault: no test reaches the real config or vault.
const scratch: string[] = [];
const open: DatabaseSync[] = [];
afterEach(() => {
  open.splice(0).forEach((db) => db.isOpen && db.close());
  scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'index-'));
  scratch.push(dir);
  return dir;
}

function vault(files: Record<string, string>) {
  const dir = folder();
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  withSchema(dir);
  return dir;
}

// A scratch copy of a golden vault with the plugin's schema.json, as setup gives a vault.
function copy(source: string) {
  const dir = folder();
  cpSync(source, dir, { recursive: true });
  withSchema(dir);
  return dir;
}

// Opens the index of a config folder read-only.
function read(home: string) {
  const db = new DatabaseSync(join(home, 'index.sqlite'), { readOnly: true });
  open.push(db);
  return db;
}

// Rebuilds the vault into a fresh config folder and opens the index.
function build(source: string) {
  const home = folder();
  sync(source, home);
  return read(home);
}

const rows = (db: DatabaseSync, sql: string, ...params: string[]) => db.prepare(sql).all(...params).map((row) => ({ ...row }));
const counts = (db: DatabaseSync, table: string) =>
  Object.fromEntries(db.prepare(`SELECT kind, count(*) AS n FROM ${table} GROUP BY kind`).all().map((r) => [r.kind, r.n]));

test('sync refills an older index whose items table has no state column', () => {
  const source = vault({ 'projects/a.md': '## Tasks\n\n- [ ] Order boxes ^task-1\n' });
  const home = folder();
  const old = new DatabaseSync(join(home, 'index.sqlite'));
  old.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO meta VALUES ('schema_version', '1');
    CREATE TABLE items (id TEXT PRIMARY KEY, kind TEXT, text TEXT);
    INSERT INTO items VALUES ('stale', 'task', 'Old task')`);
  old.close();

  sync(source, home);
  const db = read(home);
  expect(rows(db, 'SELECT id, text, state FROM items')).toEqual([{ id: 'task-1', text: 'Order boxes', state: 'open' }]);
  expect(rows(db, "SELECT id FROM fts WHERE fts MATCH 'boxes'")).toEqual([{ id: 'task-1' }]);
});

test('derived tables: sync of an index of an older schema version drops every table it holds and indexes the notes', () => {
  const source = vault({ 'projects/a.md': '## Tasks\n\n- [ ] Order boxes ^task-1\n' });
  const home = folder();
  sync(source, home);
  const old = new DatabaseSync(join(home, 'index.sqlite'));
  old.exec(`UPDATE meta SET value = '3' WHERE key = 'schema_version';
    CREATE TABLE stale (name TEXT, note TEXT NOT NULL REFERENCES notes(path) ON DELETE CASCADE);
    INSERT INTO stale VALUES ('old row', 'projects/a.md')`);
  old.close();

  sync(source, home);
  const db = read(home);
  expect(rows(db, "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").map((row) => row.name)).toEqual([
    'fts', 'fts_config', 'fts_content', 'fts_data', 'fts_docsize', 'fts_idx', 'items', 'meta', 'notes',
    'notes_fts', 'notes_fts_config', 'notes_fts_content', 'notes_fts_data', 'notes_fts_docsize', 'notes_fts_idx',
  ]);
  expect(rows(db, 'SELECT id, text FROM items')).toEqual([{ id: 'task-1', text: 'Order boxes' }]);
  expect(rows(db, "SELECT value FROM meta WHERE key = 'schema_version'")).toEqual([{ value: '6' }]);
});

test.each(['invalid UTF-8', 'a second hard link'])('a first and a later sync skip a note with %s', (reason) => {
  const text = '## Tasks\n\n- [ ] Order boxes ^task-1\n';
  const source = vault({ 'projects/a.md': text });
  const home = folder();
  const note = join(source, 'projects/a.md');
  const paths = () => {
    const db = read(home);
    try { return rows(db, 'SELECT path FROM notes'); } finally { db.close(); }
  };
  sync(source, home);
  expect(paths()).toEqual([{ path: 'projects/a.md' }]);
  if (reason === 'invalid UTF-8') writeFileSync(note, Buffer.concat([Buffer.from(text), Buffer.from([0xff])]));
  else linkSync(note, join(home, 'linked.md'));

  sync(source, home);
  expect(paths()).toEqual([]);
  sync(source, home);
  expect(paths()).toEqual([]);
});

test.each([
  ['second-brain/ask/vault', 5, { achievement: 1, commitment: 3, decision: 2, log: 4, task: 2 }],
  ['second-brain/daily/vault', 4, { decision: 1, log: 3, task: 1 }],
  ['second-brain/ingest/vault', 2, { task: 2 }],
  ['log-vault/vault', 3, { achievement: 4 }],
])('a sync counts the notes and the items per kind of golden %s', (path, notes, items) => {
  const db = build(copy(join(golden, path)));
  expect(rows(db, 'SELECT count(*) AS n FROM notes')).toEqual([{ n: notes }]);
  expect(counts(db, 'items')).toEqual(items);
});

test('two fresh syncs give identical row dumps', () => {
  const ask = copy(join(golden, 'second-brain/ask/vault'));
  const dump = () => {
    const home = folder();
    sync(ask, home);
    const db = read(home);
    const tables = ['notes', 'items', 'fts', 'notes_fts', 'meta'];
    const all = Object.fromEntries(tables.map((table) => [table, rows(db, `SELECT * FROM ${table} ORDER BY rowid`)]));
    db.close();
    return all;
  };
  const first = dump();
  expect(first.items).toHaveLength(12);
  expect(dump()).toEqual(first);
});

test('a user line gets a provisional id that a tick keeps, and its twin another', () => {
  const note = (lines: string[]) => `# Demo\n\n## Tasks\n\n${lines.join('\n')}\n`;
  const source = vault({
    'projects/demo.md': note([
      '- [ ] Call the bank', '- [ ] Call the bank', '- [ ] Send the plan (source: chat 2026-12-01) \u{1F4C5} 2026-12-20',
    ]),
  });
  const ids = () => rows(build(source), 'SELECT id, line FROM items');
  const expected = [
    { id: 'h:3d46dab9e33a16c4c678dbe86a83fefaf55a61b9', line: 5 },
    { id: 'h:123281564fa73b35850f950631b0ffb0dfe6fe30', line: 6 },
    { id: 'h:6773765b2257e7704144958a581dbc87e83d2c56', line: 7 },
  ];
  expect(ids()).toEqual(expected);
  // Ticks in Obsidian with the Tasks plugin: in its emoji format, then in its Dataview format, which writes the done
  // date after the source and after an emoji due date.
  writeFileSync(join(source, 'projects/demo.md'), note([
    '- [x] Call the bank \u{2705} 2026-12-12', '- [x] Call the bank [completion:: 2026-12-12]',
    '- [x] Send the plan (source: chat 2026-12-01) \u{1F4C5} 2026-12-20 [completion:: 2026-12-12]',
  ]));
  expect(ids()).toEqual(expected);
});

test('a block id copied to a second line keeps the first line; the copy gets a provisional id', () => {
  const source = vault({
    'projects/a.md': '## Tasks\n\n- [ ] Pay the rent (source: chat) ^t1abc\n',
    'projects/b.md': '## Tasks\n\n- [ ] Pay the rent (source: chat) ^t1abc\n',
  });
  expect(rows(build(source), 'SELECT id, note FROM items')).toEqual([
    { id: 't1abc', note: 'projects/a.md' },
    { id: 'h:bd8117bd92aac5816fae0d5edd7c5ed5340dfc57', note: 'projects/b.md' },
  ]);
});

test('an fts5 match on the golden rebuild returns its one row', () => {
  const db = build(copy(join(golden, 'second-brain/ask/vault')));
  expect(rows(db, "SELECT id, kind, note, text FROM fts WHERE fts MATCH 'leipzig'")).toEqual([{
    id: 'h:f99119b186d463444b768848e2d6ffbf05a3fe66', kind: 'decision', note: 'projects/web-shop.md',
    text: '2026-11-27: Orders ship from the Leipzig warehouse.',
  }]);
});

test('the index is readable only by its owner', () => {
  const home = folder();
  sync(copy(join(golden, 'second-brain/ingest/vault')), home);
  expect(statSync(join(home, 'index.sqlite')).mode & 0o777).toBe(0o600);
});

test('list lines in a code fence are no records', () => {
  const source = vault({
    'projects/demo.md': '## Tasks\n\n```\n- [ ] An example task\n[[Sam Lee]]\n```\n- [ ] A real task\n',
    // A byte order mark before a fence on line 1.
    'projects/bom.md': '\uFEFF```\n[[Sam Lee]]\n```\n',
    // A byte order mark on a later line opens no fence.
    'projects/late.md': '## Tasks\n\n\uFEFF```\n- [ ] A task after a mark\n',
  });
  const db = build(source);
  expect(rows(db, 'SELECT text, line FROM items')).toEqual([
    { text: 'A real task', line: 7 }, { text: 'A task after a mark', line: 4 },
  ]);
});

test('a config folder in the vault gets no index', () => {
  const source = vault({ 'projects/cart.md': '' });
  const home = join(source, 'config');
  mkdirSync(home);
  expect(() => sync(source, home)).toThrow(/lies in the vault/);
  expect(readdirSync(home)).toEqual([]);
});

test.each(['index.sqlite', 'index.sqlite-wal', 'index.sqlite-shm'])('a symbolic link at %s gets no index', (name) => {
  const note = '# Cart\n';
  const source = vault({ 'projects/cart.md': note });
  const home = folder();
  symlinkSync(join(source, 'projects/cart.md'), join(home, name));
  const mode = statSync(join(source, 'projects/cart.md')).mode;
  expect(() => sync(source, home)).toThrow(/is a symbolic link/);
  expect(readdirSync(home)).toEqual([name]);
  expect(statSync(join(source, 'projects/cart.md')).mode).toBe(mode);
  expect(readFileSync(join(source, 'projects/cart.md'), 'utf8')).toBe(note);
});

// Every row of the index, in key order, so an incremental index and a rebuild compare by content.
function dump(db: DatabaseSync) {
  const order: Record<string, string> = {
    notes: 'path', items: 'id', fts: 'id', notes_fts: 'path', meta: 'key',
  };
  return Object.fromEntries(Object.entries(order).map(([table, by]) => [table, rows(db, `SELECT * FROM ${table} ORDER BY ${by}`)]));
}

test('one note changed: sync updates only its own rows', () => {
  const source = vault({
    'projects/a.md': '## Tasks\n\n- [ ] Pay the rent (source: chat) ^t1abc\n',
    'projects/b.md': '## Tasks\n\n- [ ] Call the bank (source: chat) ^t2abc\n',
  });
  const home = folder();
  sync(source, home);
  // A mark in b's row that only a rewrite of the row would remove.
  const db = new DatabaseSync(join(home, 'index.sqlite'));
  db.prepare("UPDATE items SET text = 'untouched' WHERE id = 't2abc'").run();
  db.close();
  writeFileSync(join(source, 'projects/a.md'), '## Tasks\n\n- [x] Pay the rent (source: chat) ^t1abc\n- [ ] Buy milk\n');
  sync(source, home);
  expect(rows(read(home), 'SELECT id, note, text, state FROM items ORDER BY line, note')).toEqual([
    { id: 't1abc', note: 'projects/a.md', text: 'Pay the rent', state: 'done' },
    { id: 't2abc', note: 'projects/b.md', text: 'untouched', state: 'open' },
    { id: 'h:55b62048584c4418fcafd9d02c60a950316417ea', note: 'projects/a.md', text: 'Buy milk', state: 'open' },
  ]);
});

test('a deleted note loses its rows', () => {
  const source = vault({
    'people/Sam Lee.md': '---\naliases: [Sam]\n---\n# Sam Lee\n\n## Log\n\n- 2026-12-01 Joined (source: chat) ^l1abc\n',
    'projects/shop.md': '# Shop\n\nWith [[Sam]].\n',
  });
  const home = folder();
  sync(source, home);
  rmSync(join(source, 'people/Sam Lee.md'));
  sync(source, home);
  const db = read(home);
  expect(rows(db, 'SELECT path FROM notes')).toEqual([{ path: 'projects/shop.md' }]);
  expect(rows(db, 'SELECT * FROM items')).toEqual([]);
  expect(rows(db, 'SELECT * FROM fts')).toEqual([]);
});

test('sync gives the rows of a rebuild after changes that reach unchanged notes', () => {
  const decision = (date: string, what: string, id: string, supersedes?: string) =>
    `- ${date}: ${what}${supersedes ? ` [supersedes:: ${supersedes}]` : ''} (source: chat) ^${id}\n`;
  const source = vault({
    'projects/a.md': '## Tasks\n\n- [ ] Pay the rent (source: chat) ^t1abc\n',
    'projects/b.md': '## Tasks\n\n- [ ] Pay the rent (source: chat) ^t1abc\n',
    'projects/c.md': `## Decisions\n\n${decision('2026-12-01', 'Ship by train', 'd2abc', 'd1abc')}`,
    'projects/d.md': '## Tasks\n\n- [ ] Order boxes (source: chat) ^t3abc\n',
    'projects/e.md': `## Decisions\n\n${decision('2026-11-15', 'Walk', 'd5abc', 'd6abc')}`,
    'projects/f.md': `## Decisions\n\n${decision('2026-11-10', 'Drive', 'd6abc')}`,
    'projects/g.md': `## Decisions\n\n${decision('2026-11-01', 'Ship by van', 'd1abc')}${
      decision('2026-11-02', 'Ship by bike', 'd4abc')}`,
    'projects/h.md': 'See [[Riya]] and [[Store]].\n',
    'projects/shop.md': '---\naliases: [Store]\n---\n# Shop\n',
  });
  const home = folder();
  sync(source, home);
  // Each change reaches a note that stays as it was: a drops the block id that b copied; c claims d's block id.
  writeFileSync(join(source, 'projects/a.md'), '## Tasks\n\n- [ ] Pay the rent today (source: chat)\n');
  writeFileSync(join(source, 'projects/c.md'), `## Tasks\n\n- [ ] Order boxes (source: chat) ^t3abc\n\n## Decisions\n\n${
    decision('2026-12-01', 'Ship by train', 'd2abc')}${decision('2026-12-02', 'Ship by ship', 'd3abc', 'd4abc')}`);
  writeFileSync(join(source, 'projects/f.md'), `## Decisions\n\n${decision('2026-11-10', 'Drive slowly', 'd6abc')}`);
  mkdirSync(join(source, 'people'));
  writeFileSync(join(source, 'people/Riya.md'), '# Riya\n');
  writeFileSync(join(source, 'projects/shop.md'), '# Shop\n');
  sync(source, home);
  const fresh = folder();
  sync(source, fresh);
  expect(dump(read(home))).toEqual(dump(read(fresh)));
  expect(rows(read(home), "SELECT id, note FROM items WHERE id IN ('t1abc', 't3abc') ORDER BY id")).toEqual([
    { id: 't1abc', note: 'projects/b.md' }, { id: 't3abc', note: 'projects/c.md' },
  ]);
});

test('schema.json change: a sync after the vault\'s schema.json changed rebuilds the index by the new one', () => {
  const source = vault({ 'projects/a.md': '## Notes\n\n- Paid the rent (source: chat) ^n1abc\n' });
  const home = folder();
  sync(source, home);
  expect(rows(read(home), 'SELECT id FROM items')).toEqual([]);
  const schema = JSON.parse(readFileSync(join(source, 'schema.json'), 'utf8'));
  schema.kinds.note = { prefix: 'n', heading: 'Notes', form: 'optionally dated' };
  writeFileSync(join(source, 'schema.json'), JSON.stringify(schema));
  sync(source, home);
  expect(rows(read(home), 'SELECT id, kind, note FROM items')).toEqual([{ id: 'n1abc', kind: 'note', note: 'projects/a.md' }]);
});

test('notes_fts holds each note body without front matter, outside inbox/ and archive/, and follows each change', () => {
  const source = vault({
    'research/agents.md': '---\nsource: "[[secretword]]"\n---\n# Agents\n\nCafé notes on agents.\n',
    'research/open.md': '---\n# Open\n',
    'projects/shop.md': '# Shop\n',
    'inbox/raw.md': '# Raw agents\n',
    'archive/2026-12-01/old.md': '# Old agents\n',
  });
  const home = folder();
  sync(source, home);
  const bodies = () => rows(read(home), 'SELECT path, body FROM notes_fts ORDER BY path');
  expect(bodies()).toEqual([
    { path: 'projects/shop.md', body: '# Shop\n' },
    { path: 'research/agents.md', body: '# Agents\n\nCafé notes on agents.\n' },
    { path: 'research/open.md', body: '---\n# Open\n' },
  ]);
  // The tokenizer folds case and diacritics; front matter is not indexed.
  const match = (query: string) => rows(read(home), 'SELECT path FROM notes_fts WHERE notes_fts MATCH ? ORDER BY path', query);
  expect(match('cafe')).toEqual([{ path: 'research/agents.md' }]);
  expect(match('secretword')).toEqual([]);
  writeFileSync(join(source, 'research/agents.md'), '# Agents\n\nNow about tools.\n');
  rmSync(join(source, 'projects/shop.md'));
  sync(source, home);
  expect(bodies()).toEqual([{ path: 'research/agents.md', body: '# Agents\n\nNow about tools.\n' }, { path: 'research/open.md', body: '---\n# Open\n' }]);
  const fresh = folder();
  sync(source, fresh);
  expect(dump(read(home))).toEqual(dump(read(fresh)));
});

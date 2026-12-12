import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { rebuild } from '../src/index.ts';

const golden = fileURLToPath(new URL('../../../test/golden/', import.meta.url));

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
  rebuild(source, home);
  return read(home);
}

const rows = (db: DatabaseSync, sql: string, ...params: string[]) => db.prepare(sql).all(...params).map((row) => ({ ...row }));
const counts = (db: DatabaseSync, table: string) =>
  Object.fromEntries(db.prepare(`SELECT kind, count(*) AS n FROM ${table} GROUP BY kind`).all().map((r) => [r.kind, r.n]));

test.each([
  ['second-brain/ask/vault', { daily: 1, goals: 1, person: 1, project: 1, rules: 1 },
    { achievement: 1, commitment: 3, decision: 2, log: 4, task: 2 }],
  ['second-brain/daily/vault', { goals: 1, person: 1, project: 1, rules: 1 }, { decision: 1, log: 3, task: 1 }],
  ['second-brain/employer/vault', { goals: 1, person: 1, rules: 1 }, {}],
  ['second-brain/ingest/vault', { project: 2 }, { task: 2 }],
  ['track-record/log-vault/vault', { daily: 2, project: 1 }, { achievement: 4 }],
])('rebuild counts the notes and items per kind of golden %s', (path, notes, items) => {
  const db = build(join(golden, path));
  expect(counts(db, 'notes')).toEqual(notes);
  expect(counts(db, 'items')).toEqual(items);
});

test('two rebuilds give identical row dumps', () => {
  const home = folder();
  const dump = () => {
    rebuild(join(golden, 'second-brain/ask/vault'), home);
    const db = read(home);
    const tables = ['notes', 'aliases', 'items', 'links', 'fts', 'meta', 'daily_counts'];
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
  const ids = () => {
    const db = build(source);
    return [
      rows(db, 'SELECT id, line, due, source, recorded_at, author FROM items'),
      rows(db, "SELECT src, dst FROM links WHERE rel = 'derived_from'"),
    ];
  };
  const plan = 'h:6773765b2257e7704144958a581dbc87e83d2c56';
  const expected = [
    [
      { id: 'h:3d46dab9e33a16c4c678dbe86a83fefaf55a61b9', line: 5, due: null, source: null, recorded_at: null, author: 'user' },
      { id: 'h:123281564fa73b35850f950631b0ffb0dfe6fe30', line: 6, due: null, source: null, recorded_at: null, author: 'user' },
      {
        id: plan, line: 7, due: '2026-12-20', source: 'chat 2026-12-01', recorded_at: '2026-12-01', author: 'agent',
      },
    ],
    [{ src: plan, dst: 'chat 2026-12-01' }],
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
  const db = build(join(golden, 'second-brain/ask/vault'));
  expect(rows(db, "SELECT id, kind, note, text FROM fts WHERE fts MATCH 'leipzig'")).toEqual([{
    id: 'h:f99119b186d463444b768848e2d6ffbf05a3fe66', kind: 'decision', note: 'projects/web-shop.md',
    text: '2026-11-27: Orders ship from the Leipzig warehouse.',
  }]);
});

test('links resolve names, aliases and wikilinks to notes', () => {
  const db = build(join(golden, 'second-brain/daily/vault'));
  const sam = 'h:3dd2b53c374bacda7faae54635770f3e196d6622';
  expect(rows(db, "SELECT src, dst, rel FROM links WHERE rel NOT IN ('belongs_to', 'derived_from') ORDER BY rel, src"))
    .toEqual([
      { src: sam, dst: 'projects/web-shop.md', rel: 'links_to' },
      { src: 'people/Sam Lee.md', dst: 'projects/web-shop.md', rel: 'links_to' },
      { src: 'people/Sam Lee.md', dst: 'Example GmbH', rel: 'member_of' },
    ]);
  expect(rows(db, "SELECT dst FROM links WHERE src = ? AND rel = 'belongs_to'", sam)).toEqual([{ dst: 'people/Sam Lee.md' }]);
});

test('the index is readable only by its owner and loads the task counts of tasks.csv', () => {
  const home = folder();
  writeFileSync(join(home, 'tasks.csv'), '2026-11-02,3,0\nPLANTED,1,1\n2026-02-30,8,8\n2026-11-02,5,1\n2026-11-09,2,4');
  rebuild(join(golden, 'second-brain/ingest/vault'), home);
  expect(statSync(join(home, 'index.sqlite')).mode & 0o777).toBe(0o600);
  expect(rows(read(home), 'SELECT * FROM daily_counts ORDER BY date')).toEqual([
    { date: '2026-11-02', open: 5, done: 1 },
    { date: '2026-11-09', open: 2, done: 4 },
  ]);
});

test('list lines and links in a code fence are no records and no links', () => {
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
  expect(rows(db, "SELECT * FROM links WHERE rel = 'links_to'")).toEqual([]);
});

test('only the project note of a project folder is a project', () => {
  const source = vault({ 'projects/shop/shop.md': '# Shop\n', 'projects/shop/designs.md': '# Designs\n', 'projects/cart.md': '' });
  expect(rows(build(source), 'SELECT path, kind FROM notes')).toEqual([
    { path: 'projects/cart.md', kind: 'project' },
    { path: 'projects/shop/designs.md', kind: 'note' },
    { path: 'projects/shop/shop.md', kind: 'project' },
  ]);
});

test('a config folder in the vault gets no index', () => {
  const source = vault({ 'projects/cart.md': '' });
  const home = join(source, 'config');
  mkdirSync(home);
  expect(() => rebuild(source, home)).toThrow(/lies in the vault/);
  expect(readdirSync(home)).toEqual([]);
});

test.each(['index.sqlite', 'index.sqlite-wal', 'index.sqlite-shm'])('a symbolic link at %s gets no index', (name) => {
  const note = '# Cart\n';
  const source = vault({ 'projects/cart.md': note });
  const home = folder();
  symlinkSync(join(source, 'projects/cart.md'), join(home, name));
  const mode = statSync(join(source, 'projects/cart.md')).mode;
  expect(() => rebuild(source, home)).toThrow(/is a symbolic link/);
  expect(readdirSync(home)).toEqual([name]);
  expect(statSync(join(source, 'projects/cart.md')).mode).toBe(mode);
  expect(readFileSync(join(source, 'projects/cart.md'), 'utf8')).toBe(note);
});

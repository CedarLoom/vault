import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../core/shipped.ts';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A HOME with a git vault of the shipped schema, plus a refused inbox/ whose notes are a kind, holding projects/shop.md,
// and a config folder naming the vault.
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-note-'));
  scratch.push(dir);
  const vault = join(dir, 'vault');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  mkdirSync(join(vault, 'research'));
  writeFileSync(join(vault, 'projects', 'shop.md'), '# Shop\n');
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
  schema.folders.inbox = { refuse: true };
  schema.notes.raw = { path: '^inbox/[^/]+\\.md$' };
  writeFileSync(join(vault, 'schema.json'), JSON.stringify(schema));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault }));
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'start']]) git(dir, args);
  return dir;
}

const envOf = (dir: string) => ({
  PATH: process.env.PATH, HOME: dir, CVAULT_HOME: join(dir, 'config'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
});
const git = (dir: string, args: string[]) => spawnSync('git', args, { cwd: join(dir, 'vault'), env: envOf(dir), encoding: 'utf8' }).stdout;
const run = (dir: string, args: string[], input?: string | Buffer) =>
  spawnSync(process.execPath, [cvault, ...args], { env: envOf(dir), encoding: 'utf8', input });
// Every path of the vault but .git, so a refusal shows it wrote nothing.
const tree = (dir: string) => (readdirSync(join(dir, 'vault'), { recursive: true }) as string[]).filter((p) => !p.startsWith('.git')).sort();

const text = '---\nsource: "[[chat]]"\ntags: [ai]\n---\n# Agents\n\nNotes on agents.\n';

test('cvault note add writes the note as given in one commit, from a file or stdin, its folders made', () => {
  const dir = home();
  writeFileSync(join(dir, 'note.md'), text);
  const result = run(dir, ['note', 'add', 'research/agents.md', '--from', join(dir, 'note.md')]);
  expect([result.stdout, result.stderr, result.status]).toEqual(['created research/agents.md\n', '', 0]);
  expect(readFileSync(join(dir, 'vault', 'research', 'agents.md'), 'utf8')).toBe(text);
  expect(git(dir, ['log', '-1', '--format=%s', '--name-only'])).toBe('cvault: note in research/agents.md\n\nresearch/agents.md\n');

  const piped = run(dir, ['note', 'add', 'research/ai/models.md', '--from', '-', '--json'], text);
  expect([piped.stdout, piped.stderr, piped.status]).toEqual([`${JSON.stringify({ note: 'research/ai/models.md', kind: 'research', ids: [] })}\n`, '', 0]);
  expect(readFileSync(join(dir, 'vault', 'research', 'ai', 'models.md'), 'utf8')).toBe(text);
  // A byte order mark stays, and a record with its source gets a block id from the core, which the commit names.
  const marked = `\uFEFF${text}\n## Decisions\n\n- 2026-12-16 Use X [status:: accepted] (source: chat)\n`;
  const decided = run(dir, ['note', 'add', 'research/marked.md', '--from', '-', '--json'], marked);
  expect(decided.stderr).toBe('');
  const [id] = JSON.parse(decided.stdout).ids;
  expect(id).toMatch(/^d[0-9a-z]{6}$/);
  expect(readFileSync(join(dir, 'vault', 'research', 'marked.md'), 'utf8')).toBe(marked.replace('(source: chat)\n', `(source: chat) ^${id}\n`));
  expect(git(dir, ['log', '-1', '--format=%s'])).toBe(`cvault: note ${id} in research/marked.md\n`);
  // With CRLF line endings, the id lands before the CR.
  const crlf = '---\r\nsource: chat\r\n---\r\n## Decisions\r\n\r\n- 2026-12-16 Use Y [status:: accepted] (source: chat)\r\n';
  const windows = JSON.parse(run(dir, ['note', 'add', 'research/crlf.md', '--from', '-', '--json'], crlf).stdout).ids[0];
  expect(readFileSync(join(dir, 'vault', 'research', 'crlf.md'), 'utf8')).toBe(crlf.replace('(source: chat)\r\n', `(source: chat) ^${windows}\r\n`));
  // A meeting heading gets its block id; its outcome lines, with their source, get none.
  const day = '---\nsource: chat\n---\n# 2026-12-16\n\n## Meetings\n\n### 09:30 Sync\n\n- Ship it (source: chat)\n';
  const met = run(dir, ['note', 'add', 'daily/2026-12-16.md', '--from', '-', '--json'], day);
  const [meeting] = JSON.parse(met.stdout).ids;
  expect([meeting, met.stderr]).toEqual([expect.stringMatching(/^m[0-9a-z]{6}$/), '']);
  expect(readFileSync(join(dir, 'vault', 'daily', '2026-12-16.md'), 'utf8')).toBe(day.replace('### 09:30 Sync\n', `### 09:30 Sync ^${meeting}\n`));
  expect(git(dir, ['status', '--porcelain'])).toBe('');
});

test('cvault note add refuses: an existing note, a link, a path outside, a refused folder, no kind, bad front matter, a rule', () => {
  const dir = home();
  writeFileSync(join(dir, 'vault', 'research', 'agents.md'), '# Mine\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-q', '-m', 'mine']);
  symlinkSync(join(dir, 'vault', 'projects'), join(dir, 'vault', 'research', 'linked'));
  const before = tree(dir);
  const head = git(dir, ['rev-parse', 'HEAD']);
  const refuse = (path: string, input: string, status: number, message: RegExp) => {
    const result = run(dir, ['note', 'add', path, '--from', '-'], input);
    expect([result.stdout, result.status], path).toEqual(['', status]);
    expect(result.stderr, path).toMatch(message);
  };
  refuse('research/agents.md', text, 1, /^cvault note add: research\/agents\.md exists, in this or another case: a new note never replaces one\n$/);
  refuse('research/Agents.md', text, 1, /research\/Agents\.md exists, in this or another case/);
  refuse('research/a\nb.md', text, 2, /not a note path inside the vault/);
  refuse('research/linked/x.md', text, 2, /research\/linked is a symbolic link\n$/);
  refuse('../x.md', text, 2, /not a note path inside the vault: \.\.\/x\.md\n$/);
  refuse('research/../../x.md', text, 2, /not a note path inside the vault: research\/\.\.\/\.\.\/x\.md\n$/);
  refuse('inbox/x.md', text, 2, /inbox\/x\.md lands in inbox\/, a folder the vault's schema\.json refuses writes to\n$/);
  refuse('notes/x.md', text, 1, /notes\/x\.md matches no note kind of the vault's schema\.json/);
  refuse('research/x.md', '# No front matter\n', 1, /a research note starts with front matter that holds its source\n$/);
  refuse('research/x.md', '---\nsource: ""\n---\n# X\n', 1, /breaks its kind: missing source\n$/);
  refuse('people/ann.md', '---\nsource: chat\nrelation: boss\n---\n# Ann\n', 1, /breaks its kind: wrong value relation: boss\n$/);
  refuse('research/x.md', `${text}\nPaid from #payroll.\n`, 1, /No payroll/);
  refuse('research/x.md', `${text}\n## Decisions\n\n- 2026-12-16 Use X [status:: accepted] (source: chat) ^d1a2b3c\n`, 1, /line 11 of the note breaks its kind decision: it holds a block id/);
  refuse('research/x.md', `${text}\n## Decisions\n\n- 2026-12-16 Use X [status:: accepted]\n`, 1, /line 11 of the note breaks its kind decision: it holds no \(source: \.\.\.\)\n$/);
  refuse('daily/2026-12-16.md', '---\nsource: chat\n---\n# 2026-12-16\n\n## Meetings\n\n### 09:30 Sync\n\n- Ship it\n', 1, /line 10 of the note, an outcome of a meeting, needs its \(source: \.\.\.\) and no block id\n$/);
  refuse('daily/2026-12-16.md', '---\nsource: chat\n---\n# 2026-12-16\n\n## Meetings\n\n### 09:30 Sync\n\n```\n# x\n```\n- Ship it\n', 1, /line 13 of the note, an outcome of a meeting/);
  const bad = run(dir, ['note', 'add', 'research/x.md', '--from', '-'], Buffer.from([0x2d, 0x2d, 0x2d, 0xff, 0x0a]));
  expect([bad.stderr, bad.status]).toEqual(['cvault note add: stdin is not valid UTF-8\n', 2]);
  expect(run(dir, ['note', 'add', 'research/x.md']).status).toBe(2);
  expect(tree(dir)).toEqual(before);
  expect(git(dir, ['rev-parse', 'HEAD'])).toBe(head);
  expect(readFileSync(join(dir, 'vault', 'research', 'agents.md'), 'utf8')).toBe('# Mine\n');
});

test('cvault note add refuses a new folder whose name a folder of another case holds, where the file system tells cases apart', () => {
  const dir = home();
  mkdirSync(join(dir, 'vault', 'research', 'Topics'));
  const ignoresCase = existsSync(join(dir, 'vault', 'research', 'topics'));
  const result = run(dir, ['note', 'add', 'research/topics/y.md', '--from', '-'], text);
  if (ignoresCase) {
    // The folder is found by its name on disk, so the note lands in Topics/ and no twin is made.
    expect([result.stderr, result.status]).toEqual(['', 0]);
    expect(readdirSync(join(dir, 'vault', 'research', 'Topics'))).toEqual(['y.md']);
  } else {
    expect([result.stderr, result.status]).toEqual(['cvault note add: research/topics/y.md: its folder topics exists in another case: write the note into the folder as it is named\n', 1]);
    expect(readdirSync(join(dir, 'vault', 'research'))).toEqual(['Topics']);
  }
});

// A vault of home() whose schema adds a log view placed at a heading each write names, as a wiki's log.md: its heading
// form judges the heading and its line form only the lines.
function logged() {
  const dir = home();
  const file = join(dir, 'vault', 'schema.json');
  const schema = JSON.parse(readFileSync(file, 'utf8'));
  schema.views.log = {
    notes: { path: '^log\\.md$', label: 'the log, log.md' }, line: '^- .+$', place: { at: 'heading', title: '^\\[\\d{4}-\\d{2}-\\d{2}\\] .+$' },
  };
  schema.views.board = { notes: { path: '^board\\.md$', label: 'the board' }, line: '^- .+$', place: { at: 'end' } };
  writeFileSync(join(dir, 'vault', 'board.md'), '# Board\n');
  // A view of any line form, and a CRLF note it holds a row of.
  schema.views.ideas = { notes: { path: '^ideas\\.md$', label: 'the ideas' }, line: '.*', place: { at: 'heading', title: '.*' } };
  writeFileSync(join(dir, 'vault', 'ideas.md'), '# Ideas\r\n\r\n## Open\r\n\r\n- row\r\n');
  writeFileSync(file, JSON.stringify(schema));
  writeFileSync(join(dir, 'vault', 'log.md'), '# Log\n');
  for (const args of [['add', '.'], ['commit', '-q', '-m', 'log view']]) git(dir, args);
  return dir;
}
const plan = (writes: unknown) => JSON.stringify({ writes });
const decision = '- 2026-12-16 Use the new cart [status:: accepted] (source: chat)';

test('cvault note append writes records with block ids and view lines under named headings in one commit; a rerun adds nothing', () => {
  const dir = logged();
  const head = git(dir, ['rev-parse', 'HEAD']);
  const writes = [
    { note: 'projects/shop.md', heading: 'Decisions', lines: [decision] },
    { note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['- filed one decision'] },
  ];
  const result = run(dir, ['note', 'append', '--from', '-'], plan(writes));
  expect([result.stderr, result.status]).toEqual(['', 0]);
  const id = /^added projects\/shop\.md:5 \^(d[0-9a-z]+)\nchanged log\.md\n$/.exec(result.stdout)?.[1];
  expect(id).toBeDefined();
  expect(readFileSync(join(dir, 'vault', 'projects', 'shop.md'), 'utf8')).toBe(`# Shop\n\n## Decisions\n\n${decision} ^${id}\n`);
  expect(readFileSync(join(dir, 'vault', 'log.md'), 'utf8')).toBe('# Log\n\n## [2026-12-16] ingest | Shop\n\n- filed one decision\n');
  expect(git(dir, ['rev-list', '--count', `${head.trim()}..HEAD`])).toBe('1\n');
  expect(git(dir, ['log', '-1', '--format=%s'])).toMatch(new RegExp(`^cvault: lines ${id} in `));

  const again = run(dir, ['note', 'append', '--from', '-'], plan(writes));
  expect([again.stdout, again.stderr, again.status]).toEqual(['no new line: the notes hold every line\n', '', 0]);
  expect(git(dir, ['rev-list', '--count', `${head.trim()}..HEAD`])).toBe('1\n');

  // A second entry gets its own heading at the end; a line under an existing heading joins it.
  writeFileSync(join(dir, 'plan.json'), plan([
    { note: 'log.md', heading: '[2026-12-17] lint | Weekly', lines: ['- no finding'] },
    { note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['- one more'] },
  ]));
  const more = run(dir, ['note', 'append', '--from', join(dir, 'plan.json'), '--json']);
  expect([more.stderr, more.status]).toEqual(['', 0]);
  expect(JSON.parse(more.stdout)).toEqual({ added: [], changed: ['log.md'] });
  expect(readFileSync(join(dir, 'vault', 'log.md'), 'utf8')).toBe(
    '# Log\n\n## [2026-12-16] ingest | Shop\n\n- filed one decision\n- one more\n\n## [2026-12-17] lint | Weekly\n\n- no finding\n');

  // A view line that starts like a held one is new; a note named through a folder link is the note it lands on, once.
  symlinkSync(join(dir, 'vault', 'projects'), join(dir, 'vault', 'proj'));
  const twice = run(dir, ['note', 'append', '--from', '-'], plan([
    { note: 'log.md', heading: '[2026-12-17] lint | Weekly', lines: ['- no'] },
    { note: 'proj/shop.md', heading: 'Decisions', lines: ['- 2026-12-17 Keep the cart [status:: accepted] (source: chat)'] },
    { note: 'projects/shop.md', heading: 'Decisions', lines: ['- 2026-12-17 Keep the cart [status:: accepted] (source: chat)'] },
  ]));
  expect([twice.stderr, twice.status]).toEqual(['', 0]);
  expect(twice.stdout).toMatch(/^added projects\/shop\.md:6 \^d[0-9a-z]+\nchanged log\.md\n$/);
  expect(readFileSync(join(dir, 'vault', 'log.md'), 'utf8')).toMatch(/- no finding\n- no\n$/);
  expect(git(dir, ['log', '-1', '--format=%s'])).toMatch(/^cvault: lines d[0-9a-z]+ in (log\.md, projects\/shop\.md|projects\/shop\.md, log\.md)\n$/);

  // A CRLF row is held as its line.
  const crlf = run(dir, ['note', 'append', '--from', '-'], plan([{ note: 'ideas.md', heading: 'Open', lines: ['- row'] }]));
  expect([crlf.stdout, crlf.status]).toEqual(['no new line: the notes hold every line\n', 0]);
  // Where the file system ignores case, another case of a note's name is that note, written once.
  if (existsSync(join(dir, 'vault', 'projects', 'SHOP.md'))) {
    const line = '- 2026-12-18 Cache the cart [status:: accepted] (source: chat)';
    const cased = run(dir, ['note', 'append', '--from', '-'], plan([
      { note: 'projects/SHOP.md', heading: 'Decisions', lines: [line] }, { note: 'projects/shop.md', heading: 'Decisions', lines: [line] },
    ]));
    expect([cased.stderr, cased.status]).toEqual(['', 0]);
    expect(cased.stdout).toMatch(/^added projects\/shop\.md:7 \^d[0-9a-z]+\n$/);
  }
});

test('cvault note append refuses a plan that breaks a rule and writes nothing', () => {
  const dir = logged();
  const head = git(dir, ['rev-parse', 'HEAD']);
  const before = tree(dir);
  const cases: [string, unknown, number, RegExp][] = [
    ['no kind', [{ note: 'other/x.md', heading: 'Decisions', lines: [decision] }], 1, /matches no note kind and no view/],
    ['missing note', [{ note: 'projects/none.md', heading: 'Decisions', lines: [decision] }], 1, /missing: create it with cvault note add/],
    ['no kind heading', [{ note: 'projects/shop.md', heading: 'Notes', lines: [decision] }], 1, /heading of a record kind/],
    ['no record', [{ note: 'projects/shop.md', heading: 'Decisions', lines: ['- just text'] }], 1, /breaks its kind/],
    ['block id', [{ note: 'projects/shop.md', heading: 'Decisions', lines: [`${decision} ^d1a2b3c`] }], 1, /block id/],
    ['no source', [{ note: 'projects/shop.md', heading: 'Decisions', lines: ['- 2026-12-16 Use X [status:: accepted]'] }], 1, /source/],
    ['view heading', [{ note: 'log.md', heading: 'Shop', lines: ['- x'] }], 1, /writes\[0\]\.heading is no ## heading whose text has the heading form of the view log/],
    ['view line', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['plain'] }], 1, /lines\[0\] is not of the form/],
    ['core view', [{ note: 'board.md', heading: 'Board', lines: ['- x'] }], 1, /writes\[0\]\.note: the core writes the view board of board\.md itself/],
    ['heading blank', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop ', lines: ['- x'] }], 1, /heading is no ## heading whose text has the heading form/],
    ['heading id', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop ^l1a2b3c', lines: ['- x'] }], 1, /heading is no ## heading whose text has the heading form/],
    ['heading tab id', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop\t^l1a2b3c', lines: ['- x'] }], 1, /heading is no ## heading whose text/],
    ['view line tab id', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['- x\t^abc123'] }], 1, /lines\[0\] is not of the form/],
    ['view line id', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['- x ^abc123'] }], 1, /lines\[0\] is not of the form/],
    ['view line heading', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['## [2026-12-16] next'] }], 1, /lines\[0\] is not of the form/],
    ['record heading', [{ note: 'ideas.md', heading: 'Decisions', lines: ['- row'] }], 1, /heading of a record kind, whose section holds records: Decisions/],
    ['closing hashes', [{ note: 'ideas.md', heading: 'Open ##', lines: ['- row'] }], 1, /closing #s/],
    ['deep heading line', [{ note: 'ideas.md', heading: 'Open', lines: ['### Detail'] }], 1, /lines\[0\] is not of the form of the view ideas, or is a heading/],
    ['rule', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['- #payroll numbers'] }], 1, /payroll|rule/i],
    ['multi-line', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['- a\n- b'] }], 1, /one non-empty line/],
    ['unknown key', [{ note: 'log.md', heading: 'x', lines: ['- x'], extra: 1 }], 1, /writes\[0\] is \{/],
    ['empty plan', [], 1, /at least one write/],
    // More than 1000 lines over all writes, each write within the cap.
    ['too many lines', [600, 401].map((n, w) => ({ note: 'log.md', heading: `[2026-12-16] ingest | Part ${w}`, lines: Array.from({ length: n }, (_, i) => `- ${i}`) })),
      1, /^cvault note append: a plan holds more than 1000 lines: split it into several plans\n$/],
  ];
  // Half valid, half refused: the valid write stays out too.
  cases.push(['partial', [{ note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['- ok'] }, { note: 'other/x.md', heading: 'Decisions', lines: [decision] }], 1, /no note kind/]);
  for (const [name, writes, status, message] of cases) {
    const result = run(dir, ['note', 'append', '--from', '-'], plan(writes));
    expect([name, result.status, result.stdout], name).toEqual([name, status, '']);
    expect(result.stderr, name).toMatch(message);
  }
  const bad = run(dir, ['note', 'append', '--from', '-'], '{ nope');
  expect([bad.status, bad.stderr]).toEqual([2, 'cvault note append: stdin is no JSON plan\n']);
  const extra = run(dir, ['note', 'append', 'log.md', '--from', '-'], plan([]));
  expect(extra.status).toBe(2);
  // A missing view note is a starter's or the user's to create.
  rmSync(join(dir, 'vault', 'log.md'));
  const gone = run(dir, ['note', 'append', '--from', '-'], plan([{ note: 'log.md', heading: '[2026-12-16] ingest | Shop', lines: ['- x'] }]));
  expect([gone.status, gone.stderr]).toEqual([1, 'cvault note append: writes[0].note is missing: a starter or the user creates it: log.md\n']);
  writeFileSync(join(dir, 'vault', 'log.md'), '# Log\n');
  expect(tree(dir)).toEqual(before);
  expect(git(dir, ['rev-parse', 'HEAD'])).toBe(head);
});

test('cvault note append keeps the line endings of a CRLF note and holds a row by its text without trailing blanks or block id', () => {
  const dir = logged();
  const ideas = join(dir, 'vault', 'ideas.md');
  // CRLF, the last row without a line ending; a nested row holds no top-level line.
  writeFileSync(ideas, '# Ideas\r\n\r\n## Open\r\n\r\n- row\r\n- kept  \r\n- tagged ^u1a2b3\r\n- spaced \t ^u2b3c4\r\n- tabbed\t^u3c4d5\r\n  - nested');
  for (const args of [['add', '.'], ['commit', '-q', '-m', 'ideas']]) git(dir, args);
  const result = run(dir, ['note', 'append', '--from', '-'], plan([
    { note: 'ideas.md', heading: 'Open', lines: ['- kept', '- tagged', '- spaced', '- tabbed', '- nested'] },
    { note: 'ideas.md', heading: 'Later', lines: ['- new', '- new'] },
  ]));
  expect([result.stdout, result.stderr, result.status]).toEqual(['changed ideas.md\n', '', 0]);
  expect(readFileSync(ideas, 'utf8')).toBe(
    '# Ideas\r\n\r\n## Open\r\n\r\n- row\r\n- kept  \r\n- tagged ^u1a2b3\r\n- spaced \t ^u2b3c4\r\n- tabbed\t^u3c4d5\r\n  - nested\r\n- nested\r\n\r\n## Later\r\n\r\n- new\r\n');
});

test('cvault note append takes a plan of 1000 lines', () => {
  const dir = logged();
  const lines = Array.from({ length: 1000 }, (_, i) => `- entry ${i}`);
  const result = run(dir, ['note', 'append', '--from', '-'], plan([{ note: 'log.md', heading: '[2026-12-16] ingest | Bulk', lines }]));
  expect([result.stdout, result.stderr, result.status]).toEqual(['changed log.md\n', '', 0]);
  expect(readFileSync(join(dir, 'vault', 'log.md'), 'utf8')).toBe(`# Log\n\n## [2026-12-16] ingest | Bulk\n\n${lines.join('\n')}\n`);
});

test('cvault note rewrite previews a section and a property change without --yes, and with --yes writes them in one commit, pushed', () => {
  const dir = home();
  const vault = join(dir, 'vault');
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault, profile: 'team' }));
  const page = '---\r\nsource: "[[chat]]"\r\ndate: 2026-12-01\r\ntags: [ai]\r\n---\r\n# Agents\r\n\r\n## TL;DR\r\n\r\nOld summary.\r\n\r\n### Detail\r\n\r\nold detail\r\n\r\n## Notes\r\n\r\nKeep me.';
  writeFileSync(join(vault, 'research', 'agents.md'), page);
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'remote.git')], { env: envOf(dir) });
  for (const args of [['add', '.'], ['commit', '-q', '-m', 'page'], ['remote', 'add', 'origin', join(dir, 'remote.git')], ['push', '-q', '-u', 'origin', 'main'],
    ['remote', 'set-head', 'origin', 'main'], ['switch', '-q', '-c', 'riya-wiki']]) git(dir, args);
  const plan = JSON.stringify({ writes: [
    { note: 'research/agents.md', heading: 'TL;DR', lines: ['New summary.', '', '- a point'] },
    { note: 'research/agents.md', property: 'date', value: '2026-12-17' },
  ] });
  const preview = run(dir, ['note', 'rewrite', '--from', '-'], plan);
  expect([preview.stdout, preview.stderr, preview.status]).toEqual([[
    'research/agents.md ## TL;DR', '- Old summary.', '- ', '- ### Detail', '- ', '- old detail', '+ New summary.', '+ ', '+ - a point',
    'research/agents.md date', '- date: 2026-12-01', '+ date: 2026-12-17', 'preview: nothing written; run it again with --yes to write it', '',
  ].join('\n'), '', 0]);
  expect(readFileSync(join(vault, 'research', 'agents.md'), 'utf8')).toBe(page);
  const written = run(dir, ['note', 'rewrite', '--from', '-', '--yes', '--json'], plan);
  expect([written.stderr, written.status]).toEqual(['', 0]);
  expect(JSON.parse(written.stdout).changes).toHaveLength(2);
  expect(readFileSync(join(vault, 'research', 'agents.md'), 'utf8')).toBe(
    '---\r\nsource: "[[chat]]"\r\ndate: 2026-12-17\r\ntags: [ai]\r\n---\r\n# Agents\r\n\r\n## TL;DR\r\n\r\nNew summary.\r\n\r\n- a point\r\n\r\n## Notes\r\n\r\nKeep me.');
  expect(git(dir, ['log', '-1', '--format=%s'])).toBe('cvault: rewrite research/agents.md\n');
  expect(spawnSync('git', ['rev-parse', 'riya-wiki'], { cwd: join(dir, 'remote.git'), encoding: 'utf8' }).stdout).toBe(git(dir, ['rev-parse', 'HEAD']));
  const again = run(dir, ['note', 'rewrite', '--from', '-'], plan);
  expect([again.stdout, again.status]).toEqual(['no change: the notes hold every write\n', 0]);
});

test('cvault note rewrite remove previews a section another note keeps and with --yes removes it, committing both notes', () => {
  const dir = home();
  const vault = join(dir, 'vault');
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault, profile: 'team' }));
  writeFileSync(join(vault, 'research', 'log.md'), '# Log\n\n## 2026-11\n\n- shipped\n\n### Notes\n\n- calm\n\n## 2026-12\n\n- planned\n');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'remote.git')], { env: envOf(dir) });
  for (const args of [['add', '.'], ['commit', '-q', '-m', 'log'], ['remote', 'add', 'origin', join(dir, 'remote.git')], ['push', '-q', '-u', 'origin', 'main'],
    ['remote', 'set-head', 'origin', 'main'], ['switch', '-q', '-c', 'riya-wiki']]) git(dir, args);
  writeFileSync(join(vault, 'research', 'log-archive.md'), '# Archive\n\n## 2026-11\n\n- shipped\n\n### Notes\n\n- calm\n');
  const plan = JSON.stringify({ writes: [{ note: 'research/log.md', heading: '2026-11', remove: true, keptIn: 'research/log-archive.md' }] });
  const preview = run(dir, ['note', 'rewrite', '--from', '-'], plan);
  expect([preview.stdout, preview.stderr, preview.status]).toEqual([[
    'research/log.md ## 2026-11, kept in research/log-archive.md', '- ## 2026-11', '- ', '- - shipped', '- ', '- ### Notes', '- ', '- - calm', '- ',
    'preview: nothing written; run it again with --yes to write it', '',
  ].join('\n'), '', 0]);
  const written = run(dir, ['note', 'rewrite', '--from', '-', '--yes'], plan);
  expect([written.stderr, written.status]).toEqual(['', 0]);
  expect(readFileSync(join(vault, 'research', 'log.md'), 'utf8')).toBe('# Log\n\n## 2026-12\n\n- planned\n');
  expect(git(dir, ['log', '--format=%s', '-3'])).toBe(
    'cvault: rewrite research/log.md, research/log-archive.md\ncvault: the user\'s edits to research/log-archive.md, before rewrite\nlog\n');
  expect(git(dir, ['status', '--porcelain'])).toBe('');
  const again = run(dir, ['note', 'rewrite', '--from', '-', '--yes'], plan);
  expect([again.stdout, again.stderr, again.status]).toEqual(['no change: the notes hold every write\n', '', 0]);
});

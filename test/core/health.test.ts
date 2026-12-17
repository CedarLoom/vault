import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { healthStep } from '../../src/core/health.ts';
import { check, summary } from '../../src/core/index.ts';
import { brain, newVault } from './shipped.ts';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
// Noon local time, so the day is 2020-01-01 in every time zone.
const old = new Date(2020, 0, 1, 12);

// A scratch vault with the shipped schema.
function scratch() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'second-brain-')));
  dirs.push(home);
  const vault = newVault(join(home, 'brain'));
  // The poc/ folder of an older vault, which the checks still read.
  mkdirSync(join(vault, 'poc'));
  const at = (p: string) => join(vault, p);
  const write = (p: string, text: string, time = old) => {
    writeFileSync(at(p), text);
    utimesSync(at(p), time, time);
  };
  const health = () => {
    const r = check(vault, brain);
    return { ...r, summary: summary(r) };
  };
  return { home, vault, at, write, health };
}

// Path, size, mode, modification time and text of every entry, to show that the check writes nothing.
function snapshot(dir: string) {
  const out: Record<string, unknown> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const text = e.isFile() ? readFileSync(p, 'utf8') : null;
      const st = statSync(p);
      out[p] = [st.size, st.mode, st.mtimeMs, text];
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

function fixture() {
  const s = scratch();
  const { write, at } = s;
  write('inbox/scan.pdf', 'pdf');
  write('inbox/.DS_Store', 'x');
  writeFileSync(at('inbox/fresh.txt'), 'new');
  write('projects/billing.md', [
    '---', 'status: Active', 'date: 2020-01-01', 'people: [Sam Lee]', 'source: chat', '---', '# billing', '',
    '## Tasks', '', '- [ ] Send the draft [due:: 2020-01-02] (source: mail 2020-01-01 "Draft")', '- [ ] Call Sam (source: chat 2020-01-01)', '',
  ].join('\n'));
  write('projects/web-shop.md', [
    '---', 'status: active', 'aliases: [Sammy]', 'project: web-shop', 'date: 2020-01-01', 'people: []', 'source: chat', '---', '',
    '## Log', '', '- 2020-01-01 Started', '', '## Tasks', '', '- [/] Call Sam', '',
  ].join('\n'));
  write('people/Sam Lee.md', ['---', 'aliases: [Sammy]', 'date: 2020-01-01', 'people: []', 'project: web-shop', 'source: chat', '---', '# Sam Lee', '', 'sam@example.com', '', '## Log', '', '- 2020-01-01 Met', ''].join('\n'));
  write('people/sam-lee.md', '# sam lee\n\nSee [[Sam Lee]] and [[web-shop]].\n');
  write('people/Riya.md', ['---', 'aliases:', '  - Ri', 'relation: Peer', 'date: 2020-01-01', 'people: []', 'project: web-shop', 'source: chat', '---', '# Riya', ''].join('\n'));
  write('daily/2020-01-05.md', ['---', 'people: ["[[Riya]]"]', 'project: billing', 'source: chat', '---', '# 2020-01-05', '', '- [ ] Pay it back [owe:: [[Sam]]]', '- See [billing](<../projects/billing.md>)', ''].join('\n'));
  write('research/broken.md', '---\ndate: 2020-01-01\n# Never closed\n');
  // A --- rule at the top of a note is no front matter block, so the note is not touched.
  write('poc/rule.md', '---\nA thought.\n---\n');
  write('poc/list.md', '---\n- Buy milk\n---\n');
  // A flow list over two rows is valid YAML: no finding.
  write('research/flow.md', '---\naliases: [a,\n  b]\n---\n');
  write('research/long.md', `# long\n\n${'- line\n'.repeat(1005)}`);
  return s;
}

const strip = (r: ReturnType<typeof check>) => r.findings.map(({ check, path, detail }) => [check, path, detail]).sort((a, b) => a.join().localeCompare(b.join()));

test('the check finds each kind of decay, changes nothing and prints JSON and a summary', () => {
  const { home, health } = fixture();
  const before = snapshot(home);
  const r = health();
  assert.deepEqual(snapshot(home), before);
  assert.equal(r.notes, 13);
  assert.equal(r.inbox, 2);
  assert.deepEqual(strip(r), [
    ['alias-twice', 'people/Sam Lee.md', 'Sammy projects/web-shop.md'],
    ['duplicate', 'people/sam-lee.md', 'people/Sam Lee.md'],
    ['front-matter-broken', 'poc/list.md', ''],
    ['front-matter-broken', 'poc/rule.md', ''],
    ['front-matter-broken', 'research/broken.md', ''],
    ['front-matter-value', 'people/Riya.md', 'relation: Peer'],
    ['front-matter-value', 'projects/billing.md', 'status: Active'],
    ['inbox-old', 'inbox/scan.pdf', '2020-01-01'],
    ['link-broken', 'daily/2020-01-05.md', 'Sam'],
    ['note-long', 'research/long.md', ''],
    ['note-orphan', 'research/broken.md', ''],
    ['note-orphan', 'research/flow.md', ''],
    ['note-orphan', 'research/long.md', ''],
    ['person-unknown', 'people/Sam Lee.md', 'Sam'],
    ['task-overdue', 'projects/billing.md', 'Send the draft'],
    ['task-twice', 'projects/billing.md', 'Call Sam projects/web-shop.md'],
    ['task-undated', 'daily/2020-01-05.md', 'Pay it back'],
    ['task-undated', 'projects/billing.md', 'Call Sam'],
  ]);
  const by = (check, path) => r.findings.find((f) => f.check === check && f.path === path);
  assert.equal(by('inbox-old', 'inbox/scan.pdf').id, 'H-bf621042');
  assert.equal(r.summary, '13 notes checked, 18 findings.');
  assert.equal(health().findings.map((f) => f.id).join(), r.findings.map((f) => f.id).join());
});

test('duplicates and a value off the list are found, and a Log line counts before the date of the last edit', () => {
  const { write, health } = scratch();
  // No front matter date and edited today: only the Log line tells when the person was last in touch.
  write('people/Sam Lee.md', '---\naliases: [Sam] # preferred nickname\n---\n# Sam Lee\n\n## Log\n\n- 2020-01-01 Met\n', new Date());
  write('people/sam-lee.md', '---\naliases: # nicknames\nrelation: Peer # from HR\n---\n# sam lee\n');
  write('people/Riya Rao.md', '---\naliases: # none yet\n---\n# Riya Rao\n');
  write('people/riya-rao.md', '# riya rao\n');
  const r = health();
  assert.deepEqual(strip(r).filter(([check]) => check === 'duplicate' || check === 'front-matter-value'), [
    ['duplicate', 'people/riya-rao.md', 'people/Riya Rao.md'],
    ['duplicate', 'people/sam-lee.md', 'people/Sam Lee.md'],
    ['front-matter-value', 'people/sam-lee.md', 'relation: Peer'],
  ]);
});

test('a required property with no value or an empty one is missing; a key outside it may be empty', () => {
  const { vault, write } = scratch();
  const project = { ...brain.notes.project!, required: ['status', 'repos'] };
  const schema = { ...brain, notes: { ...brain.notes, project } };
  write('projects/a.md', '---\nstatus:\nrepos: []\nsource:\n---\n# a\n');
  write('projects/b.md', '---\nstatus: active\nrepos: [shop]\n---\n# b\n');
  assert.deepEqual(check(vault, schema).findings.filter((f) => f.path.startsWith('projects/')).map((f) => [f.check, f.path, f.detail]), [
    ['front-matter-missing', 'projects/a.md', 'status'],
    ['front-matter-missing', 'projects/a.md', 'repos'],
  ]);
});

test('an unquoted [[link]] in front matter is a finding, link text inside a string is none, and the quoted form names the person', () => {
  const { write, health } = scratch();
  write('projects/demo.md', [
    '---',
    'project: [[billing]]',
    `team: [O'Neil, [[Riya]], "[[Kim]]", '[[Al]]', [[Doe, Jane]]] # met`,
    'title: Paid $& for [[Sam]]',
    'repos: {a: [[x]]}',
    'keywords: [[[a]], [b, [[c]]]]',
    'price: Paid [EUR] for [[Sam]]',
    'roles: [role: [[a]], b]',
    'maps: [{a: 1, b: [[x]], c: 2}]',
    'done: {a: "[[Riya]]"}',
    'tagged: !!str [[a]]',
    'members:',
    '  - name: [[Bob]]',
    'aliases:',
    '  - "[[Kim]]"',
    "  - '[[Al]]'",
    '# a comment with [[Sam]]',
    'status: [[active]]',
    'grid: [[1, 2], [3, 4]]',
    '---',
  ].join('\n'));
  // A quoted link in people counts, so Riya, with no person note, is unknown.
  write('daily/2020-01-06.md', '---\ndate: 2020-01-06\npeople: ["[[Riya]]"]\nproject: demo\nsource: chat\n---\n');
  // A block YAML cannot read is broken front matter; a list as a key names no property and is left alone.
  write('projects/pair.md', '---\npair: [[Anna Lee]], [[Bob]]\n---\n');
  write('projects/key.md', '---\n[[k]]: [[x]]\n---\n');
  const r = health();
  assert.deepEqual(r.findings.filter((f) => f.check === 'front-matter-value' || f.check === 'person-unknown'), [
    { id: 'H-aaed5afe', check: 'front-matter-value', path: 'projects/demo.md', detail: 'project: [[billing]]' },
    { id: 'H-63ad7b86', check: 'front-matter-value', path: 'projects/demo.md', detail: `team: [O'Neil, [[Riya]], "[[Kim]]", '[[Al]]', [[Doe, Jane]]]` },
    { id: 'H-a5f6031a', check: 'front-matter-value', path: 'projects/demo.md', detail: 'repos: {a: [[x]]}' },
    { id: 'H-0bab25bb', check: 'front-matter-value', path: 'projects/demo.md', detail: 'keywords: [[[a]], [b, [[c]]]]' },
    { id: 'H-6236650b', check: 'front-matter-value', path: 'projects/demo.md', detail: 'roles: [role: [[a]], b]' },
    { id: 'H-5047307f', check: 'front-matter-value', path: 'projects/demo.md', detail: 'maps: [{a: 1, b: [[x]], c: 2}]' },
    { id: 'H-e9ea0ca7', check: 'front-matter-value', path: 'projects/demo.md', detail: 'tagged: [[a]]' },
    { id: 'H-ca5b7047', check: 'front-matter-value', path: 'projects/demo.md', detail: 'members: - name: [[Bob]]' },
    { id: 'H-0c0dfe40', check: 'front-matter-value', path: 'projects/demo.md', detail: 'status: [[active]]' },
    { id: 'H-fd842830', check: 'person-unknown', path: 'daily/2020-01-06.md', detail: 'Riya' },
  ]);
  assert.deepEqual(strip(r).filter(([c]) => c === 'front-matter-broken'), [['front-matter-broken', 'projects/pair.md', '']]);
  assert.deepEqual(strip(r).filter(([, p]) => p === 'projects/key.md'), []);
});

test('each sync conflict copy is named with its note on every run, gets no fix, and nothing changes', () => {
  const { home, at, write, health } = scratch();
  for (const d of ['inbox/general', 'inbox/skipped', 'archive/2026-12-01']) mkdirSync(at(d), { recursive: true });
  write('projects/a.md', '# a\n');
  write('projects/a.sync-conflict-20261209-101500-ABCDEFG.md', '---\ndate: 2020-01-01\npeople: []\nsource: chat\n---\n# a\n');
  write("people/Sam (Sam's conflicted copy 2026-12-09).md", '# Sam\n');
  write("people/Sam (Sam's conflicted copy 2026-12-09) (1).md", '# Sam\n');
  // The longer note of a duplicate pair is the one kept, here the copy.
  write('people/Lee.md', '---\naliases: [Sam Lee]\n---\n# Lee\n');
  write('people/Lee.sync-conflict-20261209-101500-ABCDEFG.md', '---\naliases: [Lee, Sam Lee]\n---\n# Lee\n\nMore.\n');
  write('research/r (conflicted copy 2026-12-09 101500).md', '# r\n');
  write('research/scan.sync-conflict-20261209-101500-ABCDEFG.pdf', 'pdf');
  write('daily/2026-12-09 (Conflicted copy My iPhone (2) 202612091015).md', '# 2026-12-09\n');
  // An old inbox file is no inbox-old finding while it is a copy or the file a copy copies.
  write('inbox/general/call.sync-conflict-20261209-101500-ABCDEFG.txt', 'call');
  write('inbox/general/call.txt', 'call');
  write('inbox/.call.sync-conflict-20261209-101500-ABCDEFG.txt', 'call');
  write('inbox/.scan.sync-conflict-20261209-101500-ABCDEFG.pdf', 'pdf');
  write('inbox/skipped/x.sync-conflict-20261209-101500-ABCDEFG.txt', 'x');
  write('archive/2026-12-01/y (conflicted copy 2026-12-01).md', 'y');
  write('projects/a 2.md', '# a\n');
  const copies = [
    ['conflict-copy', 'daily/2026-12-09 (Conflicted copy My iPhone (2) 202612091015).md', 'daily/2026-12-09.md'],
    ['conflict-copy', 'inbox/.call.sync-conflict-20261209-101500-ABCDEFG.txt', 'inbox/.call.txt'],
    ['conflict-copy', 'inbox/.scan.sync-conflict-20261209-101500-ABCDEFG.pdf', 'inbox/.scan.pdf'],
    ['conflict-copy', 'inbox/general/call.sync-conflict-20261209-101500-ABCDEFG.txt', 'inbox/general/call.txt'],
    ['conflict-copy', 'people/Lee.sync-conflict-20261209-101500-ABCDEFG.md', 'people/Lee.md'],
    ['conflict-copy', "people/Sam (Sam's conflicted copy 2026-12-09) (1).md", 'people/Sam.md'],
    ['conflict-copy', "people/Sam (Sam's conflicted copy 2026-12-09).md", 'people/Sam.md'],
    ['conflict-copy', 'projects/a.sync-conflict-20261209-101500-ABCDEFG.md', 'projects/a.md'],
    ['conflict-copy', 'research/r (conflicted copy 2026-12-09 101500).md', 'research/r.md'],
    ['conflict-copy', 'research/scan.sync-conflict-20261209-101500-ABCDEFG.pdf', 'research/scan.pdf'],
  ];
  const before = snapshot(home);
  const r = health();
  assert.deepEqual(snapshot(home), before);
  assert.deepEqual(strip(r).filter(([c]) => c === 'conflict-copy'), copies);
  assert.equal(r.counts['conflict-copy'], 10);
  assert.deepEqual(strip(r).filter(([, p]) => p.startsWith('inbox/')), copies.slice(1, 4));
  assert.deepEqual(strip(r).filter(([c]) => c === 'duplicate'), [['duplicate', 'people/Lee.md', 'people/Lee.sync-conflict-20261209-101500-ABCDEFG.md']]);
  assert.deepEqual(r.findings.filter((f) => f.fix), []);
  assert.deepEqual(strip(health()).filter(([c]) => c === 'conflict-copy'), copies);
});

test('every check runs on each run, also after a run today, with fixed defaults; the Health step writes only its lines, and the check makes nothing the vault lacks', async () => {
  const quiet = scratch();
  quiet.write('projects/billing.md', '# billing\n\n## Tasks\n\n- [ ] Send the draft [due:: 2020-01-02]\n');
  rmSync(quiet.at('poc'), { recursive: true });
  quiet.write(`daily/${today()}.md`, `# ${today()}\n\n## Review\n\n### Health\n\n- Ok: 1 notes checked, 1 findings.\n`, new Date());
  const r = quiet.health();
  assert.deepEqual(strip(r), [['task-overdue', 'projects/billing.md', 'Send the draft']]);
  assert.equal(existsSync(quiet.at('poc')), false);
  assert.deepEqual(Object.keys(r.counts), ['inbox-processed', 'inbox-old', 'conflict-copy', 'front-matter-broken', 'front-matter-missing', 'front-matter-value', 'record',
    'duplicate', 'alias-twice', 'task-undated', 'task-overdue', 'task-twice', 'note-long', 'link-broken', 'note-orphan', 'person-unknown']);
  assert.deepEqual(r.notChecked, []);
  const config = quiet.at('../config');
  mkdirSync(config);
  const step = await healthStep(brain, config, quiet.vault, today(), [], { client: 'cli' });
  assert.deepEqual(step.lines, ['- Ok: 4 notes checked, inbox empty, 1 finding (cvault check lists them).']);
});

test('two open tasks with one ref are the same task, a ref tells tasks of one text apart, a URL ref keeps its path case, and a line without one matches by text', () => {
  const s = scratch();
  s.write('projects/billing.md', [
    '# billing', '', '## Tasks', '',
    '- [ ] Fix the invoice total [ref:: BILL-12] (source: chat 2020-01-01)',
    '- [ ] Review the PR [ref:: https://example.org/pr/1] (source: chat 2020-01-01)',
    '- [ ] Review the PR [ref:: https://example.org/pr/2] (source: chat 2020-01-01)',
    '- [ ] Read the page [ref:: https://example.org/wiki/Foo] (source: chat 2020-01-01)',
    '- [ ] Call Sam (source: chat 2020-01-01)', '',
  ].join('\n'));
  s.write('projects/web-shop.md', [
    '# web-shop', '', '## Tasks', '',
    '- [ ] Correct the totals on invoices [ref::bill-12 ] (source: chat 2020-01-01)',
    '- [ ] Call Sam [ref:: SHOP-3] (source: chat 2020-01-01)',
    '- [ ] Read the wiki entry [ref:: HTTPS://Example.org/wiki/foo] (source: chat 2020-01-01)', '',
  ].join('\n'));
  assert.deepEqual(strip(s.health()).filter(([c]) => c === 'task-twice'), [
    ['task-twice', 'projects/billing.md', 'Call Sam projects/web-shop.md'],
    ['task-twice', 'projects/billing.md', 'Correct the totals on invoices (ref bill-12) projects/web-shop.md'],
  ]);
});

test('duplicate notes of one kind across folders are reported', () => {
  const { at, write, health } = scratch();
  for (const d of ['projects/flat', 'projects/big', 'projects/small', 'people/team', 'people/customer']) mkdirSync(at(d));
  write('projects/flat.md', '---\nproject: flat\n---\n# flat\n\nMore.\n');
  write('projects/flat/flat.md', '---\nproject: flat\n---\n# flat\n');
  write('projects/big/big.md', '---\ndate: 2020-01-01\nstatus: active\n---\n# big\n');
  write('projects/big/notes.md', '---\ndate: 2020-01-01\n---\n# notes\n');
  write('projects/small/small.md', '---\nproject: small\n---\n# small\n');
  write('projects/small/notes.md', '---\nproject: small\n---\n# notes\n');
  write('people/team/Sam.md', '# Sam\n\nWorks on billing.\n');
  write('people/customer/Sam.md', '# Sam\n');
  mkdirSync(at('people/team#1'));
  write('people/team#1/Kim.md', '# Kim\n\nWorks on billing.\n');
  write('people/Kim.md', '# Kim\n');
  const r = health();
  const pick = (check, detail) => r.findings.filter((f) => f.check === check && (!detail || f.detail === detail)).map(({ path, detail: d }) => [path, d]);
  // notes.md in two folders is no note of a kind, so no duplicate. Kinds come in the schema's order.
  assert.deepEqual(pick('duplicate'), [
    ['projects/flat/flat.md', 'projects/flat.md'],
    ['people/Kim.md', 'people/team#1/Kim.md'],
    ['people/customer/Sam.md', 'people/team/Sam.md'],
  ]);
});


test('link-broken: a wikilink or embed that no file of the vault resolves, by path, from the note, or by name; none in code', () => {
  const { write, health, at } = scratch();
  write('research/present.md', '# present\n\n## Heading\n');
  mkdirSync(at('research/sub'));
  write('research/sub/deep.md', '# deep\n');
  write('research/image.png', 'png');
  write('projects/a.md', [
    '---', 'related: "[[present]]"', 'up: "[[{{date}} x]]"', '---', '# a', '',
    '[[present]], [[present#Heading|shown]], [[PRESENT]], [[research/present.md]], [[#Heading]] and ![[image.png]]',
    '[[sub/deep]], [[deep#^b1c2d3]] and `[[inline]]`', '',
    '| cell | [[present\\|shown]] |', '%% [[commented]] %% <!-- [[hidden]] -->', '',
    '%%', '[[block-comment]]', '%%', '<!--', '[[html-block]]', '-->', '',
    '```', '[[fenced]]', '```', '',
    '[[missing]], ![[gone.png]], [[missing|again]] and [[research/nope]]', '',
    '[[{{date}}]], [[daily/{{date:YYYY-MM-DD}}]], [[{{date:YYYY#MM}}]] and ![[{{title}} cover.png]] wait for a template', '',
    '<!-- [[unclosed]]',
  ].join('\n'));
  assert.deepEqual(strip(health()).filter(([c]) => c === 'link-broken'), [
    ['link-broken', 'projects/a.md', 'gone.png'],
    ['link-broken', 'projects/a.md', 'missing'],
    ['link-broken', 'projects/a.md', 'research/nope'],
    ['link-broken', 'projects/a.md', 'unclosed'],
  ]);
});

test('note-orphan: a note of a linked kind that no other note links to, a merged note\'s links not counted; other kinds never', () => {
  const { write, health } = scratch();
  write('research/linked.md', '# linked\n\nSee [[self]].\n');
  write('research/self.md', '# self\n\n[[self]] and [[{{title}}]]\n');
  write('research/{{title}}.md', '# braces\n');
  write('research/kept.md', '# kept\n');
  write('research/folded.md', '---\nmerged_into: "[[kept]]"\n---\n# folded\n\n[[only]] and [[kept]]\n');
  write('research/only.md', '# only\n\n[[linked]]\n');
  write('research/alone.md', '# alone\n\n[[alone]]\n');
  write('projects/lonely.md', '# lonely\n');
  // folded is merged away, so it is not reported; its links to kept and only do not count, and alone links only itself.
  // A file named like a template variable resolves the link to it, so it is linked.
  assert.deepEqual(strip(health()).filter(([c]) => c === 'note-orphan'), [
    ['note-orphan', 'research/alone.md', ''],
    ['note-orphan', 'research/kept.md', ''],
    ['note-orphan', 'research/only.md', ''],
  ]);
});

test('the summary of a check counts one note and one finding in the singular', () => {
  const report = { date: '2026-12-17', notes: 1, inbox: 0, counts: {}, unreadable: [], notChecked: [] };
  const finding = { id: 'H-00000000', check: 'note-orphan', path: 'research/a.md', detail: '' };
  assert.equal(summary({ ...report, findings: [finding] }), '1 note checked, 1 finding.');
  assert.equal(summary({ ...report, notes: 1200, findings: [] }), '1,200 notes checked, 0 findings.');
});

test('held back: the Health block names a note the session commit holds back for a rule, never its line', async () => {
  const s = scratch();
  writeFileSync(join(s.home, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(s.home, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  try {
    s.write('rules.md', '# Rules\n\n## No payroll\nSkip: #payroll\n');
    s.write('projects/billing.md', '# Billing\n');
    for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'start']]) {
      assert.equal(spawnSync('git', args, { cwd: s.vault }).status, 0);
    }
    s.write('projects/billing.md', '# Billing\n\nPay #payroll now\n');
    s.write('projects/x(y).md', '# X\n\n#payroll\n');
    mkdirSync(s.at('research'), { recursive: true });
    for (let i = 0; i < 20; i++) s.write(`research/n${String(i).padStart(2, '0')}.md`, '# N\n\n#payroll\n');
    const config = s.at('../config');
    mkdirSync(config);
    const { lines } = await healthStep(brain, config, s.vault, today(), [], { client: 'cli' });
    const held = lines.filter((line) => line.includes('Held back'));
    assert.deepEqual([held.length, held[0], held[1], held.at(-1)], [21,
      '- Held back: projects/billing.md (No payroll); its edits stay uncommitted until the line is fixed.',
      '- Held back: projects/x?y?.md (No payroll); its edits stay uncommitted until the line is fixed.',
      '- Held back: 2 more notes; cvault check lists them.']);
    assert.equal(lines.join('\n').includes('Pay #payroll'), false);
    // A vault that keeps no personal data masks a phone number in a name, brackets included.
    s.write('projects/call (212) 555-1234.md', '# Call\n\n#payroll\n');
    const masked = await healthStep({ ...brain, noPersonalData: true }, config, s.vault, today(), [], { client: 'cli' });
    assert.deepEqual(masked.lines.filter((line) => line.includes('projects/call')),
      ['- Held back: projects/call ?.md (No payroll); its edits stay uncommitted until the line is fixed.']);
  } finally {
    vi.unstubAllEnvs();
  }
});

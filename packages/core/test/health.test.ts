import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';
import { check, ensureVault, type HealthConfig, summary } from '../src/index.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
// Noon local time, so the day is 2020-01-01 in every time zone.
const old = new Date(2020, 0, 1, 12);

// A scratch vault and a templates folder with only core.md, so the tests own the pack files.
function scratch(config: HealthConfig = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'second-brain-')));
  dirs.push(home);
  const templates = join(home, 'templates');
  mkdirSync(templates);
  cpSync(join(repo, 'templates/core.md'), join(templates, 'core.md'));
  const vault = ensureVault(join(home, 'brain'), 'config.json', true);
  // The poc/ folder of an older vault, which the checks still read.
  mkdirSync(join(vault, 'poc'));
  const at = (p: string) => join(vault, p);
  const write = (p: string, text: string, time = old) => {
    writeFileSync(at(p), text);
    utimesSync(at(p), time, time);
  };
  const health = () => {
    const r = check(vault, { templates: [], ...config }, templates);
    return { ...r, summary: summary(r) };
  };
  return { home, vault, templates, at, write, health };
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

function fixture(config?: HealthConfig) {
  const s = scratch({ thresholds: { noteLines: 20 }, ...config });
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
  // A flow list over two rows: its key's raw rows would miss the second, so the block counts as broken.
  write('research/flow.md', '---\naliases: [a,\n  b]\n---\n');
  write('research/long.md', `# long\n\n${'- line\n'.repeat(25)}`);
  return s;
}

const strip = (r: ReturnType<typeof check>) => r.findings.map(({ check, path, detail }) => [check, path, detail]).sort((a, b) => a.join().localeCompare(b.join()));

test('the check finds each kind of decay on the first run of the month, changes nothing and prints JSON and a summary', () => {
  const { home, health } = fixture();
  const before = snapshot(home);
  const r = health();
  assert.deepEqual(snapshot(home), before);
  assert.equal(r.cadence, 'monthly');
  assert.equal(r.notes, 13);
  assert.equal(r.inbox, 2);
  assert.deepEqual(strip(r), [
    ['alias-twice', 'people/Sam Lee.md', 'Sammy projects/web-shop.md'],
    ['duplicate', 'people/sam-lee.md', 'people/Sam Lee.md'],
    ['front-matter-broken', 'poc/list.md', ''],
    ['front-matter-broken', 'poc/rule.md', ''],
    ['front-matter-broken', 'research/broken.md', ''],
    ['front-matter-broken', 'research/flow.md', ''],
    ['front-matter-missing', 'daily/2020-01-05.md', 'date'],
    ['front-matter-missing', 'projects/billing.md', 'project'],
    ['front-matter-value', 'people/Riya.md', 'relation: Peer'],
    ['front-matter-value', 'projects/billing.md', 'status: Active'],
    ['inbox-old', 'inbox/scan.pdf', '2020-01-01'],
    ['link-unresolved', 'daily/2020-01-05.md', 'Sam'],
    ['note-long', 'research/long.md', ''],
    ['orphan', 'people/sam-lee.md', ''],
    ['orphan', 'poc/list.md', ''],
    ['orphan', 'poc/rule.md', ''],
    ['orphan', 'research/broken.md', ''],
    ['orphan', 'research/flow.md', ''],
    ['person-quiet', 'people/Riya.md', ''],
    ['person-quiet', 'people/Sam Lee.md', ''],
    ['person-quiet', 'people/sam-lee.md', ''],
    ['person-unknown', 'people/Sam Lee.md', 'Sam'],
    ['project-stale', 'projects/web-shop.md', ''],
    ['task-overdue', 'projects/billing.md', 'Send the draft'],
    ['task-twice', 'projects/billing.md', 'Call Sam projects/web-shop.md'],
    ['task-undated', 'daily/2020-01-05.md', 'Pay it back'],
    ['task-undated', 'projects/billing.md', 'Call Sam'],
  ]);
  const by = (check, path) => r.findings.find((f) => f.check === check && f.path === path);
  assert.equal(by('inbox-old', 'inbox/scan.pdf').id, 'H-bf621042');
  assert.deepEqual(by('front-matter-missing', 'daily/2020-01-05.md'), { id: 'H-e08afbaa', check: 'front-matter-missing', path: 'daily/2020-01-05.md', detail: 'date' });
  assert.equal(r.counts.links, 1);
  assert.equal(r.summary, '13 notes checked (monthly), 27 findings.');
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
  assert.deepEqual(strip(r).filter(([check]) => check === 'person-quiet').map(([, path]) => path), ['people/Riya Rao.md', 'people/riya-rao.md', 'people/Sam Lee.md', 'people/sam-lee.md']);
});

test('an unquoted [[link]] in front matter is a finding, and the quoted form names the person', () => {
  const { write, health } = scratch();
  write('projects/demo.md', [
    '---',
    'project: [[billing]]',
    `team: [O'Neil, [[Riya]], "[[Kim]]", '[[Al]]', [[Doe, Jane]]] # met`,
    'title: Paid $& for [[Sam]]',
    'repos: {a: [[x]]}',
    'keywords: [[[a]], [b, [[c]]]]',
    'pair: [[Anna Lee]], [[Bob]]',
    'price: Paid [EUR] for [[Sam]]',
    'roles: [role: [[a]], b]',
    'maps: [{a: 1, b: [[x]], c: 2}]',
    'done: {a: "[[Riya]]"}',
    'tagged: !!str [[a]]',
    '[[k]]: [[x]]',
    'members:',
    '  - name: [[Bob]]',
    'aliases:',
    '  - "[[Kim]]"',
    "  - '[[Al]]'",
    '# a comment with [[Sam]]',
    'status: [[active]]',
    '---',
  ].join('\n'));
  // A quoted link in people counts, so Riya, with no person note, is unknown.
  write('daily/2020-01-06.md', '---\ndate: 2020-01-06\npeople: ["[[Riya]]"]\nproject: demo\nsource: chat\n---\n');
  const r = health();
  assert.deepEqual(r.findings.filter((f) => f.check === 'front-matter-value' || f.check === 'person-unknown'), [
    { id: 'H-0c0dfe40', check: 'front-matter-value', path: 'projects/demo.md', detail: 'status: [[active]]' },
    { id: 'H-aaed5afe', check: 'front-matter-value', path: 'projects/demo.md', detail: 'project: [[billing]]' },
    { id: 'H-dc477c7b', check: 'front-matter-value', path: 'projects/demo.md', detail: `team: [O'Neil, [[Riya]], "[[Kim]]", '[[Al]]', [[Doe, Jane]]] # met` },
    { id: 'H-37049ff2', check: 'front-matter-value', path: 'projects/demo.md', detail: 'title: Paid $& for [[Sam]]' },
    { id: 'H-a5f6031a', check: 'front-matter-value', path: 'projects/demo.md', detail: 'repos: {a: [[x]]}' },
    { id: 'H-0bab25bb', check: 'front-matter-value', path: 'projects/demo.md', detail: 'keywords: [[[a]], [b, [[c]]]]' },
    { id: 'H-2e4e3935', check: 'front-matter-value', path: 'projects/demo.md', detail: 'pair: [[Anna Lee]], [[Bob]]' },
    { id: 'H-8668208c', check: 'front-matter-value', path: 'projects/demo.md', detail: 'price: Paid [EUR] for [[Sam]]' },
    { id: 'H-6236650b', check: 'front-matter-value', path: 'projects/demo.md', detail: 'roles: [role: [[a]], b]' },
    { id: 'H-5047307f', check: 'front-matter-value', path: 'projects/demo.md', detail: 'maps: [{a: 1, b: [[x]], c: 2}]' },
    { id: 'H-0fcd5bad', check: 'front-matter-value', path: 'projects/demo.md', detail: 'tagged: !!str [[a]]' },
    { id: 'H-2dcd1404', check: 'front-matter-value', path: 'projects/demo.md', detail: '[[k]]: [[x]]' },
    { id: 'H-ca5b7047', check: 'front-matter-value', path: 'projects/demo.md', detail: 'members: - name: [[Bob]]' },
    { id: 'H-fd842830', check: 'person-unknown', path: 'daily/2020-01-06.md', detail: 'Riya' },
  ]);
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
  const missing = r.findings.find((f) => f.check === 'front-matter-missing' && f.path === 'projects/a.sync-conflict-20261209-101500-ABCDEFG.md');
  assert.equal(missing.detail, 'project');
  assert.deepEqual(r.findings.filter((f) => f.fix), []);

  write(`daily/${today()}.md`, `# ${today()}\n\n## Review\n\n### Health\n\n<!-- health {"counts":{}} -->\n`, new Date());
  const later = health();
  assert.equal(later.cadence, 'daily');
  assert.deepEqual(strip(later).filter(([c]) => c === 'conflict-copy'), copies);
});

test('a run after a recorded one in the same week runs only the daily checks, and thresholds override the defaults', () => {
  const two = new Date(Date.now() - 2 * 864e5);
  const quiet = scratch();
  quiet.write('inbox/call.txt', 'call', two);
  quiet.write('projects/billing.md', '# billing\n\n## Tasks\n\n- [ ] Send the draft [due:: 2020-01-02]\n');
  // The check makes nothing the vault lacks.
  rmSync(quiet.at('poc'), { recursive: true });
  assert.deepEqual(strip(quiet.health()), [['orphan', 'projects/billing.md', ''], ['task-overdue', 'projects/billing.md', 'Send the draft']]);
  assert.equal(existsSync(quiet.at('poc')), false);
  quiet.write(`daily/${today()}.md`, `# ${today()}\n\n## Review\n\n### Health\n\n<!-- health {"counts":{"links":0}} -->\n`, new Date());
  const r = quiet.health();
  assert.equal(r.cadence, 'daily');
  assert.deepEqual(r.findings, []);
  assert.deepEqual(Object.keys(r.counts), ['inbox-processed', 'inbox-old', 'conflict-copy', 'front-matter-broken', 'front-matter-missing', 'front-matter-value', 'duplicate', 'alias-twice', 'person-unknown', 'links']);
  assert.deepEqual(r.notChecked, ['weekly checks (on the first run of the week)', 'monthly checks (on the first run of the month)']);

  const strict = scratch({ thresholds: { inboxDays: 1 } });
  mkdirSync(strict.at('inbox/general'));
  strict.write('inbox/general/call.txt', 'call', two);
  strict.write(`daily/${today()}.md`, `# ${today()}\n\n## Review\n\n### Health\n\n<!-- health {"counts":{}} -->\n`, new Date());
  assert.deepEqual(strip(strict.health()), [['inbox-old', 'inbox/general/call.txt', new Date(two - two.getTimezoneOffset() * 60000).toISOString().slice(0, 10)]]);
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

test('a folder project note lacks its project key, and duplicate names across folders are reported', () => {
  const { at, write, health } = scratch();
  for (const d of ['projects/flat', 'projects/big', 'projects/small', 'people/team', 'people/customer']) mkdirSync(at(d));
  write('projects/flat.md', '---\nproject: flat\n---\n# flat\n\nMore.\n');
  write('projects/flat/flat.md', '---\nproject: flat\n---\n# flat\n');
  write('projects/big/big.md', '---\ndate: 2020-01-01\nstatus: active\n---\n# big\n');
  // Another note of the folder is the user's to key: it is reported, not changed.
  write('projects/big/notes.md', '---\ndate: 2020-01-01\n---\n# notes\n');
  write('projects/small/small.md', '---\nproject: small\n---\n# small\n');
  write('projects/small/notes.md', '---\nproject: small\n---\n# notes\n');
  write('people/team/Sam.md', '# Sam\n\nWorks on billing.\n');
  write('people/customer/Sam.md', '# Sam\n');
  mkdirSync(at('people/team#1'));
  write('people/team#1/Kim.md', '# Kim\n\nWorks on billing.\n');
  write('people/Kim.md', '# Kim\n');
  // An active folder project is stale only when no note of its folder has a recent dated line; another note's status counts not.
  mkdirSync(at('projects/live'));
  write('projects/live/live.md', '---\nproject: live\nstatus: active\n---\n# live\n');
  write('projects/live/log.md', `---\nproject: live\nstatus: active\n---\n- ${today()} Shipped\n`);
  write('projects/small/plan.md', '---\nproject: small\nstatus: active\n---\n# plan\n');
  const r = health();
  const pick = (check, detail) => r.findings.filter((f) => f.check === check && (!detail || f.detail === detail)).map(({ path, detail: d }) => [path, d]);
  assert.deepEqual(pick('project-stale').map(([p]) => p), ['projects/big/big.md']);
  assert.deepEqual(pick('front-matter-missing', 'project'), [
    ['projects/big/big.md', 'project'],
    ['projects/big/notes.md', 'project'],
  ]);
  // notes.md in two folders is no duplicate.
  assert.deepEqual(pick('duplicate'), [
    ['people/Kim.md', 'people/team#1/Kim.md'],
    ['people/customer/Sam.md', 'people/team/Sam.md'],
    ['projects/flat/flat.md', 'projects/flat.md'],
  ]);
});

test('a derived note with derived_from in career/, such as a digest, gets no front-matter-missing finding', () => {
  const { write, health, vault } = scratch();
  mkdirSync(join(vault, 'career/digests'), { recursive: true });
  write('career/digests/2026-10.md', '---\nderived_from: wins 2026-10\n---\n# Update for October 2026\n');
  // derived_from outside career/ and views/ counts for nothing.
  write('research/plain.md', '---\nderived_from: wins 2026-10\n---\n# Plain\n');
  const missing = health().findings.filter((f) => f.check === 'front-matter-missing').map((f) => [f.path, f.detail]);
  assert.deepEqual(missing, [['research/plain.md', 'date'], ['research/plain.md', 'people'], ['research/plain.md', 'project'], ['research/plain.md', 'source']]);
});

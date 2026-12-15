import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { answerNo, answerYes, check, ensureVault, type HealthConfig, previewAnswer, previewUndo, summary, undo } from '../src/index.ts';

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
  const s = scratch({ templates: ['crm'], thresholds: { noteLines: 20 }, ...config });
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
  // A flow list over two rows: a change of its one row would drop the second, so the block counts as broken.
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
  assert.deepEqual(by('front-matter-missing', 'daily/2020-01-05.md').change, [{ op: 'add', path: 'daily/2020-01-05.md', line: 'date: 2020-01-05' }]);
  assert.equal(by('front-matter-missing', 'daily/2020-01-05.md').fix, undefined);
  assert.equal(by('front-matter-missing', 'daily/2020-01-05.md').ask, 'Add "date: 2020-01-05" to the front matter of daily/2020-01-05.md?');
  assert.deepEqual(by('duplicate', 'people/sam-lee.md').change, [
    { op: 'change', path: 'people/Sam Lee.md', from: 'aliases: [Sammy]', to: 'aliases: ["Sammy", "sam-lee"]' },
    { op: 'add', path: 'people/sam-lee.md', line: 'merged_into: "[[Sam Lee]]"' },
  ]);
  assert.equal(by('person-unknown', 'people/Sam Lee.md').ask, 'Add the alias "Sam" to people/Sam Lee.md?');
  assert.equal(r.counts.links, 1);
  assert.equal(r.summary, '13 notes checked (monthly), 27 findings, 0 fixes without a yes, 8 questions.');
  assert.equal(health().findings.map((f) => f.id).join(), r.findings.map((f) => f.id).join());
});

test('a merge keeps an alias row\'s comment, and a Log line counts before the date of the last edit', () => {
  const { write, health } = scratch();
  // No front matter date and edited today: only the Log line tells when the person was last in touch.
  write('people/Sam Lee.md', '---\naliases: [Sam] # preferred nickname\n---\n# Sam Lee\n\n## Log\n\n- 2020-01-01 Met\n', new Date());
  write('people/sam-lee.md', '---\naliases: # nicknames\nrelation: Peer # from HR\n---\n# sam lee\n');
  write('people/Riya Rao.md', '---\naliases: # none yet\n---\n# Riya Rao\n');
  write('people/riya-rao.md', '# riya rao\n');
  const r = health();
  const merge = (path) => r.findings.find((f) => f.check === 'duplicate' && f.path === path).change[0];
  assert.deepEqual(merge('people/riya-rao.md'), { op: 'change', path: 'people/Riya Rao.md', from: 'aliases: # none yet', to: 'aliases: ["riya-rao"] # none yet' });
  assert.deepEqual(r.findings.find((f) => f.check === 'duplicate' && f.path === 'people/sam-lee.md').change, [
    { op: 'change', path: 'people/Sam Lee.md', from: 'aliases: [Sam] # preferred nickname', to: 'aliases: ["Sam", "sam-lee"] # preferred nickname' },
    { op: 'add', path: 'people/sam-lee.md', line: 'merged_into: "[[Sam Lee]]"' },
  ]);
  assert.deepEqual(r.findings.find((f) => f.check === 'front-matter-value').change, [{ op: 'change', path: 'people/sam-lee.md', from: 'relation: Peer # from HR', to: 'relation: peer # from HR' }]);
  assert.deepEqual(strip(r).filter(([check]) => check === 'person-quiet').map(([, path]) => path), ['people/Riya Rao.md', 'people/riya-rao.md', 'people/Sam Lee.md', 'people/sam-lee.md']);
});

test('an unquoted [[link]] in front matter is a question to quote it, and the quoted form names the person', () => {
  const { write, health } = scratch({ templates: ['crm'] });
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
  const ask = (key) => `Quote the links in ${key} of projects/demo.md, so Obsidian shows them as links?`;
  const change = (from, to) => [{ op: 'change', path: 'projects/demo.md', from, to }];
  assert.deepEqual(r.findings.filter((f) => f.check === 'front-matter-value' || f.check === 'person-unknown'), [
    { id: 'H-0c0dfe40', check: 'front-matter-value', path: 'projects/demo.md', detail: 'status: [[active]]' },
    { id: 'H-aaed5afe', check: 'front-matter-value', path: 'projects/demo.md', detail: 'project: [[billing]]', ask: ask('project'), change: change('project: [[billing]]', 'project: "[[billing]]"') },
    {
      id: 'H-dc477c7b',
      check: 'front-matter-value',
      path: 'projects/demo.md',
      detail: `team: [O'Neil, [[Riya]], "[[Kim]]", '[[Al]]', [[Doe, Jane]]] # met`,
      ask: ask('team'),
      change: change(`team: [O'Neil, [[Riya]], "[[Kim]]", '[[Al]]', [[Doe, Jane]]] # met`, `team: [O'Neil, "[[Riya]]", "[[Kim]]", '[[Al]]', "[[Doe, Jane]]"] # met`),
    },
    { id: 'H-37049ff2', check: 'front-matter-value', path: 'projects/demo.md', detail: 'title: Paid $& for [[Sam]]', ask: ask('title'), change: change('title: Paid $& for [[Sam]]', 'title: "Paid $& for [[Sam]]"') },
    // A map, a nested list or a tag around a link would change its type or break the YAML when quoted: no question.
    { id: 'H-a5f6031a', check: 'front-matter-value', path: 'projects/demo.md', detail: 'repos: {a: [[x]]}' },
    { id: 'H-0bab25bb', check: 'front-matter-value', path: 'projects/demo.md', detail: 'keywords: [[[a]], [b, [[c]]]]' },
    // Two links written as a list without its brackets become the list of two.
    { id: 'H-2e4e3935', check: 'front-matter-value', path: 'projects/demo.md', detail: 'pair: [[Anna Lee]], [[Bob]]', ask: ask('pair'), change: change('pair: [[Anna Lee]], [[Bob]]', 'pair: ["[[Anna Lee]]", "[[Bob]]"]') },
    { id: 'H-8668208c', check: 'front-matter-value', path: 'projects/demo.md', detail: 'price: Paid [EUR] for [[Sam]]', ask: ask('price'), change: change('price: Paid [EUR] for [[Sam]]', 'price: "Paid [EUR] for [[Sam]]"') },
    { id: 'H-6236650b', check: 'front-matter-value', path: 'projects/demo.md', detail: 'roles: [role: [[a]], b]' },
    { id: 'H-5047307f', check: 'front-matter-value', path: 'projects/demo.md', detail: 'maps: [{a: 1, b: [[x]], c: 2}]' },
    { id: 'H-0fcd5bad', check: 'front-matter-value', path: 'projects/demo.md', detail: 'tagged: !!str [[a]]' },
    // A key holding a link gets no Ask, so the Health block names no link.
    { id: 'H-2dcd1404', check: 'front-matter-value', path: 'projects/demo.md', detail: '[[k]]: [[x]]' },
    { id: 'H-ca5b7047', check: 'front-matter-value', path: 'projects/demo.md', detail: 'members: - name: [[Bob]]' },
    { id: 'H-fd842830', check: 'person-unknown', path: 'daily/2020-01-06.md', detail: 'Riya' },
  ]);
});

test('each sync conflict copy is named with its note on every run, gets no fix or question, and nothing changes', () => {
  const { home, at, write, health } = scratch();
  for (const d of ['inbox/general', 'inbox/skipped', 'archive/2026-12-01']) mkdirSync(at(d), { recursive: true });
  write('projects/a.md', '# a\n');
  // The project note's own name would be a fix without a yes, were it not a copy.
  write('projects/a.sync-conflict-20261209-101500-ABCDEFG.md', '---\ndate: 2020-01-01\npeople: []\nsource: chat\n---\n# a\n');
  write("people/Sam (Sam's conflicted copy 2026-12-09).md", '# Sam\n');
  write("people/Sam (Sam's conflicted copy 2026-12-09) (1).md", '# Sam\n');
  // The longer note of a duplicate pair is the one kept: a merge into the copy would be a question, were it not a copy.
  write('people/Lee.md', '---\naliases: [Sam Lee]\n---\n# Lee\n');
  write('people/Lee.sync-conflict-20261209-101500-ABCDEFG.md', '---\naliases: [Lee, Sam Lee]\n---\n# Lee\n\nMore.\n');
  write('research/r (conflicted copy 2026-12-09 101500).md', '# r\n');
  write('research/scan.sync-conflict-20261209-101500-ABCDEFG.pdf', 'pdf');
  write('daily/2026-12-09 (Conflicted copy My iPhone (2) 202612091015).md', '# 2026-12-09\n');
  // An old inbox file would be a question to archive it, were it not a copy or the file a copy copies.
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
  assert.deepEqual(r.findings.filter((f) => f.fix || f.ask), []);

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
  assert.deepEqual(Object.keys(r.counts), ['inbox-processed', 'inbox-old', 'conflict-copy', 'front-matter-broken', 'front-matter-missing', 'front-matter-value', 'duplicate', 'alias-twice', 'person-unknown', 'links', 'line-pattern']);
  assert.deepEqual(r.notChecked, ['weekly checks (on the first run of the week)', 'monthly checks (on the first run of the month)', 'people in owe, wait and people (crm pack off)']);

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

test('a Lines rule reports each line of a matching note that does not fit its pattern, by number and never by text', () => {
  const s = scratch();
  s.write('rules.md', [
    '# Rules', '', '## Your rules', '', '### Pointers only', 'Only ids go into ticket notes.', 'Lines: projects/**/tickets.md - [A-Z]+-\\d+', '',
    '### Broken', 'Lines: people/*.md (', '',
    '### Escape', 'Lines: research/*.md [A-Z]+)|(.*', '',
    '### Rule', 'Lines: poc/*.md - .*', '',
  ].join('\n'));
  // A --- rule at the top is no front matter, so the text between the rules is checked.
  s.write('poc/rule.md', '---\nsecret text\n---\n- ok\n');
  mkdirSync(s.at('projects/web-shop'));
  s.write('projects/web-shop/tickets.md', ['---', 'date: 2020-01-01', '---', '- SHOP-1  ', '', '- SHOP-2 the client wants a refund', '- shop-3', '- SHOP-4'].join('\n'));
  s.write('projects/tickets.md', '- secret text\n');
  s.write('research/tickets.md', '- secret text\n');
  const before = snapshot(s.home);
  const r = s.health();
  assert.deepEqual(snapshot(s.home), before);
  assert.deepEqual(strip(r).filter(([c]) => c === 'line-pattern'), [
    ['line-pattern', 'poc/rule.md', 'line 1, rule Rule'],
    ['line-pattern', 'poc/rule.md', 'line 2, rule Rule'],
    ['line-pattern', 'poc/rule.md', 'line 3, rule Rule'],
    ['line-pattern', 'projects/tickets.md', 'line 1, rule Pointers only'],
    ['line-pattern', 'projects/web-shop/tickets.md', 'line 6, rule Pointers only'],
    ['line-pattern', 'projects/web-shop/tickets.md', 'line 7, rule Pointers only'],
  ]);
  assert.deepEqual(r.unreadable, [
    'rules.md (the Lines pattern of rule "Broken" is no regular expression)',
    'rules.md (the Lines pattern of rule "Escape" is no regular expression)',
  ]);
  assert.doesNotMatch(JSON.stringify(r), /secret|refund|shop-3/);
});

test('a folder project note gets a question to add its project key, and duplicate names across folders are reported', () => {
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
  // A path a [[link]] cannot carry gets no merge question.
  mkdirSync(at('people/team#1'));
  write('people/team#1/Kim.md', '# Kim\n\nWorks on billing.\n');
  write('people/Kim.md', '# Kim\n');
  // An active folder project is stale only when no note of its folder has a recent dated line; another note's status counts not.
  mkdirSync(at('projects/live'));
  write('projects/live/live.md', '---\nproject: live\nstatus: active\n---\n# live\n');
  write('projects/live/log.md', `---\nproject: live\nstatus: active\n---\n- ${today()} Shipped\n`);
  write('projects/small/plan.md', '---\nproject: small\nstatus: active\n---\n# plan\n');
  const r = health();
  const pick = (check, detail) => r.findings.filter((f) => f.check === check && (!detail || f.detail === detail)).map(({ path, detail: d, fix, change }) => [path, d, fix ?? null, change ?? null]);
  assert.deepEqual(pick('project-stale').map(([p]) => p), ['projects/big/big.md']);
  assert.deepEqual(pick('front-matter-missing', 'project'), [
    ['projects/big/big.md', 'project', null, [{ op: 'add', path: 'projects/big/big.md', line: 'project: big' }]],
    ['projects/big/notes.md', 'project', null, null],
  ]);
  // The merge links the kept note by its path, as another note has its name; notes.md in two folders is no duplicate.
  assert.deepEqual(pick('duplicate'), [
    ['people/Kim.md', 'people/team#1/Kim.md', null, null],
    ['people/customer/Sam.md', 'people/team/Sam.md', null, [{ op: 'add', path: 'people/customer/Sam.md', line: 'merged_into: "[[people/team/Sam]]"' }]],
    ['projects/flat/flat.md', 'projects/flat.md', null, [{ op: 'add', path: 'projects/flat/flat.md', line: 'merged_into: "[[projects/flat]]"' }]],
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

// Run as root, a folder without write permission still takes files, so the failures below cannot be made.
const root = process.getuid?.() === 0;

test('a yes writes its record and Done lines before its change: a daily note it cannot write leaves every note as it was', { skip: root }, async () => {
  const { home, vault, templates, at, write } = scratch();
  write('projects/web.md', '---\nstatus: active\n---\n# web\n');
  const { id } = check(vault, { templates: [] }, templates).findings.find((f) => f.check === 'front-matter-missing' && f.ask)!;
  chmodSync(at('daily'), 0o555);
  try {
    await expect(answerYes(home, vault, { templates: [] }, templates, id, '2026-12-14', { client: 'test' })).rejects.toThrow();
  } finally {
    chmodSync(at('daily'), 0o755);
  }
  assert.equal(readFileSync(at('projects/web.md'), 'utf8'), '---\nstatus: active\n---\n# web\n');
});

test('undo goes on with the other moves when its first move back fails after its check passed', { skip: root }, async () => {
  const { home, vault, at } = scratch();
  const id = 'H-0000000f';
  mkdirSync(at('inbox/web'));
  mkdirSync(at('archive/2026-12-01/web'), { recursive: true });
  writeFileSync(at('archive/2026-12-01/b.txt'), 'b');
  writeFileSync(at('archive/2026-12-01/web/a.txt'), 'a');
  // Newest first: the move of web/a.txt, whose folder takes no file, is reversed first.
  writeFileSync(at('daily/2026-12-01.md'), [
    '# 2026-12-01', '', '## Review', '', '### Health', '',
    `- Done ${id}: moved "inbox/b.txt" to "archive/2026-12-01/b.txt"`,
    `- Done ${id}: moved "inbox/web/a.txt" to "archive/2026-12-01/web/a.txt"`, '',
  ].join('\n'));
  chmodSync(at('inbox/web'), 0o555);
  try {
    await expect(undo(home, vault, id, '2026-12-14', { client: 'test' })).rejects.toThrow(/moved archive\/2026-12-01\/b\.txt back to inbox\/b\.txt; but not reversed/);
  } finally {
    chmodSync(at('inbox/web'), 0o755);
  }
  assert.equal(readFileSync(at('inbox/b.txt'), 'utf8'), 'b');
  assert.equal(existsSync(at('archive/2026-12-01/web/a.txt')), true);
});

test('an undo records its moves back in one empty commit before its record', async () => {
  const { home, vault, at } = scratch();
  // A git identity and config of the scratch folder's own: never the real ones.
  writeFileSync(join(home, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  const git = (...args: string[]) => spawnSync('git', args, { cwd: vault, encoding: 'utf8' }).stdout;
  try {
    const id = 'H-00000010';
    mkdirSync(at('archive/2026-12-01'), { recursive: true });
    writeFileSync(at('archive/2026-12-01/b.txt'), 'b');
    writeFileSync(at('archive/2026-12-01/c.txt'), 'c');
    writeFileSync(at('daily/2026-12-01.md'), [
      '# 2026-12-01', '', '## Review', '', '### Health', '',
      `- Done ${id}: moved "inbox/b.txt" to "archive/2026-12-01/b.txt"`,
      `- Done ${id}: moved "inbox/c.txt" to "archive/2026-12-01/c.txt"`, '',
    ].join('\n'));
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    await undo(home, vault, id, '2026-12-14', { client: 'test' });
    assert.deepEqual(git('log', '--format=%s').trim().split('\n'), ['test: view daily/2026-12-14.md', 'test: move 2 archived files back to inbox', 'init']);
    assert.equal(git('show', '--name-only', '--format=', 'HEAD~1'), '');
  } finally {
    vi.unstubAllEnvs();
  }
});

test('a Health heading with a block id holds the Done lines undo reads', () => {
  const { home, vault, at } = scratch();
  writeFileSync(at('daily/2026-12-01.md'), ['# 2026-12-01', '', '## Review ^r1a2b3', '', '### Health ^h1a2b3c', '', '- Done H-0000000e: moved "inbox/b.txt" to "archive/2026-12-01/b.txt"', ''].join('\n'));
  assert.deepEqual(previewUndo(home, vault, 'H-0000000e', '2026-12-14').steps, [{ moved: 'inbox/b.txt', to: 'archive/2026-12-01/b.txt' }]);
});

test('a no on a later day refuses a yes after it', async () => {
  const { home, vault, templates, at, write } = scratch();
  write('projects/web.md', '---\nstatus: active\n---\n# web\n');
  const { id } = check(vault, { templates: [] }, templates).findings.find((f) => f.check === 'front-matter-missing' && f.ask)!;
  previewAnswer(home, vault, { templates: [] }, templates, id, '2026-12-14');
  await answerNo(home, vault, { templates: [] }, templates, id, '2026-12-15', { client: 'test' });
  await expect(answerYes(home, vault, { templates: [] }, templates, id, '2026-12-16', { client: 'test' })).rejects.toThrow(`refused: ${id} was answered no`);
  assert.equal(readFileSync(at('projects/web.md'), 'utf8'), '---\nstatus: active\n---\n# web\n');
});

test('an archive move whose Done line has no place in the daily note leaves the file in inbox/', async () => {
  const { home, vault, templates, at, write } = scratch();
  write('inbox/a.txt', 'a');
  const { id } = check(vault, { templates: [] }, templates).findings.find((f) => f.check === 'inbox-old')!;
  // An open fence: the Health block the record would go under is inside code.
  writeFileSync(at('daily/2026-12-14.md'), '# 2026-12-14\n\n```\n');
  await expect(answerYes(home, vault, { templates: [] }, templates, id, '2026-12-14', { client: 'test' })).rejects.toThrow();
  assert.equal(readFileSync(at('inbox/a.txt'), 'utf8'), 'a');
  assert.equal(existsSync(at('archive')) && readdirSync(at('archive'), { recursive: true }).length > 0, false);
});

// Holds the vault lock of `home` and runs `change` before it lets the lock go, so the change lands between an edit's
// computation and its check under the lock.
function holdLock(home: string, change: () => void) {
  const lock = join(home, 'vault.lock');
  writeFileSync(lock, `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  setTimeout(() => {
    change();
    rmSync(lock);
  }, 200);
}

test('an archive move is refused when the file changes while the yes waits for the lock, even at the same size and time', async () => {
  const { home, vault, templates, at, write } = scratch();
  write('inbox/a.txt', 'a');
  const { id } = check(vault, { templates: [] }, templates).findings.find((f) => f.check === 'inbox-old')!;
  holdLock(home, () => write('inbox/a.txt', 'b'));
  await expect(answerYes(home, vault, { templates: [] }, templates, id, '2026-12-14', { client: 'test', wait: 5000 }))
    .rejects.toThrow(`the question ${id} changed after it was read; run it again`);
  assert.equal(readFileSync(at('inbox/a.txt'), 'utf8'), 'b');
});

test('undo is refused when the archived file changes while it waits for the lock', async () => {
  const { home, vault, at } = scratch();
  mkdirSync(at('archive/2026-12-01'), { recursive: true });
  writeFileSync(at('archive/2026-12-01/b.txt'), 'b');
  writeFileSync(at('daily/2026-12-01.md'), ['# 2026-12-01', '', '## Review', '', '### Health', '', '- Done H-0000000d: moved "inbox/b.txt" to "archive/2026-12-01/b.txt"', ''].join('\n'));
  holdLock(home, () => writeFileSync(at('archive/2026-12-01/b.txt'), 'c'));
  await expect(undo(home, vault, 'H-0000000d', '2026-12-14', { client: 'test', wait: 5000 }))
    .rejects.toThrow('the changes of H-0000000d changed after they were read; run it again');
  assert.equal(readFileSync(at('archive/2026-12-01/b.txt'), 'utf8'), 'c');
  assert.equal(existsSync(at('inbox/b.txt')), false);
});

test('undo reverses the change of a merge that landed and passes over the one that did not', async () => {
  const { home, vault, at } = scratch();
  writeFileSync(at('projects/web.md'), '---\nstatus: active\npeople: []\n---\n# web\n');
  writeFileSync(at('daily/2026-12-01.md'), ['# 2026-12-01', '', '## Review', '', '### Health', '',
    '- Done H-0000000c: added "people: []" to "projects/web.md"', '- Done H-0000000c: added "source: chat" to "projects/web.md"', ''].join('\n'));
  assert.deepEqual(await undo(home, vault, 'H-0000000c', '2026-12-14', { client: 'test' }), ['reversed in projects/web.md', 'recorded H-0000000c: no in daily/2026-12-14.md']);
  assert.equal(readFileSync(at('projects/web.md'), 'utf8'), '---\nstatus: active\n---\n# web\n');
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { brief, briefText, openItems, rebuild, related, sync, timeline } from '../src/index.ts';
import { reading } from '../src/query.ts';

const golden = fileURLToPath(new URL('../../../test/golden/second-brain/ask/vault', import.meta.url));

// One scratch config folder holds the index of the golden ask vault: no test reaches the real config or vault.
let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'index-query-'));
  rebuild(golden, home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

// The records of the golden ask vault, by their provisional ids: projects/web-shop.md unless named.
const decisionPaylane = 'h:0bf454a6a4001f696e0aa888aecd14580d8a137a'; // line 7, 2026-11-20
const decisionLeipzig = 'h:f99119b186d463444b768848e2d6ffbf05a3fe66'; // line 8, 2026-11-27
const owedTestPlan = 'h:845df6ae0f1e24d9f867695e60cc77e0f8d368fa'; // line 16, open, due 2026-12-12
const owedVisit = 'h:71aecb9548670a3857f46f34d0463da2fae96a85'; // line 17, done 2026-12-02
const owedNotes = 'h:74162b4b0b8bf621f230e1a4f264c56cfb780075'; // line 18, open, no date
const logRepo = 'h:34b477f2e06509718eb89ec8f31e9652127f0642'; // line 22, 2026-11-30
const logSandbox = 'h:abdc580c3ec2fe3b7b0df8b985d68fd43c1bda89'; // line 23, 2026-12-03
const logRefunds = 'h:60847cfb6e83ef7ff89ecb3485e253239b08ce3c'; // line 24, 2026-12-05
const logNext = 'h:7543f378a20fec4d076c2d36405e9feee641f822'; // line 25, 2026-12-05
const taskRefund = 'h:fa0016281309dc5663a7fc3d74434b9e9a328e06'; // line 29, open, no date
const taskSandbox = 'h:ab29097faf34e6fd9627ce6b9b09925c3fe1cec3'; // line 30, done 2026-12-03
const winSandbox = 'h:e686381e798041ac077d627412860dfa9973fd70'; // daily/2026-12-05.md line 5, 2026-12-05

const ids = (list: { id: string }[]) => list.map((entry) => entry.id);

test('related depth 2: the records and notes within two links of web-shop, nearest first', () => {
  const found = related(home, 'projects/web-shop.md', 2);
  expect(found.map(({ id, depth, type }) => [depth, type, id])).toEqual([
    // Its records, and Sam Lee, whom its commitments link to.
    ...[decisionPaylane, logRepo, logRefunds, owedVisit, owedNotes, logNext, owedTestPlan, taskSandbox, logSandbox,
      decisionLeipzig, taskRefund].map((id) => [1, 'record', id]),
    [1, 'note', 'people/Sam Lee.md'],
    // goals.md links to Sam Lee. The win of daily/2026-12-05.md shares only a source with a log line, and a traversal
    // skips sources.
    [2, 'note', 'goals.md'],
  ]);
  expect(found.find((node) => node.id === logNext)).toEqual({
    id: logNext, depth: 1, type: 'record', kind: 'log', note: 'projects/web-shop.md', line: 25,
    text: '2026-12-05 Next step: fix the refund call, then send Sam Lee the checkout test plan.',
  });
  expect(found.find((node) => node.id === 'goals.md')).toEqual({
    id: 'goals.md', depth: 2, type: 'note', kind: 'goals', note: 'goals.md', line: null, text: 'goals',
  });
  // A note by its name, a record by its id: one link from a commitment reaches its note and Sam Lee.
  expect(related(home, 'web-shop', 2)).toEqual(found);
  expect(ids(related(home, owedVisit, 1))).toEqual(['people/Sam Lee.md', 'projects/web-shop.md']);
  expect(() => related(home, 'billing', 1)).toThrow('no note or record is named billing');
});

test('related: a name without a note is a node, and the start is never one', () => {
  const vault = mkdtempSync(join(tmpdir(), 'index-query-vault-'));
  const config = mkdtempSync(join(tmpdir(), 'index-query-'));
  try {
    mkdirSync(join(vault, 'projects'));
    writeFileSync(join(vault, 'projects', 'a.md'), '---\norg: Acme\n---\n# A\n\n## Tasks\n\n- [ ] Call back (source: chat) ^t1\n');
    writeFileSync(join(vault, 'projects', 'b.md'), '---\norg: Acme\n---\n# B\n\nSee [[a]].\n');
    rebuild(vault, config);
    expect(related(config, 'projects/a.md', 2).map(({ id, depth, type }) => [depth, type, id])).toEqual([
      [1, 'name', 'Acme'], [1, 'note', 'projects/b.md'], [1, 'record', 't1'],
    ]);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('timeline order: dated records oldest first, then by note and line, without the undated ones', () => {
  expect(ids(timeline(home))).toEqual([
    decisionPaylane, decisionLeipzig, logRepo, owedVisit, logSandbox, taskSandbox, winSandbox, logRefunds, logNext,
    owedTestPlan,
  ]);
  // The records that link to Sam Lee, by name or path; bounds and kinds narrow them.
  expect(ids(timeline(home, { person: 'Sam Lee' }))).toEqual([owedVisit, owedTestPlan]);
  expect(ids(timeline(home, { person: 'people/sam lee.md', since: '2026-12-03' }))).toEqual([owedTestPlan]);
  expect(ids(timeline(home, { kinds: ['decision', 'achievement'], until: '2026-12-05', limit: 2 })))
    .toEqual([decisionPaylane, decisionLeipzig]);
  expect(timeline(home, { person: 'Riya Patel' })).toEqual([]);
});

test('open items: open tasks and commitments by due date, the undated ones last', () => {
  const open = openItems(home);
  expect(ids(open)).toEqual([owedTestPlan, owedNotes, taskRefund]);
  expect(open[0]).toEqual({
    id: owedTestPlan, kind: 'commitment', note: 'projects/web-shop.md', line: 16, heading: 'Commitments',
    text: 'Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12]', state: 'open', occurred_on: '2026-12-12',
    due: '2026-12-12', completed_on: null,
  });
  expect(ids(openItems(home, { kinds: ['task'] }))).toEqual([taskRefund]);
  expect(ids(openItems(home, { person: 'Sam Lee', limit: 1 }))).toEqual([owedTestPlan]);
});

test('brief fixed date: what is due, done and dated around 2026-12-06', () => {
  const summary = brief(home, golden, '2026-12-06');
  expect({ ...summary, overdue: ids(summary.overdue), today: ids(summary.today), week: ids(summary.week),
    done: ids(summary.done), events: ids(summary.events) }).toEqual({
    date: '2026-12-06', overdue: [], today: [], week: [owedTestPlan], done: [owedVisit, taskSandbox],
    events: [logRepo, logSandbox, winSandbox, logRefunds, logNext], open: { task: 1, commitment: 2 },
    people: null, review: null, questions: [], meetings: [], unreadable: [],
  });
  expect(briefText(summary)).toBe(`Brief for 2026-12-06
Overdue: none
Due today: none
Due in the next 7 days: 1
  projects/web-shop.md:16 ${owedTestPlan} Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12]
Done in the last 7 days: 2
  projects/web-shop.md:17 ${owedVisit} Book the warehouse visit [owe:: [[Sam Lee]]] [completion:: 2026-12-02]
  projects/web-shop.md:30 ${taskSandbox} Wire the Paylane sandbox into the checkout [completion:: 2026-12-03]
Events in the last 7 days: 5
  projects/web-shop.md:22 ${logRepo} 2026-11-30 Set up the checkout repository.
  projects/web-shop.md:23 ${logSandbox} 2026-12-03 Wired the Paylane sandbox into the checkout.
  daily/2026-12-05.md:5 ${winSandbox} 2026-12-05 Card payments pass in the Paylane sandbox [kind:: delivery] [project:: web-shop]
  projects/web-shop.md:24 ${logRefunds} 2026-12-05 Card payments pass in the sandbox; refunds fail with a 422.
  projects/web-shop.md:25 ${logNext} 2026-12-05 Next step: fix the refund call, then send Sam Lee the checkout test plan.
Open tasks: 1, open commitments: 2
Review: none
Open Health questions: none
Meetings with notes in the last 7 days: none`);
  // The due buckets move with the date: due on it, then overdue after it.
  expect(ids(brief(home, golden, '2026-12-12').today)).toEqual([owedTestPlan]);
  expect(ids(brief(home, golden, '2026-12-13').overdue)).toEqual([owedTestPlan]);
  expect(ids(brief(home, golden, '2026-12-04').week)).toEqual([]);
});

test('brief: a task with a completion date counts as done only while its box is ticked', () => {
  const vault = mkdtempSync(join(tmpdir(), 'index-query-vault-'));
  const config = mkdtempSync(join(tmpdir(), 'index-query-'));
  try {
    mkdirSync(join(vault, 'projects'));
    writeFileSync(join(vault, 'projects', 'a.md'), ['# A', '', '## Tasks', '',
      '- [x] Ship it [completion:: 2026-12-05] (source: chat) ^t1',
      '- [ ] Unticked again [completion:: 2026-12-05] (source: chat) ^t2',
      '- [-] Dropped [completion:: 2026-12-05] (source: chat) ^t3', ''].join('\n'));
    rebuild(vault, config);
    const summary = brief(config, vault, '2026-12-06');
    expect([ids(summary.done), summary.open]).toEqual([['t1'], { task: 1, commitment: 0 }]);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('brief people: with the crm consent, who has had no Log line for 14 days, or 30 for a stakeholder', () => {
  const vault = mkdtempSync(join(tmpdir(), 'index-query-vault-'));
  const config = mkdtempSync(join(tmpdir(), 'index-query-'));
  const person = (name: string, relation: string, ...log: string[]) => writeFileSync(join(vault, 'people', `${name}.md`),
    ['---', `relation: ${relation}`, '---', `# ${name}`, '', '## Log', '', ...log.map((date) => `- ${date} Met about the plan (source: chat)`), ''].join('\n'));
  try {
    mkdirSync(join(vault, 'people'));
    person('Ann', 'manager', '2026-11-20', '2026-11-29');
    person('Bo', 'report', '2026-11-30');
    person('Cy', 'stakeholder');
    person('Dee', 'stakeholder', '2026-11-14');
    person('Eli', 'peer');
    // A line after the date is no contact before it.
    person('Fay', 'report', '2026-12-20');
    rebuild(vault, config);
    expect(brief(config, vault, '2026-12-13').people).toBeNull();
    writeFileSync(join(config, 'config.json'), JSON.stringify({ vault, templates: ['crm'] }));
    expect(brief(config, vault, '2026-12-13').people).toBeNull();
    writeFileSync(join(config, 'config.json'), JSON.stringify({ vault, templates: ['crm'], consent: { crm: '2026-12-01' } }));
    const summary = brief(config, vault, '2026-12-13');
    expect(summary.people).toEqual([
      { note: 'people/Ann.md', relation: 'manager', last: '2026-11-29' },
      { note: 'people/Cy.md', relation: 'stakeholder', last: null },
      { note: 'people/Fay.md', relation: 'report', last: null },
    ]);
    expect(briefText(summary).split('\n').slice(-4)).toEqual([
      'People to be in touch with: 3', '  people/Ann.md manager, last log 2026-11-29', '  people/Cy.md stakeholder, last log none',
      '  people/Fay.md report, last log none',
    ]);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('reading: each read of a query sees the index as the query began, though a sync commits in between', () => {
  const vault = mkdtempSync(join(tmpdir(), 'index-query-vault-'));
  const config = mkdtempSync(join(tmpdir(), 'index-query-'));
  const task = (due: string) => writeFileSync(join(vault, 'projects', 'a.md'),
    ['# A', '', '## Tasks', '', `- [ ] Ship it [due:: ${due}] (source: chat) ^t1`, ''].join('\n'));
  try {
    mkdirSync(join(vault, 'projects'));
    task('2026-12-05');
    rebuild(vault, config);
    const dues = reading(config, (db) => {
      const due = () => db.prepare("SELECT due FROM items WHERE id = 't1'").get()!.due;
      const before = due();
      task('2026-12-06');
      sync(vault, config);
      return [before, due()];
    });
    expect(dues).toEqual(['2026-12-05', '2026-12-05']);
    expect(ids(brief(config, vault, '2026-12-06').today)).toEqual(['t1']);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('brief 9999-12-25: the next 7 days end at 9999-12-31', () => {
  const vault = mkdtempSync(join(tmpdir(), 'index-query-vault-'));
  const config = mkdtempSync(join(tmpdir(), 'index-query-'));
  try {
    mkdirSync(join(vault, 'projects'));
    writeFileSync(join(vault, 'projects', 'a.md'), ['# A', '', '## Tasks', '',
      '- [ ] Ship it [due:: 9999-12-26] (source: chat) ^t1', ''].join('\n'));
    rebuild(vault, config);
    expect(ids(brief(config, vault, '9999-12-25').week)).toEqual(['t1']);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

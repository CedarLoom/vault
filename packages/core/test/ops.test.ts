import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  addAchievement, addCommitment, addDecision, addLog, addMeeting, addTask, ConflictError, read, RuleError, ShapeError,
  type VaultEvent,
} from '../src/index.ts';

// A scratch config folder and vault per test: never the real ones.
let dir: string;
let vault: string;
let home: string;
const path = 'projects/billing.md';
const note = () => readFileSync(join(vault, path), 'utf8');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ops-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  mkdirSync(home);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const id = (text: string) => / \^([a-z0-9]+)$/.exec(text)![1];

test('task add writes the task line under ## Tasks, creating the heading when missing', async () => {
  writeFileSync(join(vault, path), '# Billing\n\nIntro.\n');
  const result = await addTask(home, read(vault, path), {
    text: 'Send billing draft', due: '2026-12-09', ref: 'JIRA-12', source: 'mail 2026-12-05 "Billing draft"',
  }, { client: 'test' });
  const t = id(result.text);
  expect(t).toMatch(/^t[0-9a-z]{6}$/);
  const line = `- [ ] Send billing draft [due:: 2026-12-09] [ref:: JIRA-12] (source: mail 2026-12-05 "Billing draft") ^${t}`;
  expect(result).toEqual({ note: path, id: t, line: 7, text: line });
  expect(note()).toBe(`# Billing\n\nIntro.\n\n## Tasks\n\n${line}\n`);
});

test('task add writes a reopened task line after the open ones of ## Tasks', async () => {
  writeFileSync(join(vault, path), '# Billing\n\n## Tasks\n\n- [ ] Call the bank\n\n## Log\n');
  const result = await addTask(home, read(vault, path), {
    text: 'Send billing draft', created: '2026-11-20', reopens: 't8f2k1', source: 'chat',
  }, { client: 'test' });
  const line = `- [ ] Send billing draft [created:: 2026-11-20] [reopens:: ^t8f2k1] (source: chat) ^${id(result.text)}`;
  expect(result.line).toBe(6);
  expect(note()).toBe(`# Billing\n\n## Tasks\n\n- [ ] Call the bank\n${line}\n\n## Log\n`);
});

test('commitment add writes the commitment line under ## Commitments', async () => {
  writeFileSync(join(vault, path), '# Billing\n\n## Commitments\n\n- [x] Old promise (source: chat)\n');
  const events: VaultEvent[] = [];
  const result = await addCommitment(home, read(vault, path), {
    text: 'Pricing review', owe: '[[Riya Patel]]', due: '2026-12-11', source: 'chat 2026-12-08',
  }, { client: 'test', onEvent: (event) => events.push(event) });
  const c = id(result.text);
  expect(c).toMatch(/^c[0-9a-z]{6}$/);
  const line = `- [ ] Pricing review [owe:: [[Riya Patel]]] [due:: 2026-12-11] (source: chat 2026-12-08) ^${c}`;
  expect(result).toEqual({ note: path, id: c, line: 6, text: line });
  expect(note()).toBe(`# Billing\n\n## Commitments\n\n- [x] Old promise (source: chat)\n${line}\n`);
  expect(events.map(({ type, id, kind }) => ({ type, id, kind }))).toEqual([{ type: 'item.added', id: c, kind: 'commitment' }]);
});

test('commitment add refuses a commitment without owe or wait, and writes nothing', async () => {
  writeFileSync(join(vault, path), '# Billing\n');
  await expect(addCommitment(home, read(vault, path), { text: 'Pricing review', source: 'chat' }, { client: 'test' }))
    .rejects.toThrow('a commitment names whom the user owes or waits for');
  expect(note()).toBe('# Billing\n');
});

test('task add refuses a text whose line would read back otherwise, and writes nothing', async () => {
  writeFileSync(join(vault, path), '# Billing\n');
  for (const text of ['Pay [due:: 2027-01-01]', 'Pay \u{1F4C5} 2027-01-01', 'Pay\n## Notes', ' Pay']) {
    await expect(addTask(home, read(vault, path), { text, source: 'chat' }, { client: 'test' })).rejects.toThrow('a task');
  }
  await expect(addTask(home, read(vault, path), { text: 'Pay', due: '2027-02-30', source: 'chat' }, { client: 'test' }))
    .rejects.toThrow('a task fields: due:');
  await expect(addTask(home, read(vault, path), { text: 'Pay', source: 'a) (source: b' }, { client: 'test' }))
    .rejects.toThrow('would not read back as given');
  expect(note()).toBe('# Billing\n');
});

test('task add refuses a note in inbox/ or archive/', async () => {
  mkdirSync(join(vault, 'inbox'));
  writeFileSync(join(vault, 'inbox/mail.md'), '# Mail\n');
  await expect(addTask(home, read(vault, 'inbox/mail.md'), { text: 'Pay', source: 'chat' }, { client: 'test' }))
    .rejects.toThrow('a task goes into a note, not into inbox/: inbox/mail.md');
  expect(readFileSync(join(vault, 'inbox/mail.md'), 'utf8')).toBe('# Mail\n');
});

test('a duplicate of an open line of the same normalized text is skipped, and the file is unchanged', async () => {
  const text = [
    '# Billing', '', '## Tasks', '',
    '- [/]  Send   billing draft [due:: 2026-12-09] (source: mail) \u{1F4C5} 2026-12-09 ^t8f2k1',
    '', '## Commitments', '', '- [ ] Pricing review [owe:: [[Riya Patel]]] (source: chat)', '',
  ].join('\r\n');
  writeFileSync(join(vault, path), text);
  const events: VaultEvent[] = [];
  const options = { client: 'test', onEvent: (event: VaultEvent) => events.push(event) };
  expect(await addTask(home, read(vault, path), { text: 'Send billing draft', due: '2026-12-09', source: 'mail' }, options))
    .toEqual({
      note: path, skipped: 'duplicate', id: 't8f2k1', line: 5,
      text: '- [/]  Send   billing draft [due:: 2026-12-09] (source: mail) \u{1F4C5} 2026-12-09 ^t8f2k1',
    });
  expect(await addCommitment(home, read(vault, path), { text: 'Pricing review', owe: '[[Riya Patel]]', source: 'chat' }, options))
    .toEqual({ note: path, skipped: 'duplicate', line: 9, text: '- [ ] Pricing review [owe:: [[Riya Patel]]] (source: chat)' });
  expect(note()).toBe(text);
  expect(events).toEqual([]);
  expect(() => readFileSync(join(home, 'audit.jsonl'))).toThrow();
});

test('a duplicate check passes over a closed twin, another kind\'s twin and another source', async () => {
  writeFileSync(join(vault, path), [
    '# Billing', '', '## Tasks', '',
    '- [x] Send billing draft (source: mail) [completion:: 2026-12-10]', '- [-] Send billing draft (source: mail)',
    '- [ ] Send billing draft (source: chat)', '',
    '## Commitments', '', '- [ ] Send billing draft [wait:: Sam] (source: mail)', '',
  ].join('\n'));
  const result = await addTask(home, read(vault, path), { text: 'Send billing draft', source: 'mail' }, { client: 'test' });
  expect(result).toEqual({ note: path, id: id(result.text), line: 8, text: `- [ ] Send billing draft (source: mail) ^${id(result.text)}` });
});

test('task add refuses a note in inbox/ through a symbolic link', async () => {
  mkdirSync(join(vault, 'inbox'));
  symlinkSync('../inbox', join(vault, 'projects/mail'));
  writeFileSync(join(vault, 'inbox/mail.md'), '# Mail\n');
  await expect(addTask(home, read(vault, 'projects/mail/mail.md'), { text: 'Pay', source: 'chat' }, { client: 'test' }))
    .rejects.toThrow('a task goes into a note, not into inbox/: projects/mail/mail.md');
  expect(readFileSync(join(vault, 'inbox/mail.md'), 'utf8')).toBe('# Mail\n');
});

test('an add refuses a line of a rule by the rule only, also with an open twin or a broken shape', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n### Health\n\nSkip line: diagnosis\n');
  const text = '# Billing\n\n## Tasks\n\n- [ ] Book diagnosis call (source: chat)\n';
  writeFileSync(join(vault, path), text);
  const events: VaultEvent[] = [];
  const twin = await addTask(home, read(vault, path), { text: 'Book diagnosis call', source: 'chat' }, {
    client: 'test', onEvent: (event) => events.push(event),
  }).catch((error: unknown) => error);
  expect(twin).toBeInstanceOf(RuleError);
  expect((twin as RuleError).message).toBe('refused by the rule "Health" in rules.md');
  expect(events.map(({ type }) => type)).toEqual(['rule.blocked']);
  expect(JSON.parse(readFileSync(join(home, 'audit.jsonl'), 'utf8'))).toMatchObject({ blocked: 'Health' });
  for (const add of [
    () => addTask(home, read(vault, path), { text: 'Book diagnosis call ', source: 'chat' }, { client: 'test' }),
    () => addLog(home, read(vault, path), { date: '2026-12-10', text: 'Booked [diagnosis:: x]', source: 'chat' }, { client: 'test' }),
  ]) {
    await expect(add()).rejects.toThrow('refused by the rule "Health" in rules.md');
  }
  expect(note()).toBe(text);
});

test('a duplicate check refuses a note that changed after it was read', async () => {
  writeFileSync(join(vault, path), '# Billing\n\n## Tasks\n\n- [ ] Pay (source: chat)\n');
  const snapshot = read(vault, path);
  writeFileSync(join(vault, path), '# Billing\n\n## Tasks\n\n- [-] Pay (source: chat)\n');
  await expect(addTask(home, snapshot, { text: 'Pay', source: 'chat' }, { client: 'test' })).rejects.toThrow(ConflictError);
  expect(note()).toBe('# Billing\n\n## Tasks\n\n- [-] Pay (source: chat)\n');
});

test('decision, log and achievement add write their record lines under their headings', async () => {
  writeFileSync(join(vault, path), '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n\n## Wins\n\n');
  const options = { client: 'test' };
  const l = await addLog(home, read(vault, path), {
    date: '2026-12-09', text: 'Moves to platform team in January', project: 'platform', source: 'chat',
  }, options);
  const a = await addAchievement(home, read(vault, path), {
    date: '2026-12-09', text: 'Shipped new billing page', kind: 'delivery', effect: 'support tickets down a third',
    part: 'built the page and the migration', seen: ['Riya Patel', '[[Sam Lee]]'], criteria: ['Customer impact', 'Delivery'],
    goal: 'g-cust', source: 'chat',
  }, options);
  const d = await addDecision(home, read(vault, path), {
    date: '2026-12-10', text: 'Keep old checkout until March', ref: 'JIRA-7', source: 'chat 2026-12-10',
  }, options);
  expect([id(l.text), id(a.text), id(d.text)].map((one) => one.replace(/[0-9a-z]{6}$/, ''))).toEqual(['l', 'a', 'd']);
  const log = `- 2026-12-09 Moves to platform team in January [project:: platform] (source: chat) ^${id(l.text)}`;
  const win = '- 2026-12-09 Shipped new billing page [type:: win] [kind:: delivery] [effect:: support tickets down a third] ' +
    '[part:: built the page and the migration] [seen:: Riya Patel] [seen:: [[Sam Lee]]] [criterion:: Customer impact] ' +
    `[criterion:: Delivery] [goal:: ^g-cust] (source: chat) ^${id(a.text)}`;
  const decision = '- 2026-12-10 Keep old checkout until March [status:: accepted] [ref:: JIRA-7] (source: chat 2026-12-10) ' +
    `^${id(d.text)}`;
  expect([l, a, d]).toEqual([
    { note: path, id: id(l.text), line: 6, text: log },
    { note: path, id: id(a.text), line: 10, text: win },
    { note: path, id: id(d.text), line: 14, text: decision },
  ]);
  expect(note()).toBe([
    '# Billing', '', '## Log', '', '- 2026-12-01 Started (source: chat)', log, '', '## Wins', '', win, '', '## Decisions', '',
    decision, '',
  ].join('\n'));
});

test('decision, log and achievement add refuse a record their schema refuses, and write nothing', async () => {
  writeFileSync(join(vault, path), '# Billing\n');
  const options = { client: 'test' };
  await expect(addLog(home, read(vault, path), { date: '2026-12-32', text: 'Moved', source: 'chat' }, options))
    .rejects.toThrow('a log date:');
  await expect(addDecision(home, read(vault, path), { date: 'soon', text: 'Keep it', source: 'chat' }, options))
    .rejects.toThrow('would not read back as given: its date, text would change');
  await expect(addAchievement(home, read(vault, path), {
    date: '2026-12-09', text: 'Shipped', kind: 'heroics', source: 'chat',
  }, options)).rejects.toThrow('an achievement fields: kind:');
  await expect(addAchievement(home, read(vault, path), {
    date: '2026-12-09', text: 'Shipped', kind: 'delivery', goal: 'cust', source: 'chat',
  }, options)).rejects.toThrow('an achievement fields: goal:');
  expect(note()).toBe('# Billing\n');
});

test('a duplicate decision or log line is skipped, and a superseded twin is no duplicate', async () => {
  const text = [
    '# Billing', '', '## Log', '', '- 2026-12-09  Moved (source: chat) ^l0p9zz', '',
    '## Decisions', '', '- 2026-12-10 Keep it [status:: superseded] (source: chat)', '',
  ].join('\n');
  writeFileSync(join(vault, path), text);
  const options = { client: 'test' };
  expect(await addLog(home, read(vault, path), { date: '2026-12-09', text: 'Moved', source: 'chat' }, options)).toEqual({
    note: path, skipped: 'duplicate', id: 'l0p9zz', line: 5, text: '- 2026-12-09  Moved (source: chat) ^l0p9zz',
  });
  expect(note()).toBe(text);
  const d = await addDecision(home, read(vault, path), { date: '2026-12-10', text: 'Keep it', source: 'chat' }, options);
  expect(d).toEqual({
    note: path, id: id(d.text), line: 10, text: `- 2026-12-10 Keep it [status:: accepted] (source: chat) ^${id(d.text)}`,
  });
});

test('meeting add writes a meeting block after the meetings under ## Meetings of the daily note', async () => {
  const daily = 'daily/2026-12-10.md';
  mkdirSync(join(vault, 'daily'));
  writeFileSync(join(vault, daily), [
    '# 2026-12-10', '', '## Meetings', '', '### 09:00 Standup ^m1', '- Agreed on the plan (source: notes)', '', '## Log', '',
  ].join('\n'));
  const result = await addMeeting(home, read(vault, daily), { time: '10:00', title: 'Billing sync' }, { client: 'test' });
  const m = id(result.text);
  expect(m).toMatch(/^m[0-9a-z]{6}$/);
  expect(result).toEqual({ note: daily, id: m, line: 8, text: `### 10:00 Billing sync ^${m}` });
  expect(readFileSync(join(vault, daily), 'utf8')).toBe([
    '# 2026-12-10', '', '## Meetings', '', '### 09:00 Standup ^m1', '- Agreed on the plan (source: notes)', '',
    `### 10:00 Billing sync ^${m}`, '', '## Log', '',
  ].join('\n'));
  expect(await addMeeting(home, read(vault, daily), { time: '10:00', title: 'Billing sync' }, { client: 'test' })).toEqual({
    note: daily, skipped: 'duplicate', id: m, line: 8, text: `### 10:00 Billing sync ^${m}`,
  });
});

test('meeting add refuses a note that is no daily note, a time that is no HH:MM and a title it cannot write as given', async () => {
  writeFileSync(join(vault, path), '# Billing\n');
  mkdirSync(join(vault, 'daily'));
  const daily = 'daily/2026-12-10.md';
  writeFileSync(join(vault, daily), '# 2026-12-10\n');
  const options = { client: 'test' };
  await expect(addMeeting(home, read(vault, path), { time: '10:00', title: 'Sync' }, options))
    .rejects.toThrow('a meeting goes into a daily note, daily/<YYYY-MM-DD>.md: projects/billing.md');
  await expect(addMeeting(home, read(vault, daily), { time: '24:00', title: 'Sync' }, options)).rejects.toThrow('a meeting time:');
  await expect(addMeeting(home, read(vault, daily), { time: '10:00', title: 'Intro to C#' }, options))
    .rejects.toThrow('a meeting title must not end in #');
  for (const title of ['Sync ^m2', 'Sync ##', ' Sync']) {
    await expect(addMeeting(home, read(vault, daily), { time: '10:00', title }, options)).rejects.toThrow('a meeting');
  }
  expect(note()).toBe('# Billing\n');
  expect(readFileSync(join(vault, daily), 'utf8')).toBe('# 2026-12-10\n');
});

test('each add emits one item.added event naming its kind', async () => {
  mkdirSync(join(vault, 'daily'));
  const daily = 'daily/2026-12-10.md';
  writeFileSync(join(vault, daily), '# 2026-12-10\n');
  const events: VaultEvent[] = [];
  const options = { client: 'test', onEvent: (event: VaultEvent) => events.push(event) };
  const ids = [
    await addDecision(home, read(vault, daily), { date: '2026-12-10', text: 'Keep it', source: 'chat' }, options),
    await addLog(home, read(vault, daily), { date: '2026-12-10', text: 'Moved', source: 'chat' }, options),
    await addAchievement(home, read(vault, daily), { date: '2026-12-10', text: 'Shipped', kind: 'delivery', source: 'chat' }, options),
    await addMeeting(home, read(vault, daily), { time: '10:00', title: 'Sync' }, options),
  ].map((result) => id(result.text));
  expect(events.map(({ type, id, kind, note, client }) => ({ type, id, kind, note, client }))).toEqual(
    ['decision', 'log', 'achievement', 'meeting'].map((kind, i) => ({ type: 'item.added', id: ids[i], kind, note: daily, client: 'test' })),
  );
});

test('a dry run returns the line it would write and writes nothing', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n### Health\n\nSkip line: diagnosis\n');
  const text = '# Billing\n\n## Wins\n\n- 2026-12-01 Shipped (source: chat) ^a0b1c2\n';
  writeFileSync(join(vault, path), text);
  const broken = 'projects/broken.md';
  writeFileSync(join(vault, broken), '---\ndate: [\n---\n# Broken\n');
  const events: VaultEvent[] = [];
  const options = { client: 'test', dryRun: true, onEvent: (event: VaultEvent) => events.push(event) };
  expect(await addAchievement(home, read(vault, path), {
    date: '2026-12-09', text: 'Shipped the billing page', kind: 'delivery', seen: ['my manager'], source: 'chat',
  }, options)).toEqual({
    note: path, dryRun: true, line: 6,
    text: '- 2026-12-09 Shipped the billing page [type:: win] [kind:: delivery] [seen:: my manager] (source: chat)',
  });
  expect(await addTask(home, read(vault, path), { text: 'Pay', source: 'chat' }, options))
    .toEqual({ note: path, dryRun: true, line: 9, text: '- [ ] Pay (source: chat)' });
  await expect(addLog(home, read(vault, path), { date: '2026-12-10', text: 'Booked diagnosis', source: 'chat' }, options))
    .rejects.toThrow(RuleError);
  await expect(addLog(home, read(vault, path), { date: '2026-12-32', text: 'Moved', source: 'chat' }, options))
    .rejects.toThrow(ShapeError);
  // The checks of the write itself: a note whose front matter is broken takes no line, in a dry run too.
  await expect(addLog(home, read(vault, broken), { date: '2026-12-10', text: 'Moved', source: 'chat' }, options))
    .rejects.toThrow('projects/broken.md: its front matter is broken');
  expect(note()).toBe(text);
  expect(events).toEqual([]);
  expect(readdirSync(home)).toEqual([]);
});

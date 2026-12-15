import {
  cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  addAchievement, addCommitment, addDecision, addLog, addMeeting, addTask, ConflictError, previewSupersede, previewTick, read,
  RuleError, ShapeError, supersedeDecision, tickTask, TokenError, type VaultEvent,
} from '../src/index.ts';
import { bindOf, issue } from '../src/token.ts';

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

// A note with two agent tasks, a done one and the user's own, with Windows line endings on one line to show that a tick
// keeps every other byte.
const tasks = '# Billing\n\n## Tasks\n\n- [ ] Send billing draft [due:: 2026-12-09] (source: chat) ^t000001\r\n' +
  '- [/] Call the bank (source: mail 2026-12-05 "Bank") ^t000002\n- [x] Old task [completion:: 2026-12-01] (source: chat) ^t000003\n' +
  '- [ ] My own task ^t000004\n\n## Log\n';
const ticked1 = '- [x] Send billing draft [due:: 2026-12-09] [completion:: 2026-12-14] (source: chat) ^t000001';
const audit = () => readFileSync(join(home, 'audit.jsonl'), 'utf8');
const tokens = () => readdirSync(join(home, 'tokens'));

test('tick without token: refused, the note, audit log and tokens stay as they were', async () => {
  writeFileSync(join(vault, path), tasks);
  const preview = previewTick(home, vault, 't000001', '2026-12-14');
  const events: VaultEvent[] = [];
  for (const token of ['', 'no-token', '0'.repeat(32)]) {
    await expect(tickTask(home, vault, 't000001', token, { client: 'test', onEvent: (event) => events.push(event) }))
      .rejects.toThrow(TokenError);
  }
  expect(note()).toBe(tasks);
  expect(events).toEqual([]);
  expect(readdirSync(home)).toEqual(['tokens']);
  expect(tokens()).toHaveLength(1);
  // The preview's token still works.
  await tickTask(home, vault, 't000001', preview.token, { client: 'test' });
  expect(note()).toBe(tasks.replace(/- \[ \] Send billing draft[^\r]*/, ticked1));
});

test('tick with token: the preview shows the line; the tick adds completion before the source and x, one event', async () => {
  writeFileSync(join(vault, path), tasks);
  const preview = previewTick(home, vault, 't000001', '2026-12-14');
  expect(preview).toEqual({
    id: 't000001', note: path, line: 5, token: expect.stringMatching(/^[0-9a-f]{32}$/),
    before: '- [ ] Send billing draft [due:: 2026-12-09] (source: chat) ^t000001', after: ticked1,
  });
  // A preview writes nothing to the vault and no audit line.
  expect(note()).toBe(tasks);
  expect(readdirSync(home)).toEqual(['tokens']);
  // A dry run checks the token and uses it not.
  expect(await tickTask(home, vault, 't000001', preview.token, { client: 'test', dryRun: true }))
    .toEqual({ note: path, dryRun: true, line: 5, text: ticked1 });
  expect(note()).toBe(tasks);
  const events: VaultEvent[] = [];
  const result = await tickTask(home, vault, 't000001', preview.token, { client: 'test', onEvent: (event) => events.push(event) });
  expect(result).toEqual({ note: path, id: 't000001', line: 5, text: ticked1 });
  expect(note()).toBe('# Billing\n\n## Tasks\n\n' + ticked1 + '\r\n' +
    '- [/] Call the bank (source: mail 2026-12-05 "Bank") ^t000002\n- [x] Old task [completion:: 2026-12-01] (source: chat) ^t000003\n' +
    '- [ ] My own task ^t000004\n\n## Log\n');
  expect(events).toEqual([
    { type: 'item.state_changed', id: 't000001', from: 'open', to: 'done', note: path, client: 'test', at: events[0].at },
  ]);
  expect(JSON.parse(audit())).toEqual({ at: events[0].at, client: 'test', op: 'tick', ids: ['t000001'], commit: null, uncommitted: 'no-repository' });
  expect(tokens()).toEqual([]);

  // A doing task is ticked from doing.
  const doing = previewTick(home, vault, '^t000002'.slice(1), '2026-12-13');
  expect(doing.after).toBe('- [x] Call the bank [completion:: 2026-12-13] (source: mail 2026-12-05 "Bank") ^t000002');
  const changed: VaultEvent[] = [];
  await tickTask(home, vault, 't000002', doing.token, { client: 'test', onEvent: (event) => changed.push(event) });
  expect(changed.map((event) => event.type === 'item.state_changed' && event.from)).toEqual(['doing']);
});

test('token once: a used token, the token of another line and a token whose line changed are refused', async () => {
  writeFileSync(join(vault, path), tasks);
  const first = previewTick(home, vault, 't000001', '2026-12-14');
  const second = previewTick(home, vault, 't000002', '2026-12-14');
  // Only for its line: the token of ^t000001 does not tick ^t000002, which stays open.
  await expect(tickTask(home, vault, 't000002', first.token, { client: 'test' })).rejects.toThrow('not for a tick of ^t000002');
  expect(note()).toBe(tasks);
  await tickTask(home, vault, 't000001', first.token, { client: 'test' });
  const after = note();
  // Once: also after the user un-ticks the line back to the bytes the preview showed.
  await expect(tickTask(home, vault, 't000001', first.token, { client: 'test' })).rejects.toThrow('unknown or was used');
  writeFileSync(join(vault, path), tasks);
  await expect(tickTask(home, vault, 't000001', first.token, { client: 'test' })).rejects.toThrow(TokenError);
  expect(note()).toBe(tasks);
  expect(after).not.toBe(tasks);
  // A line that changed after its preview: its token is refused and kept, the note stays.
  const edited = tasks.replace('Call the bank', 'Call the bank today');
  writeFileSync(join(vault, path), edited);
  await expect(tickTask(home, vault, 't000002', second.token, { client: 'test' })).rejects.toThrow('changed after its preview');
  expect(note()).toBe(edited);
  expect(tokens()).toHaveLength(1);
  expect(audit().trim().split('\n')).toHaveLength(1);
});

test('tick preview refuses a done task, the user\'s line, an unknown or repeated id, another kind, and an unreadable note', async () => {
  writeFileSync(join(vault, path), tasks.replace('## Log\n', '## Log\n\n- 2026-12-01 Started (source: chat) ^t000005\n'));
  writeFileSync(join(vault, 'projects/shop.md'), '## Tasks\n\n- [ ] Copy (source: chat) ^t000006\n');
  writeFileSync(join(vault, 'projects/copy.md'), '## Tasks\n\n- [ ] Copy (source: chat) ^t000006\n');
  for (const [id, message] of [
    ['t000003', 'is no open task: done'], ['t000004', 'is the user\'s line'], ['t000009', 'no line holds ^t000009'],
    ['t000006', 'stands on more than one line'], ['t000005', 'is a log, not a task'], ['abc', 'such as t1a2b3c'],
  ]) {
    expect(() => previewTick(home, vault, id, '2026-12-14')).toThrow(message);
  }
  expect(() => previewTick(home, vault, 't000001', '2026-02-30')).toThrow('a date YYYY-MM-DD');
  writeFileSync(join(vault, 'projects/broken.md'), Buffer.from([0xff, 0x0a]));
  expect(() => previewTick(home, vault, 't000001', '2026-12-14')).toThrow('no tick while a note cannot be read');
  expect(readdirSync(home)).toEqual([]);
});

test('tick refusals: a people note without crm consent and a line that breaks a rule, with an audit line each', async () => {
  mkdirSync(join(vault, 'people'));
  writeFileSync(join(vault, 'people/team.md'), '## Tasks\n\n- [ ] Plan the offsite (source: chat) ^t000007\n');
  writeFileSync(join(vault, path), '## Tasks\n\n- [ ] Pay the salary (source: chat) ^t000008\n');
  const person = previewTick(home, vault, 't000007', '2026-12-14');
  const pay = previewTick(home, vault, 't000008', '2026-12-14');
  writeFileSync(join(vault, 'rules.md'), '## Your rules\n\n### Pay\n\nSkip line: salary\n');
  const events: VaultEvent[] = [];
  const onEvent = (event: VaultEvent) => events.push(event);
  await expect(tickTask(home, vault, 't000007', person.token, { client: 'test', onEvent })).rejects.toThrow(RuleError);
  await expect(tickTask(home, vault, 't000008', pay.token, { client: 'test', onEvent })).rejects.toThrow(RuleError);
  expect(readFileSync(join(vault, 'people/team.md'), 'utf8')).toBe('## Tasks\n\n- [ ] Plan the offsite (source: chat) ^t000007\n');
  expect(note()).toBe('## Tasks\n\n- [ ] Pay the salary (source: chat) ^t000008\n');
  expect(events.map((event) => event.type === 'rule.blocked' && event.rule)).toEqual(['people: no crm consent', 'Pay']);
  expect(audit().trim().split('\n').map((line) => ({ ...JSON.parse(line), at: 'at' }))).toEqual([
    { at: 'at', client: 'test', op: 'tick', blocked: 'people: no crm consent' },
    { at: 'at', client: 'test', op: 'tick', blocked: 'Pay' },
  ]);
  expect(tokens()).toHaveLength(2);
});

test('tick token binds its vault: a copy of the vault refuses it, an alias of the same vault takes it', async () => {
  writeFileSync(join(vault, path), tasks);
  const preview = previewTick(home, vault, 't000001', '2026-12-14');
  const copy = join(dir, 'copy');
  cpSync(vault, copy, { recursive: true });
  await expect(tickTask(home, copy, 't000001', preview.token, { client: 'test' })).rejects.toThrow('changed after its preview');
  expect(readFileSync(join(copy, path), 'utf8')).toBe(tasks);
  expect(tokens()).toHaveLength(1);
  const alias = join(dir, 'alias');
  symlinkSync(vault, alias);
  await tickTask(home, alias, 't000001', preview.token, { client: 'test' });
  expect(note()).toBe(tasks.replace(/- \[ \] Send billing draft[^\r]*/, ticked1));
});

test('tick refuses a vault that is the tokens folder of the config folder, and writes no grant into it', async () => {
  const inside = join(home, 'tokens');
  mkdirSync(join(inside, 'projects'), { recursive: true, mode: 0o755 });
  writeFileSync(join(inside, path), tasks);
  const mode = statSync(inside).mode;
  expect(() => previewTick(home, inside, 't000001', '2026-12-14')).toThrow('is the tokens folder of the config folder');
  await expect(tickTask(home, inside, 't000001', '0'.repeat(32), { client: 'test' })).rejects.toThrow('is the tokens folder');
  expect(readdirSync(inside)).toEqual(['projects']);
  expect(statSync(inside).mode).toBe(mode);
  expect(readFileSync(join(inside, path), 'utf8')).toBe(tasks);
});

test('tick refuses a ticked line that breaks the task schema, after the screen, and keeps the token', async () => {
  const bad = '- [ ] Pay the invoice [due:: not-a-date] (source: chat) ^t000010\n';
  const text = `## Tasks\n\n${bad}`;
  writeFileSync(join(vault, path), text);
  expect(() => previewTick(home, vault, 't000010', '2026-12-14')).toThrow(ShapeError);
  expect(() => previewTick(home, vault, 't000010', '2026-12-14')).toThrow('due');
  // A grant for that line, as a preview without the schema check would issue it: the tick refuses it too.
  const after = '- [x] Pay the invoice [due:: not-a-date] [completion:: 2026-12-14] (source: chat) ^t000010\n';
  const bind = bindOf([realpathSync(vault), path, '3', bad, after]);
  const token = issue(home, { op: 'tick', id: 't000010', date: '2026-12-14', bind });
  await expect(tickTask(home, vault, 't000010', token, { client: 'test', dryRun: true })).rejects.toThrow(ShapeError);
  await expect(tickTask(home, vault, 't000010', token, { client: 'test' })).rejects.toThrow(ShapeError);
  expect(note()).toBe(text);
  expect(tokens()).toHaveLength(1);
  // The screen comes first: a line that breaks a rule is refused by the rule.
  writeFileSync(join(vault, 'rules.md'), '## Your rules\n\n### Invoices\n\nSkip line: invoice\n');
  await expect(tickTask(home, vault, 't000010', token, { client: 'test' })).rejects.toThrow(RuleError);
  expect(note()).toBe(text);
  expect(tokens()).toHaveLength(1);
});

test('tick takes the fields the task schema does not know: Tasks plugin dates, a key of the user\'s, a due in both formats', () => {
  writeFileSync(join(vault, 'projects/plugin.md'), '## Tasks\n\n' +
    '- [ ] Plan (source: chat) \u23F3 2026-12-20 \u{1F6EB} 2026-12-19 ^t000011\n' +
    '- [ ] Book [priority:: high] [due:: 2026-12-20] (source: chat) \u{1F4C5} 2026-12-21 ^t000012\n');
  expect(previewTick(home, vault, 't000011', '2026-12-14').after)
    .toBe('- [x] Plan [completion:: 2026-12-14] (source: chat) \u23F3 2026-12-20 \u{1F6EB} 2026-12-19 ^t000011');
  expect(previewTick(home, vault, 't000012', '2026-12-14').after)
    .toBe('- [x] Book [priority:: high] [due:: 2026-12-20] [completion:: 2026-12-14] (source: chat) \u{1F4C5} 2026-12-21 ^t000012');
});

test('tick checks the id again under the vault lock: a note that took the id while the tick waited refuses it', async () => {
  writeFileSync(join(vault, path), tasks);
  const preview = previewTick(home, vault, 't000001', '2026-12-14');
  const lock = join(home, 'vault.lock');
  writeFileSync(lock, `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  setTimeout(() => {
    writeFileSync(join(vault, 'projects/copy.md'), '## Tasks\n\n- [ ] Send billing draft (source: chat) ^t000001\n');
    unlinkSync(lock);
  }, 200);
  await expect(tickTask(home, vault, 't000001', preview.token, { client: 'test', wait: 5000 }))
    .rejects.toThrow('^t000001 stands on more than one line');
  expect(note()).toBe(tasks);
  expect(tokens()).toHaveLength(1);
});

// A note with two accepted decisions of the agent, a superseded one and the user's own, with Windows line endings on one
// line to show that a supersede keeps every other byte.
const decisions = '# Billing\n\n## Decisions\n\n- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001\r\n' +
  '- 2026-12-02 Use Stripe [status:: accepted] [ref:: JIRA-1] (source: chat) ^d000002\n' +
  '- 2026-11-01 Old way [status:: superseded] (source: chat) ^d000003\n- 2026-12-03 My own decision [status:: accepted] ^d000004\n\n## Log\n';
const kept1 = '- 2026-12-01 Keep the old checkout [status:: superseded] (source: chat) ^d000001';
const next = { date: '2026-12-14', text: 'Move to the new checkout', source: 'chat 2026-12-14', ref: 'JIRA-7' };
const nextLine = '- 2026-12-14 Move to the new checkout [status:: accepted] [supersedes:: ^d000001] [ref:: JIRA-7] (source: chat 2026-12-14)';
const superseded = (newId: string) => decisions.replace(/- 2026-12-01 Keep[^\r]*/, kept1)
  .replace('^d000004\n', `^d000004\n${nextLine} ^${newId}\n`);

test('supersede with token: the preview shows both lines; the old line\'s status changes, the new line follows with supersedes', async () => {
  writeFileSync(join(vault, path), decisions);
  const preview = await previewSupersede(home, vault, 'd000001', next, { client: 'test' });
  expect(preview).toEqual({
    id: 'd000001', note: path, line: 5, token: expect.stringMatching(/^[0-9a-f]{32}$/),
    before: '- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001', after: kept1,
    new: { line: 9, text: nextLine },
  });
  // A preview writes nothing to the vault and no audit line; a dry run checks the token and keeps it.
  expect(note()).toBe(decisions);
  expect(readdirSync(home)).toEqual(['tokens']);
  expect(await supersedeDecision(home, vault, 'd000001', preview.token, next, { client: 'test', dryRun: true })).toEqual({
    note: path, dryRun: true, line: 9, text: nextLine, supersedes: { id: 'd000001', line: 5, text: kept1 },
  });
  expect(note()).toBe(decisions);
  expect(readdirSync(home)).toEqual(['tokens']);
  expect(tokens()).toHaveLength(1);
  const result = await supersedeDecision(home, vault, 'd000001', preview.token, next, { client: 'test' });
  const d = id(result.text);
  expect(d).toMatch(/^d[0-9a-z]{6}$/);
  expect(result).toEqual({ note: path, id: d, line: 9, text: `${nextLine} ^${d}`, supersedes: { id: 'd000001', line: 5, text: kept1 } });
  expect(note()).toBe(superseded(d));
  const entry = JSON.parse(audit());
  expect(entry).toEqual({ at: entry.at, client: 'test', op: 'supersede', ids: ['d000001', d], commit: null, uncommitted: 'no-repository' });
  expect(tokens()).toEqual([]);
});

test('supersede without token: a missing, wrong, used or foreign token is refused and the note stays as it was', async () => {
  writeFileSync(join(vault, path), decisions);
  const first = await previewSupersede(home, vault, 'd000001', next, { client: 'test' });
  const second = await previewSupersede(home, vault, 'd000002', next, { client: 'test' });
  const events: VaultEvent[] = [];
  const options = { client: 'test', onEvent: (event: VaultEvent) => events.push(event) };
  for (const token of ['', 'no-token', '0'.repeat(32)]) {
    await expect(supersedeDecision(home, vault, 'd000001', token, next, options)).rejects.toThrow(TokenError);
  }
  // The token of another line, and the same token with another new line: refused, the token kept.
  await expect(supersedeDecision(home, vault, 'd000002', first.token, next, options)).rejects.toThrow('not for a supersede of ^d000002');
  await expect(supersedeDecision(home, vault, 'd000001', first.token, { ...next, text: 'Something else' }, options))
    .rejects.toThrow('changed after the preview');
  // An edit anywhere else in the note refuses it: the token binds the note the preview read, so the new line lands where
  // the preview put it.
  writeFileSync(join(vault, path), `${decisions}\n- 2026-12-05 Started (source: chat)\n`);
  await expect(supersedeDecision(home, vault, 'd000001', first.token, next, options)).rejects.toThrow('changed after the preview');
  writeFileSync(join(vault, path), decisions);
  // A copy of the vault refuses it.
  const copy = join(dir, 'copy');
  cpSync(vault, copy, { recursive: true });
  await expect(supersedeDecision(home, copy, 'd000001', first.token, next, options)).rejects.toThrow('changed after the preview');
  // A line that changed after its preview: refused and kept.
  const edited = decisions.replace('Use Stripe', 'Use Stripe now');
  writeFileSync(join(vault, path), edited);
  await expect(supersedeDecision(home, vault, 'd000002', second.token, next, options)).rejects.toThrow('changed after the preview');
  expect(note()).toBe(edited);
  expect(events).toEqual([]);
  expect(readdirSync(home)).toEqual(['tokens']);
  expect(tokens()).toHaveLength(2);
  // Once: a used token is refused, also after the user puts the line back as the preview showed it.
  writeFileSync(join(vault, path), decisions);
  await supersedeDecision(home, vault, 'd000001', first.token, next, options);
  const after = note();
  await expect(supersedeDecision(home, vault, 'd000001', first.token, next, options)).rejects.toThrow('unknown or was used');
  writeFileSync(join(vault, path), decisions);
  await expect(supersedeDecision(home, vault, 'd000001', first.token, next, options)).rejects.toThrow(TokenError);
  expect(note()).toBe(decisions);
  expect(after).not.toBe(decisions);
});

test('superseded event: the batch emits exactly one decision.superseded and no item.added', async () => {
  writeFileSync(join(vault, path), decisions);
  const { token } = await previewSupersede(home, vault, 'd000001', next, { client: 'test' });
  const events: VaultEvent[] = [];
  const result = await supersedeDecision(home, vault, 'd000001', token, next, { client: 'test', onEvent: (event) => events.push(event) });
  expect(events).toEqual([{ type: 'decision.superseded', id: 'd000001', by: id(result.text), note: path, client: 'test', at: events[0].at }]);
});

test('supersede preview refuses a line that is no accepted decision of the agent, an unknown or repeated id, and an unreadable note', async () => {
  writeFileSync(join(vault, path), decisions.replace('## Log\n', '## Tasks\n\n- [ ] A task (source: chat) ^d000005\n\n## Log\n'));
  writeFileSync(join(vault, 'projects/shop.md'), '## Decisions\n\n- 2026-12-01 Copy [status:: accepted] (source: chat) ^d000006\n' +
    '- 2026-12-01 Plain (source: chat) ^d000007\n');
  writeFileSync(join(vault, 'projects/copy.md'), '## Decisions\n\n- 2026-12-01 Copy [status:: accepted] (source: chat) ^d000006\n');
  for (const [d, message] of [
    ['d000003', 'is no accepted decision the core can supersede: its status is not accepted once'],
    ['d000007', 'is no accepted decision'], ['d000004', 'is the user\'s line'], ['d000009', 'no line holds ^d000009'],
    ['d000006', 'stands on more than one line'], ['d000005', 'is a task, not a decision'], ['t000001', 'such as d1a2b3c'],
  ]) {
    await expect(previewSupersede(home, vault, d, next, { client: 'test' })).rejects.toThrow(message);
  }
  await expect(previewSupersede(home, vault, 'd000001', { ...next, date: '2026-02-30' }, { client: 'test' })).rejects.toThrow('a date YYYY-MM-DD');
  await expect(previewSupersede(home, vault, 'd000001', { ...next, date: '2026-11-30' }, { client: 'test' }))
    .rejects.toThrow('the new decision\'s date 2026-11-30 is before 2026-12-01');
  // A new line that would read back otherwise is refused by its shape.
  await expect(previewSupersede(home, vault, 'd000001', { ...next, text: 'Move [status:: accepted]' }, { client: 'test' })).rejects.toThrow(ShapeError);
  writeFileSync(join(vault, 'projects/broken.md'), Buffer.from([0xff, 0x0a]));
  await expect(previewSupersede(home, vault, 'd000001', next, { client: 'test' })).rejects.toThrow('no supersede while a note cannot be read');
  expect(readdirSync(home)).toEqual([]);
});

test('supersede takes a decision without a date, which has no date to keep the new one after', async () => {
  writeFileSync(join(vault, path), '## Decisions\n\n- Keep the old checkout [status:: accepted] (source: chat) ^d000001\n');
  const { token } = await previewSupersede(home, vault, 'd000001', next, { client: 'test' });
  const result = await supersedeDecision(home, vault, 'd000001', token, next, { client: 'test' });
  expect(note()).toBe(`## Decisions\n\n- Keep the old checkout [status:: superseded] (source: chat) ^d000001\n${nextLine} ^${id(result.text)}\n`);
});

test('supersede refusals: a people note without crm consent at preview writes no audit line; at apply each refusal gets one', async () => {
  mkdirSync(join(vault, 'people'));
  const team = '## Decisions\n\n- 2026-12-01 Weekly sync [status:: accepted] (source: chat) ^d000010\n';
  writeFileSync(join(vault, 'people/team.md'), team);
  await expect(previewSupersede(home, vault, 'd000010', next, { client: 'test' })).rejects.toThrow(RuleError);
  expect(readdirSync(home)).toEqual([]);
  // With consent the preview passes; consent revoked before the apply refuses it with an audit line and keeps the token.
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, templates: ['crm'], consent: { crm: '2026-12-01' } }));
  const person = await previewSupersede(home, vault, 'd000010', next, { client: 'test' });
  writeFileSync(join(vault, path), decisions);
  const pay = await previewSupersede(home, vault, 'd000001', { ...next, text: 'Pay the salary early' }, { client: 'test' });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault }));
  writeFileSync(join(vault, 'rules.md'), '## Your rules\n\n### Pay\n\nSkip line: salary\n');
  const events: VaultEvent[] = [];
  const onEvent = (event: VaultEvent) => events.push(event);
  await expect(supersedeDecision(home, vault, 'd000010', person.token, next, { client: 'test', onEvent })).rejects.toThrow(RuleError);
  await expect(supersedeDecision(home, vault, 'd000001', pay.token, { ...next, text: 'Pay the salary early' }, { client: 'test', onEvent }))
    .rejects.toThrow(RuleError);
  expect(readFileSync(join(vault, 'people/team.md'), 'utf8')).toBe(team);
  expect(note()).toBe(decisions);
  expect(events.map((event) => event.type === 'rule.blocked' && event.rule)).toEqual(['people: no crm consent', 'Pay']);
  expect(audit().trim().split('\n').map((line) => ({ ...JSON.parse(line), at: 'at' }))).toEqual([
    { at: 'at', client: 'test', op: 'supersede', blocked: 'people: no crm consent' },
    { at: 'at', client: 'test', op: 'supersede', blocked: 'Pay' },
  ]);
  expect(tokens()).toHaveLength(2);
});

test('supersede in a people note with consent adds its consent key, and the line numbers count it', async () => {
  mkdirSync(join(vault, 'people'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, templates: ['crm'], consent: { crm: '2026-12-01' } }));
  writeFileSync(join(vault, 'people/team.md'), '## Decisions\n\n- 2026-12-01 Weekly sync [status:: accepted] (source: chat) ^d000010\n');
  const preview = await previewSupersede(home, vault, 'd000010', next, { client: 'test' });
  expect([preview.line, preview.new.line]).toEqual([3, 7]);
  const result = await supersedeDecision(home, vault, 'd000010', preview.token, next, { client: 'test' });
  const newLine = nextLine.replace('^d000001', '^d000010');
  expect(result).toEqual({
    note: 'people/team.md', id: id(result.text), line: 7, text: `${newLine} ^${id(result.text)}`,
    supersedes: { id: 'd000010', line: 6, text: '- 2026-12-01 Weekly sync [status:: superseded] (source: chat) ^d000010' },
  });
  expect(readFileSync(join(vault, 'people/team.md'), 'utf8')).toBe('---\nconsent: 2026-12-01\n---\n## Decisions\n\n' +
    `- 2026-12-01 Weekly sync [status:: superseded] (source: chat) ^d000010\n${newLine} ^${id(result.text)}\n`);
});

test('supersede in roles mode: the preview shows the line as written; a people note that changes it refuses the apply', async () => {
  mkdirSync(join(vault, 'people'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, people: 'roles' }));
  writeFileSync(join(vault, 'people/Riya Patel.md'), '---\nrelation: manager\n---\n');
  writeFileSync(join(vault, path), decisions);
  const input = { ...next, text: 'Ask Riya Patel to approve the checkout' };
  const preview = await previewSupersede(home, vault, 'd000001', input, { client: 'test' });
  expect(preview.new.text).toBe(nextLine.replace('Move to the new checkout', 'Ask management to approve the checkout'));
  // Another relation gives another label: the token is refused and kept.
  writeFileSync(join(vault, 'people/Riya Patel.md'), '---\nrelation: peer\n---\n');
  await expect(supersedeDecision(home, vault, 'd000001', preview.token, input, { client: 'test' })).rejects.toThrow('changed after the preview');
  // A person of the new text without a group label: the refusal gets its audit line and event, the token stays.
  writeFileSync(join(vault, 'people/Riya Patel.md'), '---\nrelation: manager\n---\n');
  const again = await previewSupersede(home, vault, 'd000001', { ...input, text: 'Ask Riya Patel and Sam Lee' }, { client: 'test' });
  writeFileSync(join(vault, 'people/Sam Lee.md'), '# Sam Lee\n');
  const events: VaultEvent[] = [];
  await expect(supersedeDecision(home, vault, 'd000001', again.token, { ...input, text: 'Ask Riya Patel and Sam Lee' },
    { client: 'test', onEvent: (event) => events.push(event) })).rejects.toMatchObject({ rule: 'people: no group label' });
  expect(note()).toBe(decisions);
  expect(events.map((event) => event.type === 'rule.blocked' && event.rule)).toEqual(['people: no group label']);
  expect(JSON.parse(audit())).toEqual({ at: expect.any(String), client: 'test', op: 'supersede', blocked: 'people: no group label' });
  expect(tokens()).toHaveLength(2);
});

test('supersede puts the new line under the first ## Decisions and gives each line its number after the write', async () => {
  const text = '## Decisions\n\n- 2026-11-01 First [status:: accepted] (source: chat) ^d000011\n\n## Decisions\n\n' +
    '- 2026-12-01 Second [status:: accepted] (source: chat) ^d000012\n';
  writeFileSync(join(vault, path), text);
  const preview = await previewSupersede(home, vault, 'd000012', next, { client: 'test' });
  expect([preview.line, preview.new.line]).toEqual([7, 4]);
  const result = await supersedeDecision(home, vault, 'd000012', preview.token, next, { client: 'test' });
  expect([result.line, result.supersedes.line]).toEqual([4, 8]);
  const rows = note().split('\n');
  expect(rows[3]).toBe(result.text);
  expect(rows[7]).toBe(result.supersedes.text);
});

test('supersede checks the id again under the vault lock: a note that took the id while it waited refuses it', async () => {
  writeFileSync(join(vault, path), decisions);
  const preview = await previewSupersede(home, vault, 'd000001', next, { client: 'test' });
  const lock = join(home, 'vault.lock');
  writeFileSync(lock, `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  setTimeout(() => {
    writeFileSync(join(vault, 'projects/copy.md'), '## Decisions\n\n- 2026-12-01 Copy [status:: accepted] (source: chat) ^d000001\n');
    unlinkSync(lock);
  }, 200);
  await expect(supersedeDecision(home, vault, 'd000001', preview.token, next, { client: 'test', wait: 5000 }))
    .rejects.toThrow('^d000001 stands on more than one line');
  expect(note()).toBe(decisions);
  expect(tokens()).toHaveLength(1);
});

test('supersede refuses a vault that is the tokens folder of the config folder, and writes no grant into it', async () => {
  const inside = join(home, 'tokens');
  mkdirSync(join(inside, 'projects'), { recursive: true, mode: 0o755 });
  writeFileSync(join(inside, path), decisions);
  await expect(previewSupersede(home, inside, 'd000001', next, { client: 'test' })).rejects.toThrow('is the tokens folder of the config folder');
  await expect(supersedeDecision(home, inside, 'd000001', '0'.repeat(32), next, { client: 'test' })).rejects.toThrow('is the tokens folder');
  expect(readdirSync(inside)).toEqual(['projects']);
  expect(readFileSync(join(inside, path), 'utf8')).toBe(decisions);
});

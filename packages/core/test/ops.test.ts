import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  addAchievement, ConflictError, previewSupersede, read, RuleError, ShapeError, supersedeDecision, type VaultEvent,
} from '../src/index.ts';
import { withSchema } from './shipped.ts';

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
  withSchema(vault);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const id = (text: string) => / \^([a-z0-9]+)$/.exec(text)![1];

test('addAchievement writes the line under ## Wins, creating the heading when missing', async () => {
  writeFileSync(join(vault, path), '# Billing\n\nIntro.\n');
  const result = await addAchievement(home, read(vault, path), {
    date: '2026-12-09', text: 'Shipped new billing page', kind: 'delivery', effect: 'support tickets down a third',
    part: 'built the page and the migration', seen: ['Riya Patel', '[[Sam Lee]]'], criteria: ['Customer impact', 'Delivery'],
    goal: 'g-cust', project: 'billing', source: 'mail 2026-12-05 "Billing page"',
  }, { client: 'test' });
  const a = id(result.text);
  expect(a).toMatch(/^a[0-9a-z]{6}$/);
  const line = '- 2026-12-09 Shipped new billing page [type:: win] [kind:: delivery] [effect:: support tickets down a third] ' +
    '[part:: built the page and the migration] [seen:: Riya Patel] [seen:: [[Sam Lee]]] [criterion:: Customer impact] ' +
    `[criterion:: Delivery] [goal:: ^g-cust] [project:: billing] (source: mail 2026-12-05 "Billing page") ^${a}`;
  expect(result).toEqual({ note: path, id: a, line: 7, text: line });
  expect(note()).toBe(`# Billing\n\nIntro.\n\n## Wins\n\n${line}\n`);
});

test('addAchievement refuses a record its schema refuses or a line that would read back otherwise, and writes nothing', async () => {
  writeFileSync(join(vault, path), '# Billing\n');
  const options = { client: 'test' };
  const win = { date: '2026-12-09', text: 'Shipped', kind: 'delivery', source: 'chat' };
  await expect(addAchievement(home, read(vault, path), { ...win, date: '2026-12-32' }, options)).rejects.toThrow('an achievement date:');
  await expect(addAchievement(home, read(vault, path), { ...win, kind: 'heroics' }, options)).rejects.toThrow('an achievement fields: kind:');
  await expect(addAchievement(home, read(vault, path), { ...win, goal: 'cust' }, options)).rejects.toThrow('an achievement fields: goal:');
  for (const text of ['Shipped [effect:: x]', 'Shipped\n## Notes', ' Shipped']) {
    await expect(addAchievement(home, read(vault, path), { ...win, text }, options)).rejects.toThrow('an achievement');
  }
  await expect(addAchievement(home, read(vault, path), { ...win, source: 'a) (source: b' }, options))
    .rejects.toThrow('would not read back as given');
  expect(note()).toBe('# Billing\n');
});

test.each([
  ['inbox', 'an achievement goes into a note, not into inbox/: inbox/mail.md'],
  ['archive', 'an achievement goes into a note, not into archive/: archive/mail.md'],
])('addAchievement refuses a note in %s/', async (folder, refusal) => {
  mkdirSync(join(vault, folder));
  writeFileSync(join(vault, folder, 'mail.md'), '# Mail\n');
  await expect(addAchievement(home, read(vault, `${folder}/mail.md`), { date: '2026-12-09', text: 'Shipped', kind: 'delivery', source: 'chat' }, { client: 'test' }))
    .rejects.toThrow(refusal);
  expect(readFileSync(join(vault, folder, 'mail.md'), 'utf8')).toBe('# Mail\n');
});

test('addAchievement refuses a note in inbox/ through a symbolic link', async () => {
  mkdirSync(join(vault, 'inbox'));
  symlinkSync('../inbox', join(vault, 'projects/mail'));
  writeFileSync(join(vault, 'inbox/mail.md'), '# Mail\n');
  await expect(addAchievement(home, read(vault, 'projects/mail/mail.md'), { date: '2026-12-09', text: 'Shipped', kind: 'delivery', source: 'chat' }, { client: 'test' }))
    .rejects.toThrow('an achievement goes into a note, not into inbox/: projects/mail/mail.md');
  expect(readFileSync(join(vault, 'inbox/mail.md'), 'utf8')).toBe('# Mail\n');
});

test('a duplicate of a line of the same normalized text is skipped, and the file is unchanged', async () => {
  const text = [
    '# Billing', '', '## Wins', '',
    '- 2026-12-09  Shipped   billing page [type:: win] [kind:: delivery] (source: mail) ^a8f2k1',
    '- 2026-12-10 Fixed the export [type:: win] [kind:: delivery] (source: chat)', '',
  ].join('\r\n');
  writeFileSync(join(vault, path), text);
  const events: VaultEvent[] = [];
  const options = { client: 'test', onEvent: (event: VaultEvent) => events.push(event) };
  expect(await addAchievement(home, read(vault, path), { date: '2026-12-09', text: 'Shipped billing page', kind: 'delivery', source: 'mail' }, options))
    .toEqual({
      note: path, skipped: 'duplicate', id: 'a8f2k1', line: 5,
      text: '- 2026-12-09  Shipped   billing page [type:: win] [kind:: delivery] (source: mail) ^a8f2k1',
    });
  expect(await addAchievement(home, read(vault, path), { date: '2026-12-10', text: 'Fixed the export', kind: 'delivery', source: 'chat' }, options))
    .toEqual({ note: path, skipped: 'duplicate', line: 6, text: '- 2026-12-10 Fixed the export [type:: win] [kind:: delivery] (source: chat)' });
  expect(note()).toBe(text);
  expect(events).toEqual([]);
  expect(readdirSync(home)).toEqual([]);
});

test('a duplicate check passes over another kind\'s twin and another source', async () => {
  writeFileSync(join(vault, path), [
    '# Billing', '', '## Wins', '', '- 2026-12-09 Shipped [type:: win] [kind:: delivery] (source: chat)', '',
    '## Log', '', '- 2026-12-09 Shipped [type:: win] [kind:: delivery] (source: mail)', '',
  ].join('\n'));
  const result = await addAchievement(home, read(vault, path), { date: '2026-12-09', text: 'Shipped', kind: 'delivery', source: 'mail' }, { client: 'test' });
  expect(result).toEqual({
    note: path, id: id(result.text), line: 6, text: `- 2026-12-09 Shipped [type:: win] [kind:: delivery] (source: mail) ^${id(result.text)}`,
  });
});

test('an add refuses a line of a rule by the rule only, also with a twin or a broken shape', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n### Health\n\nSkip line: diagnosis\n');
  const text = '# Billing\n\n## Wins\n\n- 2026-12-09 Booked diagnosis call [type:: win] [kind:: delivery] (source: chat)\n';
  writeFileSync(join(vault, path), text);
  const win = { date: '2026-12-09', text: 'Booked diagnosis call', kind: 'delivery', source: 'chat' };
  const events: VaultEvent[] = [];
  const twin = await addAchievement(home, read(vault, path), win, {
    client: 'test', onEvent: (event) => events.push(event),
  }).catch((error: unknown) => error);
  expect(twin).toBeInstanceOf(RuleError);
  expect((twin as RuleError).message).toBe('refused by the rule "Health" in rules.md');
  expect(events.map(({ type }) => type)).toEqual(['rule.blocked']);
  expect(readdirSync(home)).toEqual([]);
  for (const broken of ['Booked diagnosis call ', 'Booked [diagnosis:: x]']) {
    await expect(addAchievement(home, read(vault, path), { ...win, text: broken }, { client: 'test' }))
      .rejects.toThrow('refused by the rule "Health" in rules.md');
  }
  expect(note()).toBe(text);
});

test('a duplicate check refuses a note that changed after it was read', async () => {
  const win = '- 2026-12-09 Shipped [type:: win] [kind:: delivery] (source: chat)';
  writeFileSync(join(vault, path), `# Billing\n\n## Wins\n\n${win}\n`);
  const snapshot = read(vault, path);
  writeFileSync(join(vault, path), `# Billing\n\n## Wins\n\n${win}\nA line of the user.\n`);
  await expect(addAchievement(home, snapshot, { date: '2026-12-09', text: 'Shipped', kind: 'delivery', source: 'chat' }, { client: 'test' }))
    .rejects.toThrow(ConflictError);
  expect(note()).toBe(`# Billing\n\n## Wins\n\n${win}\nA line of the user.\n`);
});

test('an add emits one item.added event naming its kind', async () => {
  mkdirSync(join(vault, 'daily'));
  const daily = 'daily/2026-12-10.md';
  writeFileSync(join(vault, daily), '# 2026-12-10\n');
  const events: VaultEvent[] = [];
  const options = { client: 'test', onEvent: (event: VaultEvent) => events.push(event) };
  const a = id((await addAchievement(home, read(vault, daily), { date: '2026-12-10', text: 'Shipped', kind: 'delivery', source: 'chat' }, options)).text);
  expect(events.map(({ type, id, kind, note, client }) => ({ type, id, kind, note, client }))).toEqual([
    { type: 'item.added', id: a, kind: 'achievement', note: daily, client: 'test' },
  ]);
});

test('a dry run returns the line it would write and writes nothing', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n### Health\n\nSkip line: diagnosis\n');
  const text = '# Billing\n\n## Wins\n\n- 2026-12-01 Shipped (source: chat) ^a0b1c2\n';
  writeFileSync(join(vault, path), text);
  const broken = 'projects/broken.md';
  writeFileSync(join(vault, broken), '---\ndate: [\n---\n# Broken\n');
  const events: VaultEvent[] = [];
  const options = { client: 'test', dryRun: true, onEvent: (event: VaultEvent) => events.push(event) };
  const win = { date: '2026-12-10', text: 'Moved', kind: 'delivery', source: 'chat' };
  expect(await addAchievement(home, read(vault, path), {
    date: '2026-12-09', text: 'Shipped the billing page', kind: 'delivery', seen: ['my manager'], source: 'chat',
  }, options)).toEqual({
    note: path, dryRun: true, line: 6,
    text: '- 2026-12-09 Shipped the billing page [type:: win] [kind:: delivery] [seen:: my manager] (source: chat)',
  });
  await expect(addAchievement(home, read(vault, path), { ...win, text: 'Booked diagnosis' }, options)).rejects.toThrow(RuleError);
  await expect(addAchievement(home, read(vault, path), { ...win, date: '2026-12-32' }, options)).rejects.toThrow(ShapeError);
  // The checks of the write itself: a note whose front matter is broken takes no line, in a dry run too.
  await expect(addAchievement(home, read(vault, broken), win, options)).rejects.toThrow('projects/broken.md: its front matter is broken');
  expect(note()).toBe(text);
  expect(events).toEqual([]);
  expect(readdirSync(home)).toEqual([]);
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

test('supersede: the preview shows both lines and writes nothing; the old line\'s status changes, the new line follows with supersedes', async () => {
  writeFileSync(join(vault, path), decisions);
  const preview = await previewSupersede(home, vault, 'd000001', next, { client: 'test' });
  expect(preview).toEqual({
    id: 'd000001', note: path, line: 5, before: '- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001',
    after: kept1, new: { line: 9, text: nextLine },
  });
  // A preview and a dry run write nothing to the vault or the config folder.
  expect(note()).toBe(decisions);
  expect(readdirSync(home)).toEqual([]);
  expect(await supersedeDecision(home, vault, 'd000001', next, { client: 'test', dryRun: true })).toEqual({
    note: path, dryRun: true, line: 9, text: nextLine, supersedes: { id: 'd000001', line: 5, text: kept1 },
  });
  expect(note()).toBe(decisions);
  expect(readdirSync(home)).toEqual([]);
  const result = await supersedeDecision(home, vault, 'd000001', next, { client: 'test' });
  const d = id(result.text);
  expect(d).toMatch(/^d[0-9a-z]{6}$/);
  expect(result).toEqual({ note: path, id: d, line: 9, text: `${nextLine} ^${d}`, supersedes: { id: 'd000001', line: 5, text: kept1 } });
  expect(note()).toBe(superseded(d));
  expect(readdirSync(home)).toEqual([]);
});

test('superseded event: the batch emits exactly one decision.superseded and no item.added', async () => {
  writeFileSync(join(vault, path), decisions);
  const events: VaultEvent[] = [];
  const result = await supersedeDecision(home, vault, 'd000001', next, { client: 'test', onEvent: (event) => events.push(event) });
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
  const result = await supersedeDecision(home, vault, 'd000001', next, { client: 'test' });
  expect(note()).toBe(`## Decisions\n\n- Keep the old checkout [status:: superseded] (source: chat) ^d000001\n${nextLine} ^${id(result.text)}\n`);
});

test('supersede refusals: a new line that breaks a rule at apply writes nothing and emits an event', async () => {
  writeFileSync(join(vault, path), decisions);
  await previewSupersede(home, vault, 'd000001', { ...next, text: 'Pay the salary early' }, { client: 'test' });
  writeFileSync(join(vault, 'rules.md'), '## Your rules\n\n### Pay\n\nSkip line: salary\n');
  const events: VaultEvent[] = [];
  const onEvent = (event: VaultEvent) => events.push(event);
  await expect(supersedeDecision(home, vault, 'd000001', { ...next, text: 'Pay the salary early' }, { client: 'test', onEvent }))
    .rejects.toThrow(RuleError);
  expect(note()).toBe(decisions);
  expect(readdirSync(home)).toEqual([]);
  expect(events.map((event) => event.type === 'rule.blocked' && event.rule)).toEqual(['Pay']);
});

test('supersede puts the new line under the first ## Decisions and gives each line its number after the write', async () => {
  const text = '## Decisions\n\n- 2026-11-01 First [status:: accepted] (source: chat) ^d000011\n\n## Decisions\n\n' +
    '- 2026-12-01 Second [status:: accepted] (source: chat) ^d000012\n';
  writeFileSync(join(vault, path), text);
  const preview = await previewSupersede(home, vault, 'd000012', next, { client: 'test' });
  expect([preview.line, preview.new.line]).toEqual([7, 4]);
  const result = await supersedeDecision(home, vault, 'd000012', next, { client: 'test' });
  expect([result.line, result.supersedes.line]).toEqual([4, 8]);
  const rows = note().split('\n');
  expect(rows[3]).toBe(result.text);
  expect(rows[7]).toBe(result.supersedes.text);
});

test('supersede checks the id again under the vault lock: a note that took the id while it waited refuses it', async () => {
  writeFileSync(join(vault, path), decisions);
  const lock = join(home, 'vault.lock');
  writeFileSync(lock, `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  setTimeout(() => {
    writeFileSync(join(vault, 'projects/copy.md'), '## Decisions\n\n- 2026-12-01 Copy [status:: accepted] (source: chat) ^d000001\n');
    unlinkSync(lock);
  }, 200);
  await expect(supersedeDecision(home, vault, 'd000001', next, { client: 'test', wait: 5000 }))
    .rejects.toThrow('^d000001 stands on more than one line');
  expect(note()).toBe(decisions);
});

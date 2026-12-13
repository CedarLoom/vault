import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { addCommitment, addTask, ConflictError, read, RuleError, type VaultEvent } from '../src/index.ts';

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

test('task add refuses a line of a rule by the rule only, also with an open twin, and its shape error quotes no text', async () => {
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
  const shape = await addTask(home, read(vault, path), { text: 'Book diagnosis call ', source: 'chat' }, { client: 'test' })
    .catch((error: unknown) => error as Error);
  expect(shape.message).not.toContain('diagnosis');
  expect(note()).toBe(text);
});

test('a duplicate check refuses a note that changed after it was read', async () => {
  writeFileSync(join(vault, path), '# Billing\n\n## Tasks\n\n- [ ] Pay (source: chat)\n');
  const snapshot = read(vault, path);
  writeFileSync(join(vault, path), '# Billing\n\n## Tasks\n\n- [-] Pay (source: chat)\n');
  await expect(addTask(home, snapshot, { text: 'Pay', source: 'chat' }, { client: 'test' })).rejects.toThrow(ConflictError);
  expect(note()).toBe('# Billing\n\n## Tasks\n\n- [-] Pay (source: chat)\n');
});

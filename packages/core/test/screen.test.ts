import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { writeNotes } from '../src/gateway.ts';
import { type Addition, append, read, RuleError, type VaultEvent } from '../src/index.ts';
import { brain } from './shipped.ts';

// A scratch config folder and vault per test: never the real ones.
let dir: string;
let vault: string;
let home: string;
const path = 'projects/billing.md';
const plain = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n';
const rules = [
  '# Rules', '', '## Employer rules', '', 'No figures before they are public.', '', '## Your rules', '',
  '### Pay', '', 'Skip line: salary', '', '### Payroll channel', '', 'Skip: #payroll', '',
].join('\n');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'screen-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(vault, path), plain);
  writeFileSync(join(vault, 'rules.md'), rules);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const line = (text: string): Addition => ({ kind: 'log', text: `- 2026-12-12 ${text} (source: chat)` });
const clean = line('Sent the invoices');
const note = () => readFileSync(join(vault, path), 'utf8');
// Built from parts, so no scanner takes the test's fakes for real secrets.
const tail = 'Zq7Xw3Kp9Rt2Vm5Ny8Lb4Hc6Jd1Fg0SaE'.repeat(2);

async function refused(additions: Addition[], onEvent?: (event: VaultEvent) => void) {
  const error = await append(brain, home, read(vault, path), additions, { client: 'cli', onEvent }).then(
    () => undefined, (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(RuleError);
  return error as RuleError;
}

test('a skip line term refuses the whole batch with the rule heading and leaves the note unchanged', async () => {
  const error = await refused([clean, line('Asked Sam about his SALARY band')]);
  expect(error.rule).toBe('Pay');
  expect(error.message).toBe('refused by the rule "Pay" in rules.md');
  expect(note()).toBe(plain);
  const [added] = await append(brain, home, read(vault, path), [clean], { client: 'cli' });
  expect(note()).toBe(`${plain}${added.text}\n`);
});

test('a skip line term matches the text in another Unicode form', async () => {
  writeFileSync(join(vault, 'rules.md'), `${rules}\n### Jose\n\nSkip line: Jos\u00e9\n`);
  const error = await refused([line('Met JOSE\u0301 at the fair')]);
  expect(error.rule).toBe('Jose');
  expect(note()).toBe(plain);
});

test('a byte order mark before the first heading of rules.md keeps that rule', async () => {
  writeFileSync(join(vault, 'rules.md'), '\uFEFF## Your rules\n\nSkip: salary\n');
  const error = await refused([line('Asked about the salary band')]);
  expect(error.rule).toBe('Your rules');
  expect(note()).toBe(plain);
});

test('a skip term refuses', async () => {
  const error = await refused([line('Read the thread in #Payroll')]);
  expect(error.message).toBe('refused by the rule "Payroll channel" in rules.md');
  expect(note()).toBe(plain);
});

test.each([
  ['a GitHub token', `Token ghp_${tail.slice(0, 36)} for the build`, 'GitHub token'],
  ['a private key header', ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' '), 'private key'],
])('a token-shaped string refuses: %s', async (_, text, kind) => {
  rmSync(join(vault, 'rules.md'));
  const error = await refused([line(text)]);
  expect(error.rule).toBe(`secret: ${kind}`);
  expect(error.message).toBe(`refused: a line holds a likely ${kind}`);
  expect(note()).toBe(plain);
});

// R7: a refusal and a screen drop are reported by their rule.blocked event alone, which holds no text.
test('blocked writes nothing: a refused append and a screen drop each emit one rule.blocked and leave the config folder as it was', async () => {
  const before = readdirSync(home);
  const events: VaultEvent[] = [];
  const error = await refused([line('Posted in #payroll')], (event) => events.push(event));
  expect(error.rule).toBe('Payroll channel');
  expect(events).toEqual([{ type: 'rule.blocked', rule: 'Payroll channel', client: 'cli', at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) }]);
  expect(readdirSync(home)).toEqual(before);
  events.length = 0;
  const result = await writeNotes(brain, home, vault, 'plan', [{ note: path, kind: 'append', additions: [line('Salary band')] }], {
    client: 'cli', drop: true, onEvent: (event) => events.push(event),
  });
  expect(result.skipped).toEqual(['a line for projects/billing.md was left out by the rule "Pay"']);
  expect(events).toEqual([{ type: 'rule.blocked', rule: 'Pay', client: 'cli', at: expect.any(String) }]);
  expect(readdirSync(home)).toEqual(before);
  expect(note()).toBe(plain);
});

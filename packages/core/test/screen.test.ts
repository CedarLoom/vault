import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { type Addition, append, read, RuleError, type VaultEvent } from '../src/index.ts';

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
  const error = await append(home, read(vault, path), additions, { client: 'cli', onEvent }).then(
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
  const [added] = await append(home, read(vault, path), [clean], { client: 'cli' });
  expect(note()).toBe(`${plain}${added.text}\n`);
});

test('a skip line term matches the text in another Unicode form', async () => {
  writeFileSync(join(vault, 'rules.md'), `${rules}\n### Jose\n\nSkip line: Jos\u00e9\n`);
  const error = await refused([line('Met JOSE\u0301 at the fair')]);
  expect(error.rule).toBe('Jose');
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

test('the refusal audit line and rule.blocked event hold no text', async () => {
  const events: VaultEvent[] = [];
  await refused([line('Salary band')], (event) => events.push(event));
  const lines = readFileSync(join(home, 'audit.jsonl'), 'utf8').split('\n');
  expect(lines).toHaveLength(2);
  const entry = JSON.parse(lines[0]);
  expect(entry).toEqual({ at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), client: 'cli', op: 'append', blocked: 'Pay' });
  expect(events).toEqual([{ type: 'rule.blocked', rule: 'Pay', client: 'cli', at: entry.at }]);
  expect(existsSync(join(home, 'vault.lock'))).toBe(false);
});

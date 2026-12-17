import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { writeNotes } from '../../src/core/gateway.ts';
import { rules as readRules, screen } from '../../src/core/screen.ts';
import { type Addition, append, read, RuleError } from '../../src/core/index.ts';
import { brain } from './shipped.ts';

// A scratch config folder and vault per test: never the real ones.
let dir: string;
let vault: string;
let home: string;
const path = 'projects/billing.md';
const plain = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n';
const rules = [
  '# Rules', '', '## Employer rules', '', 'No figures before they are public.', '', '## Your rules', '',
  '### Pay', '', 'Skip: salary', '', '### Payroll channel', '', 'Skip: #payroll', '',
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

async function refused(additions: Addition[]) {
  const error = await append(brain, home, read(vault, path), additions, { client: 'cli' }).then(
    () => undefined, (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(RuleError);
  return error as RuleError;
}

test('a Skip line: heading of an older rules.md is no rule the screen applies', () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n### Pay\n\nSkip line: salary\n');
  expect(readRules(vault)).toEqual([{ heading: 'Rules', terms: [] }, { heading: 'Pay', terms: [] }]);
});

test('a Skip: term refuses the whole batch with the rule heading and leaves the note unchanged', async () => {
  const error = await refused([clean, line('Asked Sam about his SALARY band')]);
  expect(error.rule).toBe('Pay');
  expect(error.message).toBe('refused by the rule "Pay" in rules.md');
  expect(note()).toBe(plain);
  const [added] = await append(brain, home, read(vault, path), [clean], { client: 'cli' });
  expect(note()).toBe(`${plain}${added.text}\n`);
});

test('a Skip: term matches the text in another Unicode form', async () => {
  writeFileSync(join(vault, 'rules.md'), `${rules}\n### Jose\n\nSkip: Jos\u00e9\n`);
  const error = await refused([line('Met JOSE\u0301 at the fair')]);
  expect(error.rule).toBe('Jose');
  expect(note()).toBe(plain);
});

test('a Skip: term matches a whole word only: a digit, `_`, a symbol or a change of case ends a word', () => {
  const hr = [{ heading: 'HR', terms: ['hr'] }];
  for (const text of ['Met HR today', 'hr-team call', 'hr2 build', 'hr_x', 'HRPolicy.pdf']) expect(screen(hr, [text])?.rule).toBe('HR');
  for (const text of ['three items', 'went through it', 'shr', 'Hrs']) expect(screen(hr, [text])).toBeUndefined();
  const pay = [{ heading: 'Pay', terms: ['payroll'] }];
  for (const text of ['inbox/Payroll_Q3.pdf', 'payroll2026.pdf', 'JohnPayroll.pdf', 'Jos\u00e9Payroll.pdf'.normalize('NFD'), 'PAYROLL']) expect(screen(pay, [text])?.rule).toBe('Pay');
  expect(screen(pay, ['payrolls'])).toBeUndefined();
  const paypal = [{ heading: 'PayPal', terms: ['paypal'] }];
  for (const text of ['paid by PayPal', 'PayPalReport.pdf', 'JohnPayPal', 'PAYPALReport']) expect(screen(paypal, [text])?.rule).toBe('PayPal');
  expect(screen(paypal, ['paypalreport'])).toBeUndefined();
  expect(screen([{ heading: 'Git', terms: ['github'] }], ['GitHubActions.md'])?.rule).toBe('Git');
});

test('a Skip: term matches in any accent, and anywhere in a script written without blanks', () => {
  const jose = [{ heading: 'Jose', terms: ['jose'] }];
  for (const text of ['met Jos\u00e9', 'met Jose\u0301', 'met JOSE']) expect(screen(jose, [text])?.rule).toBe('Jose');
  expect(screen([{ heading: 'Jose', terms: ['jos\u00e9'] }], ['met jose'])?.rule).toBe('Jose');
  // The modifier apostrophe is a letter of its word: `сім` (seven) is no word of `сімʼя` (family).
  expect(screen([{ heading: 'Seven', terms: ['\u0441\u0456\u043c'] }], ['\u0441\u0456\u043c\u02bc\u044f'])).toBeUndefined();
  for (const [term, text] of [['\u7d66\u4e0e', '\u7d66\u4e0e\u306e\u4ea4\u6e09'], ['\uc5f0\ubd09', '\uc5f0\ubd09\uc740'], ['\u0e40\u0e07\u0e34\u0e19', '\u0e40\u0e07\u0e34\u0e19\u0e40\u0e14\u0e37\u0e2d\u0e19'], ['hr', 'HR\u306e\u62c5\u5f53'], ['hr', '\u4eba\u4e8b\u304cHR\u90e8'.normalize('NFD')], ['hr', '\u4eba\u4e8b\u304cHR\u90e8'], ['\u30b3\u30fc\u30d2\u30fc', '\u30b3\u30fc\u30d2\u30fcshop']]) {
    expect(screen([{ heading: 'Rule', terms: [term as string] }], [text as string])?.rule).toBe('Rule');
  }
});

test('a Skip: term of several words matches the phrase across any blanks, and a term with a symbol at its end matches', () => {
  const band = [{ heading: 'Pay', terms: ['salary band'] }];
  expect(screen(band, ['the SALARY   band is set'])?.rule).toBe('Pay');
  for (const text of ['the salary is set', 'band salary', 'salary bands', 'salaryband']) expect(screen(band, [text])).toBeUndefined();
  const named = [{ heading: 'John', terms: ['john smith'] }, { heading: 'HR', terms: ['hr policy'] }];
  expect(screen(named, ['inbox/JohnSmith_notes.md'])?.rule).toBe('John');
  expect(screen(named, ['HRPolicy.pdf'])?.rule).toBe('HR');
  expect(screen(named, ['johnsmith'])).toBeUndefined();
  expect(screen([{ heading: 'Accent', terms: ['\u0301'] }], ['meeting notes'])).toBeUndefined();
  const symbols = [{ heading: 'Lang', terms: ['c++'] }, { heading: 'Keys', terms: ['sk-ant-'] }];
  expect(screen(symbols, ['wrote C++ code'])?.rule).toBe('Lang');
  expect(screen(symbols, ['key sk-ant-abc'])?.rule).toBe('Keys');
  expect(screen(symbols, ['task-ant-abc'])).toBeUndefined();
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

test('a Slack webhook path refuses regardless of host prefix, while ordinary service paths pass', async () => {
  rmSync(join(vault, 'rules.md'));
  const pathPart = `/services/T0QX7WZ3K/B0RT2VM5N/${tail.slice(0, 24)}`;
  expect(screen([], [pathPart])?.rule).toBe('secret: Slack webhook');
  for (const text of [`https://hooks.slack.com${pathPart}`, `https://sub.hooks.slack.com${pathPart}`, `https://proxy.example${pathPart}`]) {
    const error = await refused([line(text)]);
    expect(error.rule).toBe('secret: Slack webhook');
    expect(note()).toBe(plain);
  }
  const added = await append(brain, home, read(vault, path), [line('Checked /services/TLS/BACKUP/status')], { client: 'cli' });
  expect(added).toHaveLength(1);
});

// R7: a refusal and a screen drop are reported by their rule alone, never the text.
test('blocked writes nothing: a refused append and a screen drop name their rule and leave the config folder as it was', async () => {
  const before = readdirSync(home);
  const error = await refused([line('Posted in #payroll')]);
  expect(error.rule).toBe('Payroll channel');
  expect(readdirSync(home)).toEqual(before);
  const result = await writeNotes(brain, home, vault, 'plan', [{ note: path, kind: 'append', additions: [line('Salary band')] }], {
    client: 'cli', drop: true,
  });
  expect(result.skipped).toEqual(['a line for projects/billing.md was left out by the rule "Pay"']);
  expect(readdirSync(home)).toEqual(before);
  expect(note()).toBe(plain);
});

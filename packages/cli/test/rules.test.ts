import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test('rules commands: cvault rules screen skips and logs a forbidden inbox file, cvault rules audit lists a note by its rule', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-rules-')));
  scratch.push(home);
  const run = (args: string[]) =>
    spawnSync(process.execPath, [cvault, ...args], { env: { PATH: process.env.PATH, HOME: home, ...(process.env.TZ && { TZ: process.env.TZ }) }, encoding: 'utf8' });
  const vault = join(home, 'brain');
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  writeFileSync(join(vault, 'inbox/pay.txt'), 'from #payroll\n');
  writeFileSync(join(vault, 'inbox/plan.txt'), 'the plan\n');
  writeFileSync(join(vault, 'projects/ops.md'), '# ops\n\nfrom #payroll\n');

  const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  expect(run(['rules', 'screen'])).toMatchObject({ status: 0, stdout: `${day}\tpay.txt\tNo payroll\n`, stderr: '' });
  expect(readFileSync(join(vault, 'skipped.log'), 'utf8')).toBe(`${day}\tpay.txt\tNo payroll\n`);
  expect([existsSync(join(vault, 'inbox/skipped/pay.txt')), existsSync(join(vault, 'inbox/plan.txt'))]).toEqual([true, true]);
  expect(run(['rules', 'audit'])).toMatchObject({ status: 0, stdout: 'projects/ops.md\tNo payroll\n', stderr: '' });
  expect(run(['rules', 'skip']).status).toBe(2);
});

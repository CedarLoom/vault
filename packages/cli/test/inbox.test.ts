import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));

// A scratch HOME per test that holds the config folder and the vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test('cvault inbox saves files and text, and a failed item exits 1', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-inbox-')));
  scratch.push(home);
  const run = (args: string[], input = '') =>
    spawnSync(process.execPath, [cvault, ...args], { env: { PATH: process.env.PATH, HOME: home }, input, encoding: 'utf8' });
  const vault = join(home, 'brain');
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  writeFileSync(join(vault, 'projects/shop.md'), '# shop\n');
  writeFileSync(join(home, 'a.txt'), 'A\n');

  const saved = run(['inbox', 'shop', join(home, 'a.txt'), join(home, 'missing.txt')]);
  expect(saved).toMatchObject({
    status: 1, stdout: `${join(vault, 'inbox/shop/a.txt')}\n`, stderr: `cvault inbox: no such file or folder: ${join(home, 'missing.txt')}\n`,
  });
  const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  expect(run(['inbox', 'general', '--text'], 'pasted')).toMatchObject({ status: 0, stdout: `${join(vault, `inbox/general/${day}.md`)}\n` });
  expect(run(['inbox', 'billing', join(home, 'a.txt')])).toMatchObject({
    status: 2, stderr: 'cvault inbox: no project note projects/billing.md or projects/billing/billing.md: save into general instead\n',
  });
  expect(run(['inbox', 'shop']).status).toBe(2);
});

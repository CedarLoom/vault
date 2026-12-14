import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));

// A scratch HOME per test that holds the config folder, the vault and the exports folder.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test('inbox commands: sb inbox saves files and text, sb exports files a topic, and a failed item exits 1', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sb-inbox-')));
  scratch.push(home);
  const run = (args: string[], input = '') =>
    spawnSync(process.execPath, [sb, ...args], { env: { PATH: process.env.PATH, HOME: home }, input, encoding: 'utf8' });
  const vault = join(home, 'brain');
  expect(run(['init', '--vault', '~/brain']).status).toBe(0);
  // Without an exports folder in the config, exports prints nothing.
  expect([run(['exports']).status, run(['exports']).stdout]).toEqual([0, '']);
  writeFileSync(join(vault, 'projects/shop.md'), '# shop\n');
  writeFileSync(join(home, 'a.txt'), 'A\n');

  const saved = run(['inbox', 'shop', join(home, 'a.txt'), join(home, 'missing.txt')]);
  expect(saved).toMatchObject({
    status: 1, stdout: `${join(vault, 'inbox/shop/a.txt')}\n`, stderr: `sb inbox: no such file or folder: ${join(home, 'missing.txt')}\n`,
  });
  const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  expect(run(['inbox', 'general', '--text'], 'pasted')).toMatchObject({ status: 0, stdout: `${join(vault, `inbox/general/${day}.md`)}\n` });
  expect(run(['inbox', 'billing', join(home, 'a.txt')])).toMatchObject({
    status: 2, stderr: 'sb inbox: no project note projects/billing.md or projects/billing/billing.md: save into general instead\n',
  });
  expect(run(['inbox', 'shop']).status).toBe(2);

  const file = join(home, '.config/second-brain/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), exports: '~/exports' }));
  mkdirSync(join(home, 'exports/shop'), { recursive: true });
  writeFileSync(join(home, 'exports/shop/b.md'), 'B\n');
  utimesSync(join(home, 'exports/shop/b.md'), new Date(Date.now() - 3600000), new Date(Date.now() - 3600000));
  const ex = join(home, 'exports');
  expect(run(['exports'])).toMatchObject({
    status: 0,
    stdout: `copied "${join(ex, 'shop/b.md')}" to "${join(vault, 'inbox/shop/b.md')}", moved it to "${join(ex, '_done/shop/b.md')}"\n` +
      `wrote "${join(ex, 'topics.txt')}"\n`,
  });
  expect(readFileSync(join(vault, 'inbox/shop/b.md'), 'utf8')).toBe('B\n');
});

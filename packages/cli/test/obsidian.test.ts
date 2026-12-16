import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));
const root = fileURLToPath(new URL('../../..', import.meta.url));

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test('cvault obsidian prepares and opens the vault; removed tools and plugins commands are refused', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-obsidian-')));
  scratch.push(home);
  const plugin = join(home, 'plugin');
  cpSync(join(root, 'test/fixtures/product/obsidian'), join(plugin, 'obsidian'), { recursive: true });
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const run = (args: string[]) =>
    spawnSync(process.execPath, [cvault, ...args], { env: { PATH: bin, HOME: home }, encoding: 'utf8' });

  // Removed commands no longer exist.
  expect(run(['tools', '--dir', plugin]).status).toBe(1);

  const vault = join(home, 'brain');
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  expect(run(['obsidian', 'prepare', '--dir', plugin])).toMatchObject({ status: 0, stdout: 'created Projects.base\ncreated People.base\ncreated Home.md\n' });
  expect(existsSync(join(vault, 'Home.md'))).toBe(true);
  expect(run(['obsidian', 'prepare']).status).toBe(2);
  expect(run(['obsidian', 'plugins', '--dir', plugin]).status).toBe(2);

  // open hands Obsidian's vault list to the platform's opener, a fake one here, as Obsidian does not know the vault.
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  writeFileSync(join(bin, opener), `#!/bin/sh\necho "$@" >> "${join(home, 'opener.calls')}"\n`);
  chmodSync(join(bin, opener), 0o755);
  expect(run(['obsidian', 'open'])).toMatchObject({ status: 0, stdout: `opened Obsidian's vault list. In Obsidian, choose Open folder as vault and pick ${vault}; Obsidian then knows the vault.\n` });
  const calls = () => (existsSync(join(home, 'opener.calls')) ? readFileSync(join(home, 'opener.calls'), 'utf8') : '');
  for (let i = 0; i < 100 && calls() !== 'obsidian://choose-vault\n'; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  expect(readFileSync(join(home, 'opener.calls'), 'utf8')).toBe('obsidian://choose-vault\n');
});

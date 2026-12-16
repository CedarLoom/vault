import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));
const root = fileURLToPath(new URL('../../..', import.meta.url));

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test('cvault obsidian prepares the vault; open and the removed tools and plugins commands print the usage', () => {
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

  expect(run(['obsidian', 'open'])).toMatchObject({ status: 2, stderr: 'usage: cvault obsidian prepare --dir <plugin folder>\n' });
});

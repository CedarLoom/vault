import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const root = fileURLToPath(new URL('../../..', import.meta.url));

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test('tools commands: sb tools lists and installs by tools.json, sb obsidian prepares the vault and installs a pinned plugin', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sb-tools-')));
  scratch.push(home);
  // A plugin folder whose tools.json names only fake commands, and a bin folder as the whole PATH beside node's.
  const plugin = join(home, 'plugin');
  cpSync(join(root, 'obsidian'), join(plugin, 'obsidian'), { recursive: true });
  const bin = join(home, 'bin');
  mkdirSync(bin);
  for (const name of ['fake-installer', 'fake-verify']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "$@" >> "${join(home, `${name}.calls`)}"\nexit 0\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const fake = { detect: { paths: ['~/Apps/Fake.app'], commands: [] }, install: ['fake-installer', '--cask', 'fake'], verify: ['fake-verify'] };
  const main = 'dataview main';
  const asset = { url: `data:text/plain;base64,${Buffer.from(main).toString('base64')}`, sha256: createHash('sha256').update(main).digest('hex') };
  const plugins = [{ id: 'dataview', name: 'Dataview', version: '0.5.68', assets: { 'main.js': asset } }];
  writeFileSync(join(plugin, 'tools.json'), JSON.stringify({ obsidian: { name: 'Fake', purpose: 'A test tool', download: 'https://example.com/fake', darwin: fake, linux: fake, plugins } }));
  const run = (args: string[]) =>
    spawnSync(process.execPath, [sb, ...args], { env: { PATH: bin, HOME: home }, encoding: 'utf8' });

  expect(run(['tools', '--dir', plugin])).toMatchObject({ status: 0, stdout: 'obsidian\tFake\tmissing\tfake-installer --cask fake\tA test tool\n' });
  expect(run(['tools', '--dir', plugin, 'install', 'obsidian'])).toMatchObject({ status: 0, stdout: 'installed Fake\n' });
  expect(readFileSync(join(home, 'fake-installer.calls'), 'utf8')).toBe('--cask fake\n');
  expect(run(['tools', '--dir', plugin, 'install', 'nothing'])).toMatchObject({ status: 2, stderr: 'sb tools: no tool "nothing" in tools.json\n' });
  expect(run(['tools']).status).toBe(2);

  const vault = join(home, 'brain');
  expect(run(['init', '--vault', '~/brain']).status).toBe(0);
  expect(run(['obsidian', 'prepare', '--dir', plugin])).toMatchObject({ status: 0, stdout: 'created Projects.base\ncreated People.base\ncreated Home.md\n' });
  expect(run(['obsidian', 'plugins', '--dir', plugin])).toMatchObject({
    status: 0, stdout: 'installed Dataview 0.5.68 in .obsidian/plugins/dataview\ncreated .obsidian/community-plugins.json: Dataview on\n',
  });
  expect(readFileSync(join(vault, '.obsidian/plugins/dataview/main.js'), 'utf8')).toBe(main);
  expect(existsSync(join(vault, 'Home.md'))).toBe(true);
  expect(run(['obsidian', 'prepare']).status).toBe(2);

  // open hands Obsidian's vault list to the platform's opener, a fake one here, as Obsidian does not know the vault.
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  writeFileSync(join(bin, opener), `#!/bin/sh\necho "$@" >> "${join(home, 'opener.calls')}"\n`);
  chmodSync(join(bin, opener), 0o755);
  expect(run(['obsidian', 'open'])).toMatchObject({ status: 0, stdout: `opened Obsidian's vault list. In Obsidian, choose Open folder as vault and pick ${vault}; Obsidian then knows the vault.\n` });
  // The shell makes the file before it writes the line, so the wait is for the whole line.
  const calls = () => (existsSync(join(home, 'opener.calls')) ? readFileSync(join(home, 'opener.calls'), 'utf8') : '');
  for (let i = 0; i < 100 && calls() !== 'obsidian://choose-vault\n'; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  expect(readFileSync(join(home, 'opener.calls'), 'utf8')).toBe('obsidian://choose-vault\n');
});

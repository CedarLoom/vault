import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../core/shipped.ts';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));
const root = fileURLToPath(new URL('../..', import.meta.url));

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
  expect(run(['obsidian', 'prepare', '--dir', plugin])).toMatchObject({ status: 0, stdout: 'created Home.md\ncreated People.base\ncreated Projects.base\n' });
  expect(existsSync(join(vault, 'Home.md'))).toBe(true);
  expect(run(['obsidian', 'prepare']).status).toBe(2);
  expect(run(['obsidian', 'plugins', '--dir', plugin]).status).toBe(2);

  expect(run(['obsidian', 'open'])).toMatchObject({ status: 2, stderr: 'usage: cvault obsidian prepare --dir <plugin folder>\n' });
});

test('cvault obsidian prepare commits the files it created in one commit, and a rerun that creates none commits nothing', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-obsidian-')));
  scratch.push(home);
  const plugin = join(home, 'plugin');
  cpSync(join(root, 'test/fixtures/product/obsidian'), join(plugin, 'obsidian'), { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  const run = (args: string[]) => spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  const vault = join(home, 'brain');
  const git = (...args: string[]) => spawnSync('git', args, { cwd: vault, env, encoding: 'utf8' }).stdout;
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  rmSync(join(plugin, 'obsidian/People.base'));
  writeFileSync(join(vault, 'People.base'), 'mine\n');
  expect(run(['obsidian', 'prepare', '--dir', plugin]).stdout).toBe('created Home.md\ncreated Projects.base\n');
  expect(git('show', '--name-only', '--format=%s', 'HEAD')).toBe('cvault: obsidian presets in Home.md, Projects.base\n\nHome.md\nProjects.base\n');
  expect(git('status', '--short')).toBe('?? People.base\n');
  const head = git('rev-parse', 'HEAD');
  expect(run(['obsidian', 'prepare', '--dir', plugin]).stdout).toBe('kept Home.md\nkept Projects.base\n');
  expect(git('rev-parse', 'HEAD')).toBe(head);
});

test('in a team vault off a review branch cvault obsidian prepare copies nothing, and init still writes the .gitignore', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-obsidian-')));
  scratch.push(home);
  const plugin = join(home, 'plugin');
  cpSync(join(root, 'test/fixtures/product/obsidian'), join(plugin, 'obsidian'), { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  const run = (args: string[]) => spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  const vault = join(home, 'brain');
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain', '--profile', 'team']).status).toBe(0);
  expect(existsSync(join(vault, '.gitignore'))).toBe(true);
  expect(run(['obsidian', 'prepare', '--dir', plugin])).toMatchObject({
    status: 2, stderr: 'cvault obsidian: a team vault pushes its review branch, and the repository has no remote: add one with git remote add <name> <url>\n',
  });
  expect(existsSync(join(vault, 'Home.md'))).toBe(false);
});

import { spawnSync } from 'node:child_process';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { ignoreRaw } from '../../src/core/index.ts';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));
const schemaFile = fileURLToPath(new URL('../fixtures/product/schema.json', import.meta.url));
const lines = '# cvault: raw inbox files, their archive and skipped.log stay out of git\n';
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A config folder and an empty vault folder in a scratch folder, without git.
function scratch() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-ignore-')));
  dirs.push(dir);
  mkdirSync(join(dir, 'config'));
  mkdirSync(join(dir, 'vault'));
  const at = (path: string) => join(dir, 'vault', path);
  return { dir, at, ignore: () => ignoreRaw(join(dir, 'config'), join(dir, 'vault'), { client: 'cli' }) };
}

test('ignoreRaw keeps every byte of a CRLF .gitignore and adds only the lines it lacks, a negation counting as the user\'s line', async () => {
  const { at, ignore } = scratch();
  writeFileSync(at('.gitignore'), 'node_modules\r\n!inbox/\r\n');
  expect(await ignore()).toBeUndefined();
  expect(readFileSync(at('.gitignore'), 'utf8')).toBe(`node_modules\r\n!inbox/\r\n${lines}/archive/\n/skipped.log\n`);
  expect(await ignore()).toBeUndefined();
  expect(readFileSync(at('.gitignore'), 'utf8')).toBe(`node_modules\r\n!inbox/\r\n${lines}/archive/\n/skipped.log\n`);
});

test('ignoreRaw leaves a .gitignore that is a link, a hard link or a folder as it is and says so', async () => {
  const { dir, at, ignore } = scratch();
  const message = 'git: .gitignore: the vault\'s .gitignore is no regular file with one link: add /inbox/, /archive/, /skipped.log to it by hand';
  writeFileSync(join(dir, 'outside'), 'x\n');
  symlinkSync(join(dir, 'outside'), at('.gitignore'));
  expect(await ignore()).toBe(message);
  rmSync(at('.gitignore'));
  linkSync(join(dir, 'outside'), at('.gitignore'));
  expect(await ignore()).toBe(message);
  expect(readFileSync(join(dir, 'outside'), 'utf8')).toBe('x\n');
  rmSync(at('.gitignore'));
  mkdirSync(at('.gitignore'));
  expect(await ignore()).toBe(message);
});

test('ignoreRaw reports a .gitignore it cannot read and a repository that cannot commit now, and writes nothing', async () => {
  const { at, ignore } = scratch();
  writeFileSync(at('.gitignore'), 'mine\n');
  chmodSync(at('.gitignore'), 0o000);
  expect(await ignore()).toMatch(/^git: \.gitignore: EACCES: permission denied, open /);
  chmodSync(at('.gitignore'), 0o644);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };
  const git = (...args: string[]) => spawnSync('git', args, { cwd: at(''), env, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('add', '.gitignore');
  git('commit', '-qm', 'start');
  git('checkout', '-q', '--detach');
  expect(await ignore()).toBe('git: .gitignore: the repository cannot commit now (a merge or rebase, a detached HEAD or no git identity): the next run adds the lines');
  expect(readFileSync(at('.gitignore'), 'utf8')).toBe('mine\n');
});

test('cvault init under umask 077 creates a .gitignore others can read, so the first commit holds it', () => {
  const { dir } = scratch();
  const env = {
    PATH: process.env.PATH, HOME: dir, CVAULT_HOME: join(dir, 'cvault'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const vault = join(dir, 'brain');
  // The CLI under umask 077, set in its own process before it loads: argv keeps the CLI's path at [1], as a run of it does.
  const r = spawnSync(process.execPath, ['--eval', 'process.umask(0o077); await import(process.argv[1]);', cvault, 'init', '--schema', schemaFile, '--vault', vault], { env, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  expect(statSync(join(vault, '.gitignore')).mode & 0o777).toBe(0o644);
  expect(spawnSync('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: vault, env, encoding: 'utf8' }).stdout).toContain('.gitignore\n');
});

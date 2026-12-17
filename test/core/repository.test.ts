import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConflictError, LockError, read, startRepository } from '../../src/core/index.ts';

// A scratch config folder and vault per test, and a git identity and config of their own: never the real ones.
let dir: string;
let vault: string;
let home: string;
const path = 'projects/billing.md';
const before = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n- 2026-12-02 My own line\n';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'repository-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(vault, path), before);
  writeFileSync(join(dir, 'gitconfig'), '[init]\n\tdefaultBranch = main\n');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function git(...args: string[]) {
  const result = spawnSync('git', args, { cwd: vault, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

test('repository lock: a held vault lock starts no repository', async () => {
  // A lock of this host whose process runs: this test's.
  writeFileSync(join(home, 'vault.lock'), `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  const snapshot = read(vault, path);
  await expect(startRepository(home, vault, [snapshot], { client: 'cvault', wait: 50 })).rejects.toThrow(LockError);
  expect(readFileSync(join(vault, path), 'utf8')).toBe(before);
  expect(existsSync(join(vault, '.git'))).toBe(false);
});

test('repository: a note changed after it was read starts no repository and keeps the change', async () => {
  const snapshot = read(vault, path);
  const changed = `${before}- 2026-12-03 Typed in Obsidian (source: chat)\n`;
  writeFileSync(join(vault, path), changed);
  await expect(startRepository(home, vault, [snapshot], { client: 'cvault' })).rejects.toThrow(ConflictError);
  expect(readFileSync(join(vault, path), 'utf8')).toBe(changed);
  expect(existsSync(join(vault, '.git'))).toBe(false);
});

test('repository: the first commit holds only the notes given', async () => {
  writeFileSync(join(vault, 'projects/other.md'), '# Other\n\n## Log\n\n- 2026-12-01 Not given (source: chat)\n');
  const first = await startRepository(home, vault, [read(vault, path)], { client: 'cvault' });
  expect(git('show', '--format=%s', '--name-only', first)).toBe('cvault: start the repository with 1 notes\n\nprojects/billing.md\n');
  expect(git('show', `${first}:${path}`)).toBe(before);
  expect(git('status', '--porcelain')).toBe('?? projects/other.md\n');
});

test('repository: with no note given the first commit holds no file', async () => {
  const first = await startRepository(home, vault, [], { client: 'cvault' });
  expect(git('log', '--format=%H %s')).toBe(`${first} cvault: start the repository with 0 notes\n`);
  expect(git('ls-tree', '-r', '--name-only', 'HEAD')).toBe('');
  expect(git('status', '--porcelain')).toBe('?? projects/\n');
});

test('repository: a note an ignore rule matches stays out of the first commit and its count', async () => {
  writeFileSync(join(vault, 'projects/other.md'), '# Other\n');
  writeFileSync(join(vault, '.gitignore'), 'other.md\n');
  const first = await startRepository(home, vault, [read(vault, path), read(vault, 'projects/other.md')], { client: 'cvault' });
  expect(git('show', '--format=%s', '--name-only', first)).toBe('cvault: start the repository with 1 notes\n\n.gitignore\nprojects/billing.md\n');
});

test('repository identity: without a git identity no repository starts and no note changes', async () => {
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, '');
    vi.stubEnv(`GIT_${role}_EMAIL`, '');
  }
  writeFileSync(join(dir, 'gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  const snapshot = read(vault, path);
  await expect(startRepository(home, vault, [snapshot], { client: 'cvault' })).rejects.toThrow(/git var failed/);
  expect(existsSync(join(vault, '.git'))).toBe(false);
  expect(readFileSync(join(vault, path), 'utf8')).toBe(before);
});

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addIds, append, ConflictError, LockError, read, RuleError, startRepository } from '../src/index.ts';

// A scratch config folder and vault per test, and a git identity and config of their own: never the real ones.
let dir: string;
let vault: string;
let home: string;
const path = 'projects/billing.md';
const before = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n- 2026-12-02 My own line\n';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ids-'));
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

test('ids lock: a held vault lock writes no id and starts no repository', async () => {
  // A lock of this host whose process runs: this test's.
  writeFileSync(join(home, 'vault.lock'), `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  const snapshot = read(vault, path);
  await expect(addIds(home, snapshot, { client: 'migrate', wait: 50 })).rejects.toThrow(LockError);
  await expect(startRepository(home, vault, [snapshot], { client: 'migrate', wait: 50 })).rejects.toThrow(LockError);
  expect(readFileSync(join(vault, path), 'utf8')).toBe(before);
  expect(existsSync(join(vault, '.git'))).toBe(false);
  expect(existsSync(join(home, 'audit.jsonl'))).toBe(false);
});

test('ids: a note changed after it was read gets no id and keeps the change', async () => {
  const snapshot = read(vault, path);
  const changed = `${before}- 2026-12-03 Typed in Obsidian (source: chat)\n`;
  writeFileSync(join(vault, path), changed);
  await expect(addIds(home, snapshot, { client: 'migrate' })).rejects.toThrow(ConflictError);
  await expect(startRepository(home, vault, [snapshot], { client: 'migrate' })).rejects.toThrow(ConflictError);
  expect(readFileSync(join(vault, path), 'utf8')).toBe(changed);
  expect(existsSync(join(vault, '.git'))).toBe(false);
});

test('ids: a people note without the crm consent is refused, and a dry run of it writes no audit line', async () => {
  mkdirSync(join(vault, 'people'));
  writeFileSync(join(vault, 'people/sam.md'), '# Sam\n\n## Log\n\n- 2026-12-01 Prefers mail (source: chat)\n');
  const snapshot = read(vault, 'people/sam.md');
  await expect(addIds(home, snapshot, { client: 'migrate', dryRun: true })).rejects.toThrow(RuleError);
  expect(existsSync(join(home, 'audit.jsonl'))).toBe(false);
  await expect(addIds(home, snapshot, { client: 'migrate' })).rejects.toMatchObject({ rule: 'people: no crm consent' });
  expect(readFileSync(join(vault, 'people/sam.md'), 'utf8')).toBe(snapshot.text);
});

test('ids: the first commit holds only the notes given; each ids batch commits its note alone, with one audit line', async () => {
  writeFileSync(join(vault, 'projects/other.md'), '# Other\n\n## Log\n\n- 2026-12-01 Not given (source: chat)\n');
  const first = await startRepository(home, vault, [read(vault, path)], { client: 'migrate' });
  expect(git('show', '--format=%s', '--name-only', first)).toBe('migrate: start the repository with 1 notes\n\nprojects/billing.md\n');
  expect(git('show', `${first}:${path}`)).toBe(before);
  const [added] = await addIds(home, read(vault, path), { client: 'migrate' });
  expect(added).toEqual({ id: expect.stringMatching(/^l[0-9a-z]{6}$/), line: 5, text: `- 2026-12-01 Started (source: chat) ^${added.id}` });
  const after = before.replace('(source: chat)\n', `(source: chat) ^${added.id}\n`);
  expect(readFileSync(join(vault, path), 'utf8')).toBe(after);
  const head = git('rev-parse', 'HEAD').trim();
  expect(git('show', '--format=%s%n%P', '--name-only', head)).toBe(`migrate: id ${added.id} in ${path}\n${first}\n\n${path}\n`);
  expect(git('status', '--porcelain')).toBe('?? projects/other.md\n');
  expect(JSON.parse(readFileSync(join(home, 'audit.jsonl'), 'utf8'))).toEqual(
    { at: expect.any(String), client: 'migrate', op: 'ids', ids: [added.id], commit: head });
  // A second run has nothing to add.
  expect(await addIds(home, read(vault, path), { client: 'migrate' })).toEqual([]);
});

test('ids: a note an ignore rule matches stays out of the first commit and its count', async () => {
  writeFileSync(join(vault, 'projects/other.md'), '# Other\n');
  writeFileSync(join(vault, '.gitignore'), 'other.md\n');
  const first = await startRepository(home, vault, [read(vault, path), read(vault, 'projects/other.md')], { client: 'migrate' });
  expect(git('show', '--format=%s', '--name-only', first)).toBe('migrate: start the repository with 1 notes\n\nprojects/billing.md\n');
});

test('ids: a journal an ids batch left behind gets its audit line, with its commit, from the next batch', async () => {
  await startRepository(home, vault, [read(vault, path)], { client: 'migrate' });
  const start = git('rev-parse', 'HEAD').trim();
  const [added] = await addIds(home, read(vault, path), { client: 'migrate' });
  const record = JSON.parse(readFileSync(join(home, 'audit.jsonl'), 'utf8'));
  // As a crash after the commit and before the audit line leaves it.
  writeFileSync(join(home, 'audit.jsonl'), '');
  writeFileSync(join(home, 'audit.pending'), JSON.stringify({ pending: { at: record.at, client: 'migrate', op: 'ids', ids: [added.id], head: start } }));
  await append(home, read(vault, path), [{ kind: 'log', text: '- 2026-12-12 Next (source: chat)' }], { client: 'cli' });
  const lines = readFileSync(join(home, 'audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(lines[0]).toEqual(record);
  expect(lines[1]).toMatchObject({ client: 'cli', op: 'append' });
  expect(existsSync(join(home, 'audit.pending'))).toBe(false);
});

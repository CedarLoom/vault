import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { writeNotes } from '../src/gateway.ts';
import { redact } from '../src/git.ts';
import { type Addition, append, ConflictError, read, type VaultEvent } from '../src/index.ts';
import { brain } from './shipped.ts';

// A scratch config folder, vault, bare remote and second clone per test, with a git identity and config of their own.
let dir: string;
let vault: string;
let home: string;
let remote: string;
let other: string;
const path = 'projects/billing.md';
const plain = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n';
const log: Addition = { kind: 'log', text: '- 2026-12-12 Sent the invoices (source: chat)' };

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}
const profile = (name: string) => writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, profile: name }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shared-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  remote = join(dir, 'remote.git');
  other = join(dir, 'other');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(vault, path), plain);
  writeFileSync(join(vault, 'other.md'), 'other\n');
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(vault, 'init', '-q', '-b', 'main');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'start');
  git(vault, 'remote', 'add', 'origin', remote);
  git(vault, 'push', '-q', '-u', 'origin', 'main');
  git(dir, 'clone', '-q', remote, other);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

// A commit of `text` to `file` in the second clone, pushed to the remote.
function theirs(file: string, text: string) {
  git(other, 'pull', '-q', '--no-rebase');
  writeFileSync(join(other, file), text);
  git(other, 'commit', '-q', '-am', `their ${file}`);
  git(other, 'push', '-q');
}
async function write() {
  const events: VaultEvent[] = [];
  const [added] = await append(brain, home, read(vault, path), [log], { client: 'cli', onEvent: (event) => events.push(event) });
  return { id: added!.id, events };
}

test('shared batch pulls and pushes: their commit is merged first, the batch commit reaches the remote; a personal or team batch stays local', async () => {
  profile('shared');
  theirs('other.md', 'their other\n');
  const { id, events } = await write();
  expect(readFileSync(join(vault, 'other.md'), 'utf8')).toBe('their other\n');
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cli: append ${id} to projects/billing.md`);
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'HEAD'));
  expect(git(remote, 'show', `main:${path}`)).toBe(`${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}`.trim());
  expect(events.map((event) => event.type)).toEqual(['item.added']);
  expect(git(vault, 'status', '--porcelain')).toBe('');

  theirs('other.md', 'their second\n');
  for (const [name, ahead] of [['personal', '1'], ['team', '2']] as const) {
    profile(name);
    await write();
    expect(readFileSync(join(vault, 'other.md'), 'utf8')).toBe('their other\n');
    expect(git(remote, 'rev-parse', 'main')).toBe(git(other, 'rev-parse', 'HEAD'));
    expect(git(vault, 'rev-list', '--count', 'origin/main..HEAD')).toBe(ahead);
  }
});

test('shared batch pulls and pushes a plan: their change to its note is merged first, and the plan line lands beside it', async () => {
  profile('shared');
  theirs(path, `# Billing\n\nTheir intro.\n${plain.slice('# Billing\n'.length)}`);
  await writeNotes(brain, home, vault, 'plan', [{ note: path, kind: 'append', additions: [log] }], { client: 'cli' });
  expect(git(remote, 'show', `main:${path}`)).toMatch(/^# Billing\n\nTheir intro\.\n\n## Log\n\n- 2026-12-01 Started \(source: chat\)\n- 2026-12-12 Sent the invoices \(source: chat\) \^l[0-9a-z]+$/);
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'HEAD'));
});

test('shared batch stops on a merge conflict: the merge is aborted, the conflicting file named and the line unwritten', async () => {
  profile('shared');
  theirs(path, plain.replace('Started', 'Begun'));
  writeFileSync(join(vault, path), plain.replace('Started', 'Opened'));
  await expect(write()).rejects.toThrow(new ConflictError(
    'projects/billing.md: merging the upstream branch conflicts in projects/billing.md; the merge was aborted and the batch wrote nothing: merge it by hand and run again',
  ));
  expect(readFileSync(join(vault, path), 'utf8')).toBe(plain.replace('Started', 'Opened'));
  expect(existsSync(join(vault, '.git/MERGE_HEAD'))).toBe(false);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe("cli: the user's edits to projects/billing.md, before append");
  expect(git(vault, 'status', '--porcelain')).toBe('');
  expect(git(remote, 'show', `main:${path}`)).toBe(plain.replace('Started', 'Begun').trim());
});

test('shared batch keeps its commit when the push fails and pushes it with the next batch', async () => {
  profile('shared');
  const hook = join(remote, 'hooks/pre-receive');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const first = await write();
  expect(first.events).toEqual([
    expect.objectContaining({ type: 'item.added' }),
    { type: 'sync.failed', step: 'push', reason: expect.stringMatching(/^git push failed: .*pre-receive hook declined/s), client: 'cli', at: expect.any(String) },
  ]);
  expect(git(vault, 'rev-list', '--count', 'origin/main..HEAD')).toBe('1');
  rmSync(hook);
  const second = await write();
  expect(second.events.map((event) => event.type)).toEqual(['item.added']);
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'HEAD'));
  expect(git(remote, 'rev-list', '--count', 'main')).toBe('3');
});

test('shared batch with an unreachable remote writes locally and reports the pull and the push without the URL credential', async () => {
  profile('shared');
  git(vault, 'remote', 'set-url', 'origin', 'https://someone:s3cret-token@127.0.0.1:1/vault.git');
  const { id, events } = await write();
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cli: append ${id} to projects/billing.md`);
  expect(events.map((event) => event.type === 'sync.failed' && event.step)).toEqual([false, 'pull', 'push']);
  expect(JSON.stringify(events)).not.toContain('s3cret-token');
  expect(JSON.stringify(events)).toContain('127.0.0.1:1');
});

test('shared batch stops on a merge that would overwrite an ignored note: the note keeps its text and the batch writes nothing', async () => {
  profile('shared');
  writeFileSync(join(vault, '.git/info/exclude'), 'private.md\n');
  writeFileSync(join(vault, 'private.md'), 'mine\n');
  writeFileSync(join(other, 'private.md'), 'theirs\n');
  git(other, 'add', 'private.md');
  theirs('other.md', 'their other\n');
  await expect(write()).rejects.toThrow(/^git merge failed in .*private\.md/s);
  expect(readFileSync(join(vault, 'private.md'), 'utf8')).toBe('mine\n');
  expect(readFileSync(join(vault, path), 'utf8')).toBe(plain);
  expect(existsSync(join(vault, '.git/MERGE_HEAD'))).toBe(false);
});

test('shared batch stops on a merge that runs past the timeout: the merge is aborted and the batch writes nothing', async () => {
  profile('shared');
  theirs(path, plain.replace('Started', 'Begun'));
  writeFileSync(join(vault, path), plain.replace('Started', 'Opened'));
  // A git whose merge leaves its conflict in progress, then hangs.
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor a; do [ "$a" = merge ] && [ "$*" != "\${*%@\\{upstream\\}}" ] && { ${real} "$@"; exec sleep 5; }; done\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  await expect(append(brain, home, read(vault, path), [log], { client: 'cli', gitTimeout: 2000 })).rejects.toThrow(/git merge timed out after 2 s/);
  expect(existsSync(join(vault, '.git/MERGE_HEAD'))).toBe(false);
  expect(readFileSync(join(vault, path), 'utf8')).toBe(plain.replace('Started', 'Opened'));
});

test('shared batch checks the merged folders again: a person folder their commit made a link takes no write', async () => {
  profile('shared');
  mkdirSync(join(other, 'elsewhere'));
  writeFileSync(join(other, 'elsewhere/x.md'), 'x\n');
  symlinkSync('elsewhere', join(other, 'people'));
  git(other, 'add', 'elsewhere', 'people');
  theirs('other.md', 'their other\n');
  await expect(write()).rejects.toThrow('the people folder people/ of the vault is a symbolic link: make it a folder');
  expect(readFileSync(join(vault, path), 'utf8')).toBe(plain);
});

test('shared batch reports a git error without the credential of a remote URL, on one line without control characters', () => {
  expect(redact("fatal: unable to access 'https://someone:s3cret@example.com/v.git/': refused; ssh://git@host/x"))
    .toBe("fatal: unable to access 'https://example.com/v.git/': refused; ssh://host/x");
  expect(redact('https://alice@corp.example:s3cret@example.com/v.git and https://u:p@ss@host/v'))
    .toBe('https://example.com/v.git and https://host/v');
  expect(redact('remote: \x1b[2Jdenied\r\nremote: \x07again')).toBe('remote: ?[2Jdenied remote: ?again');
  expect(redact('x'.repeat(2000))).toHaveLength(1000);
  expect(redact(`${'a'.repeat(300_000)}${' '.repeat(300_000)}`)).toHaveLength(1000);
});

test('shared batch refuses a line the merged rules.md refuses, and writes nothing', async () => {
  profile('shared');
  writeFileSync(join(other, 'rules.md'), '# Rules\n\n## Money\n\nSkip: invoices\n');
  git(other, 'add', 'rules.md');
  theirs('other.md', 'their other\n');
  await expect(write()).rejects.toThrow(new ConflictError('projects/billing.md: the merged rules.md refuses a line of the batch, which wrote nothing: run it again'));
  expect(readFileSync(join(vault, path), 'utf8')).toBe(plain);
});

test('shared batch leaves a new note out of the commit when the merged .gitignore ignores it, and still writes it', async () => {
  profile('shared');
  writeFileSync(join(other, '.gitignore'), 'projects/new.md\n');
  git(other, 'add', '.gitignore');
  theirs('other.md', 'their other\n');
  await writeNotes(brain, home, vault, 'plan', [{ note: 'projects/new.md', kind: 'create', text: '# New\n' }], { client: 'cli' });
  expect(readFileSync(join(vault, 'projects/new.md'), 'utf8')).toBe('# New\n');
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'HEAD'));
  expect(git(vault, 'ls-files', 'projects/new.md')).toBe('');
});

test('shared batch pushes the branch the remote does not have yet, as after a clone of an empty repository', async () => {
  profile('shared');
  const empty = join(dir, 'empty.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', empty);
  git(vault, 'remote', 'set-url', 'origin', empty);
  git(vault, 'update-ref', '-d', 'refs/remotes/origin/main');
  const { events } = await write();
  expect(events.map((event) => event.type)).toEqual(['item.added']);
  expect(git(empty, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'HEAD'));
});

test('shared batch merges diverged branches under a git config of fast-forward only, squash or no commit', async () => {
  profile('shared');
  git(vault, 'config', 'merge.ff', 'only');
  git(vault, 'config', 'branch.main.mergeoptions', '--squash --no-commit');
  git(vault, 'config', 'submodule.recurse', 'true');
  git(vault, 'config', 'merge.autoStash', 'true');
  theirs('other.md', 'their other\n');
  writeFileSync(join(vault, path), `${plain}- mine\n`);
  await write();
  expect(readFileSync(join(vault, 'other.md'), 'utf8')).toBe('their other\n');
  expect(existsSync(join(vault, '.git/MERGE_HEAD'))).toBe(false);
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'HEAD'));
});

test('shared batch whose commit fails pushes nothing, not even the user\'s edits before it', async () => {
  profile('shared');
  const start = git(remote, 'rev-parse', 'main');
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  // A git whose batch commit, the one commit with --allow-empty, fails; the user's-edits commit before it lands.
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor a; do [ "$a" = --allow-empty ] && exit 1; done\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  writeFileSync(join(vault, path), `${plain}- mine\n`);
  const events: VaultEvent[] = [];
  await expect(append(brain, home, read(vault, path), [log], { client: 'cli', onEvent: (event) => events.push(event) }))
    .rejects.toThrow(/were written but not committed/);
  expect(events.map((event) => event.type)).toEqual(['item.added']);
  expect(git(remote, 'rev-parse', 'main')).toBe(start);
});

test('shared batch stops on a merge over an uncommitted edit, also with git config merge.autoStash, and the edit stays', async () => {
  profile('shared');
  git(vault, 'config', 'merge.autoStash', 'true');
  theirs('other.md', 'their other\n');
  writeFileSync(join(vault, 'other.md'), 'my other\n');
  await expect(write()).rejects.toThrow(/^git merge failed in .*other\.md/s);
  expect(readFileSync(join(vault, 'other.md'), 'utf8')).toBe('my other\n');
  expect(readFileSync(join(vault, path), 'utf8')).toBe(plain);
  expect(git(vault, 'stash', 'list')).toBe('');
});

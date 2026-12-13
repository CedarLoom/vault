import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Addition, append, read, type VaultEvent } from '../src/index.ts';

// A test sets `fault.writeSync` to stand in for the gateway's writeSync, `real` being node's, and `fault.openSync` to
// run before each openSync.
type WriteSync = (fd: number, buffer: Uint8Array, offset?: number, length?: number) => number;
type Fault = (real: WriteSync, ...args: Parameters<WriteSync>) => number;
const fault = vi.hoisted(() => ({
  writeSync: undefined as Fault | undefined, openSync: undefined as ((path: unknown) => void) | undefined,
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const real = fs.writeSync as WriteSync;
  return {
    ...fs,
    writeSync: (...args: Parameters<WriteSync>) => (fault.writeSync ? fault.writeSync(real, ...args) : real(...args)),
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      fault.openSync?.(args[0]);
      return fs.openSync(...args);
    },
  };
});

// A scratch config folder and vault per test, and a git identity and config of their own: never the real ones.
let dir: string;
let vault: string;
let home: string;
let note: string;
const path = 'projects/billing.md';
const plain = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n';
const log: Addition = { kind: 'log', text: '- 2026-12-12 Sent the invoices (source: chat)' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'audit-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  mkdirSync(home);
  note = join(vault, path);
  writeFileSync(note, plain);
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
});
afterEach(() => {
  fault.writeSync = undefined;
  fault.openSync = undefined;
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}
// The vault as a repository whose one commit holds the note and `other.md`.
function repository() {
  git(vault, 'init', '-q', '-b', 'main');
  writeFileSync(join(vault, 'other.md'), 'other\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'start');
  return git(vault, 'rev-parse', 'HEAD').trim();
}
const auditLines = () => readFileSync(join(home, 'audit.jsonl'), 'utf8').split('\n');
async function write(client = 'cli') {
  const events: VaultEvent[] = [];
  const [added] = await append(home, read(vault, path), [log], { client, onEvent: (event) => events.push(event) });
  return { id: added.id, events };
}

test('one batch gives one audit line without note text, one commit naming the client and one item.added', async () => {
  const start = repository();
  const { id, events } = await write();
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const lines = auditLines();
  expect(lines).toHaveLength(2);
  expect(lines[1]).toBe('');
  const entry = JSON.parse(lines[0]);
  expect(entry).toEqual({ at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), client: 'cli', op: 'append', ids: [id], commit: head });
  expect(git(vault, 'rev-parse', 'HEAD^').trim()).toBe(start);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cli: add ${id} to projects/billing.md\n`);
  expect(git(vault, 'show', 'HEAD:projects/billing.md')).toBe(`${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}\n`);
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}\n`);
  expect(git(vault, 'status', '--porcelain')).toBe('');
  expect(events).toEqual([{ type: 'item.added', id, kind: 'log', note: path, client: 'cli', at: entry.at }]);
});

test('a note whose name has decomposed accents gets its commit', async () => {
  const name = 'projects/Jose\u0301.md';
  writeFileSync(join(vault, name), plain);
  repository();
  const [added] = await append(home, read(vault, name), [log], { client: 'cli' });
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [added.id], commit: git(vault, 'rev-parse', 'HEAD').trim() });
  expect(git(vault, 'status', '--porcelain')).toBe('');
});

test('the commit runs inside the lock and holds only batch files; staged changes stay staged', async () => {
  const start = repository();
  writeFileSync(join(vault, 'other.md'), 'other, staged\n');
  git(vault, 'add', 'other.md');
  writeFileSync(join(vault, 'other.md'), 'other, staged and edited\n');
  writeFileSync(join(vault, 'new.md'), 'new\n');
  // Records whether the vault lock exists when the branch moves.
  const hook = join(vault, '.git', 'hooks', 'reference-transaction');
  const seen = join(dir, 'seen');
  writeFileSync(hook, `#!/bin/sh\n[ "$1" = prepared ] || exit 0\nif [ -e ${JSON.stringify(join(home, 'vault.lock'))} ]; ` +
    `then echo locked; else echo unlocked; fi >> ${JSON.stringify(seen)}\n`);
  chmodSync(hook, 0o755);
  const status = git(vault, 'status', '--porcelain');
  const staged = git(vault, 'diff', '--cached');
  expect(status).toBe('MM other.md\n?? new.md\n');
  await write();
  expect(readFileSync(seen, 'utf8')).toBe('locked\n');
  expect(git(vault, 'rev-parse', 'HEAD^').trim()).toBe(start);
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD')).toBe('projects/billing.md\n');
  expect(git(vault, 'status', '--porcelain')).toBe(status);
  expect(git(vault, 'diff', '--cached')).toBe(staged);
  expect(readFileSync(join(vault, 'other.md'), 'utf8')).toBe('other, staged and edited\n');
});

test.each<[string, () => void, string, string]>([
  ['an unstaged edit', () => writeFileSync(note, `${plain}- user line\n`), 'note-not-clean', ' M'],
  ...['--assume-unchanged', '--skip-worktree'].map((flag): [string, () => void, string, string] => [`an edit under ${flag}`, () => {
    git(vault, 'update-index', flag, path);
    writeFileSync(note, `${plain}- user line\n`);
  }, 'note-not-clean', '']),
  ['a staged edit', () => {
    writeFileSync(note, `${plain}- user line\n`);
    git(vault, 'add', path);
  }, 'note-not-clean', 'MM'],
  ['an untracked note', () => {
    git(vault, 'rm', '-q', '--cached', path);
    git(vault, 'commit', '-q', '-m', 'untrack');
  }, 'note-not-clean', '??'],
  ['a detached head', () => git(vault, 'checkout', '-q', '--detach'), 'detached-head', ' M'],
])('no commit for a note with %s: the write lands and the audit line says why', async (_, change, reason, status) => {
  repository();
  change();
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const { id, events } = await write();
  expect(readFileSync(note, 'utf8')).toMatch(new RegExp(`\\(source: chat\\) \\^${id}\\n$`));
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
  expect(git(vault, 'status', '--porcelain', '--untracked-files=all')).toBe(status && `${status} projects/billing.md\n`);
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [id], commit: null, uncommitted: reason });
  expect(events).toHaveLength(1);
});

test('no repository: the write lands, nothing runs git init and a repository above the vault stays as it was', async () => {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', 'vault');
  git(dir, 'commit', '-q', '-m', 'outer');
  const outer = git(dir, 'rev-parse', 'HEAD').trim();
  const { id, events } = await write();
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}\n`);
  expect(existsSync(join(vault, '.git'))).toBe(false);
  expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(outer);
  expect(git(dir, 'diff', '--cached', '--name-only')).toBe('');
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [id], commit: null, uncommitted: 'no-repository' });
  expect(events).toHaveLength(1);
});

test('a failed commit keeps the write and its audit line and names the written ids', async () => {
  const start = repository();
  writeFileSync(join(vault, '.git', 'index.lock'), '');
  const events: VaultEvent[] = [];
  await expect(append(home, read(vault, path), [log], { client: 'cli', onEvent: (event) => events.push(event) }))
    .rejects.toThrow(/^projects\/billing\.md: l[0-9a-z]{6} were written but not committed: the git index is locked: .*index\.lock exists$/);
  const entry = JSON.parse(auditLines()[0]);
  expect(entry).toMatchObject({ commit: null, uncommitted: 'commit-failed' });
  expect(readFileSync(note, 'utf8')).toContain(` ^${entry.ids[0]}\n`);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(events.map((event) => event.id)).toEqual(entry.ids);
});

test('audit mode: audit.jsonl in the config folder has mode 0600', async () => {
  repository();
  const files = git(vault, 'ls-files', '--others', '--ignored', '--exclude-standard', '--cached');
  await write();
  await write('mcp');
  expect(statSync(join(home, 'audit.jsonl')).mode & 0o777).toBe(0o600);
  expect(auditLines().slice(0, 2).map((line) => JSON.parse(line).client)).toEqual(['cli', 'mcp']);
  expect(git(vault, 'ls-files', '--others', '--ignored', '--exclude-standard', '--cached')).toBe(files);
});

test('audit mode: an audit.jsonl readable by others becomes 0600 and keeps its lines', async () => {
  writeFileSync(join(home, 'audit.jsonl'), '{"old":true}\n', { mode: 0o644 });
  chmodSync(join(home, 'audit.jsonl'), 0o644);
  await write();
  expect(statSync(join(home, 'audit.jsonl')).mode & 0o777).toBe(0o600);
  expect(auditLines()[0]).toBe('{"old":true}');
  expect(auditLines()).toHaveLength(3);
});

test('no commit for a note in a submodule: the write lands and the audit line says why', async () => {
  repository();
  const sub = join(vault, 'sub');
  mkdirSync(sub);
  git(sub, 'init', '-q', '-b', 'main');
  writeFileSync(join(sub, 'n.md'), plain);
  git(sub, 'add', '.');
  git(sub, 'commit', '-q', '-m', 'sub');
  git(vault, '-c', 'advice.addEmbeddedRepo=false', 'add', 'sub');
  git(vault, 'commit', '-q', '-m', 'add sub');
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const [added] = await append(home, read(vault, 'sub/n.md'), [log], { client: 'cli' });
  expect(readFileSync(join(sub, 'n.md'), 'utf8')).toContain(` ^${added.id}\n`);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [added.id], commit: null, uncommitted: 'note-not-clean' });
});

test('a branch that moved before the commit leaves the user\'s index as it was', async () => {
  const start = repository();
  const hook = join(vault, '.git', 'hooks', 'reference-transaction');
  writeFileSync(hook, '#!/bin/sh\n[ "$1" = prepared ] && exit 1\nexit 0\n');
  chmodSync(hook, 0o755);
  await expect(write()).rejects.toThrow(/were written but not committed: git update-ref failed/);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(git(vault, 'status', '--porcelain')).toBe(' M projects/billing.md\n');
  expect(JSON.parse(auditLines()[0])).toMatchObject({ commit: null, uncommitted: 'commit-failed' });
});

test('no other git command changes the user\'s index while the branch moves', async () => {
  const start = repository();
  // At the branch move, stages a user edit to other.md, then rejects the move.
  const hook = join(vault, '.git', 'hooks', 'reference-transaction');
  const seen = join(dir, 'seen');
  writeFileSync(hook, '#!/bin/sh\n[ "$1" = prepared ] || exit 0\necho edit >> other.md\n' +
    `if git add other.md 2>/dev/null; then echo staged; else echo held; fi >> ${JSON.stringify(seen)}\nexit 1\n`);
  chmodSync(hook, 0o755);
  await expect(write()).rejects.toThrow(/were written but not committed: git update-ref failed/);
  expect(readFileSync(seen, 'utf8')).toBe('held\n');
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(git(vault, 'diff', '--cached')).toBe('');
  expect(existsSync(join(vault, '.git', 'index.lock'))).toBe(false);
});

test('a staged file edited in the second of its staging keeps its unstaged edit', async () => {
  repository();
  // Git compares only the size and the whole seconds of the mtime, as on a file system without finer times.
  git(vault, 'config', 'core.checkStat', 'minimal');
  const other = join(vault, 'other.md');
  const then = new Date(Math.floor(Date.now() / 1000) * 1000 - 10_000);
  writeFileSync(other, 'staged\n');
  utimesSync(other, then, then);
  git(vault, 'add', 'other.md');
  utimesSync(join(vault, '.git', 'index'), then, then);
  // Same size and second as staged: only the index's own time tells git to read the file again.
  writeFileSync(other, 'edited\n');
  utimesSync(other, then, then);
  await write();
  expect(git(vault, 'status', '--porcelain', '--', 'other.md')).toBe('MM other.md\n');
});

test('an index that cannot take the batch after the branch moved: the audit line keeps the commit', async () => {
  repository();
  // After the branch moved, the index becomes a folder, so the new index cannot replace it.
  const hook = join(vault, '.git', 'hooks', 'reference-transaction');
  writeFileSync(hook, '#!/bin/sh\n[ "$1" = committed ] || exit 0\nrm .git/index && mkdir -p .git/index/x\n');
  chmodSync(hook, 0o755);
  const events: VaultEvent[] = [];
  const error = await append(home, read(vault, path), [log], { client: 'cli', onEvent: (event) => events.push(event) })
    .catch((error: Error) => error);
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  expect((error as Error).message).toMatch(new RegExp(`^projects/billing\\.md: ${events[0].id} were written but not staged: ` +
    `${head} holds the batch, but the git index kept projects/billing\\.md without it: `));
  expect(JSON.parse(auditLines()[0])).toEqual({ at: events[0].at, client: 'cli', op: 'append', ids: [events[0].id], commit: head });
  expect(existsSync(join(vault, '.git', 'index.lock'))).toBe(false);
});

test('a note staged before the git index lock keeps its staged entry, and the batch gets no commit', async () => {
  const start = repository();
  writeFileSync(join(dir, 'user.md'), `${plain}user\n`);
  const staged = git(vault, 'hash-object', '-w', join(dir, 'user.md')).trim();
  fault.openSync = (file) => {
    if (String(file).endsWith('index.lock')) {
      fault.openSync = undefined;
      git(vault, 'update-index', '--cacheinfo', `100644,${staged},${path}`);
    }
  };
  await expect(write()).rejects.toThrow(/were written but not committed: projects\/billing\.md was staged while the batch/);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(git(vault, 'ls-files', '-s', '--', path)).toBe(`100644 ${staged} 0\t${path}\n`);
  expect(existsSync(join(vault, '.git', 'index.lock'))).toBe(false);
  expect(JSON.parse(auditLines()[0])).toMatchObject({ commit: null, uncommitted: 'commit-failed' });
});

test('a listener that changes the additions still gets one event per line with its kind', async () => {
  repository();
  const task: Addition = { kind: 'task', text: '- [ ] Send the reminders (source: chat)' };
  const additions = [log, task];
  const kinds: string[] = [];
  const added = await append(home, read(vault, path), additions, {
    client: 'cli',
    onEvent: (event) => {
      kinds.push(event.kind);
      additions.shift();
    },
  });
  expect(kinds).toEqual(['log', 'task']);
  expect(added).toHaveLength(2);
});

test('an audit.jsonl hard-linked to a vault file is refused before any write', async () => {
  const start = repository();
  const other = join(vault, 'other.md');
  chmodSync(other, 0o644);
  linkSync(other, join(home, 'audit.jsonl'));
  await expect(write()).rejects.toThrow(/audit\.jsonl is not a regular file with one link/);
  expect(readFileSync(other, 'utf8')).toBe('other\n');
  expect(statSync(other).mode & 0o777).toBe(0o644);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
});

test('an audit line that fails midway leaves no torn line, and the events and the error name the written ids', async () => {
  repository();
  writeFileSync(join(home, 'audit.jsonl'), '{"old":true}\n');
  // The log takes 10 bytes, then reports a full disk.
  let calls = 0;
  fault.writeSync = (real, fd, buffer, offset) => {
    if (calls++ === 0) return real(fd, buffer, offset, 10);
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  const events: VaultEvent[] = [];
  const error = await append(home, read(vault, path), [log], { client: 'cli', onEvent: (event) => events.push(event) })
    .catch((error: Error) => error);
  expect(events).toHaveLength(1);
  const { id } = events[0];
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  expect((error as Error).message).toBe(`projects/billing.md: ${id} were written but without its audit line ` +
    `{"at":"${events[0].at}","client":"cli","op":"append","ids":["${id}"],"commit":"${head}"}: ` +
    'ENOSPC: no space left on device, write');
  expect(readFileSync(join(home, 'audit.jsonl'), 'utf8')).toBe('{"old":true}\n');
  expect(readFileSync(note, 'utf8')).toContain(` ^${id}\n`);
});

test('a listener that throws still gets the audit failure to the caller', async () => {
  repository();
  fault.writeSync = () => {
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  const error = await append(home, read(vault, path), [log], {
    client: 'cli',
    onEvent: () => {
      throw new Error('listener broke');
    },
  }).catch((error: Error) => error);
  expect((error as Error).message).toMatch(
    /were written but without its audit line \{.*\}: ENOSPC: no space left on device, write; an event handler failed: listener broke$/);
});

test('a listener that throws null still gets the written ids and the audit failure to the caller', async () => {
  repository();
  fault.writeSync = () => {
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  const error = await append(home, read(vault, path), [log], {
    client: 'cli',
    onEvent: () => {
      throw null;
    },
  }).catch((error: Error) => error);
  expect((error as Error).message).toMatch(
    /^projects\/billing\.md: l[0-9a-z]{6} were written but without its audit line \{.*\}: ENOSPC: no space left on device, write; an event handler failed: null$/);
});

test('a FIFO at audit.jsonl refuses the batch at once, before any write', async () => {
  const start = repository();
  const fifo = join(home, 'audit.jsonl');
  expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
  await expect(write()).rejects.toThrow(/ENXIO/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
}, 5000);

test('an audit log it cannot write refuses the batch before any write', async () => {
  const start = repository();
  writeFileSync(join(home, 'audit.jsonl'), '', { mode: 0o400 });
  await expect(write()).rejects.toThrow(/EACCES/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(readFileSync(join(home, 'audit.jsonl'), 'utf8')).toBe('');
});

test('audit mode: a config folder inside the vault is refused before any write', async () => {
  const inside = join(vault, 'config');
  mkdirSync(inside);
  await expect(append(inside, read(vault, path), [log], { client: 'cli' })).rejects.toThrow(/lies inside the vault/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(readdirSync(inside)).toEqual([]);
});

test.each(['', 'CLI', '-cli', 'cli\nx', 'a'.repeat(65)])('refuses the client %j', async (client) => {
  await expect(append(home, read(vault, path), [log], { client })).rejects.toThrow(/a client is a name/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(readdirSync(home)).toEqual([]);
});

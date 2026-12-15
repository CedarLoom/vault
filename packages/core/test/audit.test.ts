import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync,
  symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type NoteWrite, writeNotes } from '../src/gateway.ts';
import { type Addition, append, previewSupersede, previewTick, read, supersedeDecision, tickTask, type VaultEvent } from '../src/index.ts';

// A test sets `fault.writeSync` or `fault.renameSync` to stand in for the gateway's, `real` being node's, and
// `fault.openSync` to run before each openSync.
type WriteSync = (fd: number, buffer: Uint8Array, offset?: number, length?: number) => number;
type Fault = (real: WriteSync, ...args: Parameters<WriteSync>) => number;
type RenameSync = (from: string, to: string) => void;
const fault = vi.hoisted(() => ({
  writeSync: undefined as Fault | undefined,
  renameSync: undefined as ((real: RenameSync, from: string, to: string) => void) | undefined,
  openSync: undefined as ((path: unknown) => void) | undefined,
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const real = fs.writeSync as WriteSync;
  const rename = fs.renameSync as RenameSync;
  return {
    ...fs,
    writeSync: (...args: Parameters<WriteSync>) => (fault.writeSync ? fault.writeSync(real, ...args) : real(...args)),
    renameSync: (from: string, to: string) => (fault.renameSync ? fault.renameSync(rename, from, to) : rename(from, to)),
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
  fault.renameSync = undefined;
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
  expect(readdirSync(home)).toEqual(['audit.jsonl']);
});

test('a note whose name has decomposed accents gets its commit', async () => {
  const name = 'projects/Jose\u0301.md';
  writeFileSync(join(vault, name), plain);
  repository();
  const [added] = await append(home, read(vault, name), [log], { client: 'cli' });
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [added.id], commit: git(vault, 'rev-parse', 'HEAD').trim() });
  expect(git(vault, 'status', '--porcelain')).toBe('');
});

const added = (id: string) => `${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}\n`;
const subjects = () => git(vault, 'log', '--format=%s').trim().split('\n');

test('commits a dirty note: the user\'s edits, then the agent\'s line, and a revert takes back only the agent\'s', async () => {
  const start = repository();
  writeFileSync(note, `${plain}- user line\n`);
  const { id } = await write();
  expect(subjects()).toEqual([`cli: add ${id} to projects/billing.md`, 'cli: the user\'s edits to projects/billing.md, before append', 'start']);
  expect(git(vault, 'diff', start, 'HEAD^', '--', path)).toContain('\n+- user line\n');
  expect(git(vault, 'show', '--format=', 'HEAD', '--', path).split('\n').filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line)))
    .toEqual([`+- 2026-12-12 Sent the invoices (source: chat) ^${id}`]);
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [id], commit: git(vault, 'rev-parse', 'HEAD').trim() });
  git(vault, 'revert', '--no-edit', 'HEAD');
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- user line\n`);
});

test('commits an untracked note as the user wrote it first, so a revert keeps the file', async () => {
  repository();
  git(vault, 'rm', '-q', '--cached', path);
  git(vault, 'commit', '-q', '-m', 'untrack');
  const { id } = await write();
  expect(git(vault, 'show', 'HEAD^:projects/billing.md')).toBe(plain);
  expect(git(vault, 'show', 'HEAD:projects/billing.md')).toBe(added(id));
  git(vault, 'revert', '--no-edit', 'HEAD');
  expect(readFileSync(note, 'utf8')).toBe(plain);
});

test('a staged edit of the note goes into the user\'s commit with its unstaged edit', async () => {
  repository();
  writeFileSync(note, `${plain}- staged line\n`);
  git(vault, 'add', path);
  writeFileSync(note, `${plain}- staged line\n- unstaged line\n`);
  await write();
  expect(git(vault, 'show', 'HEAD^:projects/billing.md')).toBe(`${plain}- staged line\n- unstaged line\n`);
  expect(git(vault, 'status', '--porcelain')).toBe('');
});

test('the commits hold only the batch\'s note; staged and untracked files elsewhere stay as they were', async () => {
  const start = repository();
  writeFileSync(join(vault, 'other.md'), 'other, staged\n');
  git(vault, 'add', 'other.md');
  writeFileSync(join(vault, 'other.md'), 'other, staged and edited\n');
  writeFileSync(join(vault, 'new.md'), 'new\n');
  const status = git(vault, 'status', '--porcelain');
  const staged = git(vault, 'diff', '--cached');
  expect(status).toBe('MM other.md\n?? new.md\n');
  await write();
  expect(git(vault, 'rev-parse', 'HEAD^').trim()).toBe(start);
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD')).toBe('projects/billing.md\n');
  expect(git(vault, 'status', '--porcelain')).toBe(status);
  expect(git(vault, 'diff', '--cached')).toBe(staged);
  expect(readFileSync(join(vault, 'other.md'), 'utf8')).toBe('other, staged and edited\n');
});

test.each<[string, () => void, string]>([
  ...['--assume-unchanged', '--skip-worktree'].map((flag): [string, () => void, string] => [`a note under ${flag}`, () => {
    git(vault, 'update-index', flag, path);
  }, 'skip-worktree']),
  ['a note readable only by the user', () => chmodSync(note, 0o600), 'private'],
  ['a note the index holds under another case', () => {
    const blob = git(vault, 'hash-object', '-w', note).trim();
    git(vault, 'update-index', '--add', '--cacheinfo', `100644,${blob},projects/BILLING.md`);
  }, 'case-variant'],
  ['a detached head', () => git(vault, 'checkout', '-q', '--detach'), 'detached-head'],
  ['no identity', () => {
    for (const name of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) vi.stubEnv(name, undefined);
    writeFileSync(join(dir, 'gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  }, 'no-identity'],
])('commit leaves out, repository states: no commit for %s, the write lands, git changes nothing and the audit line says why', async (_, change, reason) => {
  repository();
  change();
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const index = readFileSync(join(vault, '.git', 'index'));
  const { id, events } = await write();
  expect(readFileSync(note, 'utf8')).toBe(added(id));
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
  expect(readFileSync(join(vault, '.git', 'index'))).toEqual(index);
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [id], commit: null, uncommitted: reason });
  expect(events).toHaveLength(1);
});

test('repository states: no commit during a merge with a conflict, which stays unmerged', async () => {
  repository();
  git(vault, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(vault, 'other.md'), 'side\n');
  git(vault, 'commit', '-q', '-am', 'side');
  git(vault, 'checkout', '-q', 'main');
  writeFileSync(join(vault, 'other.md'), 'main\n');
  git(vault, 'commit', '-q', '-am', 'main');
  expect(spawnSync('git', ['merge', '-q', 'side'], { cwd: vault }).status).toBe(1);
  const { id } = await write();
  expect(git(vault, 'status', '--porcelain', '--', 'other.md')).toBe('UU other.md\n');
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [id], commit: null, uncommitted: 'repository-busy' });
});

test('repository states: no commit during a stopped rebase, which keeps its state', async () => {
  repository();
  git(vault, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(vault, 'other.md'), 'side\n');
  git(vault, 'commit', '-q', '-am', 'side');
  expect(spawnSync('git', ['rebase', '-q', '--exec', 'false', 'HEAD^'], { cwd: vault }).status).toBe(1);
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const { id } = await write();
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [id], commit: null, uncommitted: 'repository-busy' });
});

test('an unborn branch gets an empty start commit, then the batch\'s commits; a staged file stays staged and out', async () => {
  git(vault, 'init', '-q', '-b', 'main');
  writeFileSync(join(vault, 'staged.md'), 'staged\n');
  git(vault, 'add', 'staged.md');
  const { id } = await write();
  expect(subjects()).toEqual([`cli: add ${id} to projects/billing.md`, 'cli: the user\'s edits to projects/billing.md, before append', 'cli: start the history']);
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD~2')).toBe('');
  expect(git(vault, 'show', 'HEAD:projects/billing.md')).toBe(added(id));
  expect(git(vault, 'status', '--porcelain')).toBe('A  staged.md\n');
});

test('vault hooks: none runs, and the subject stays as written', async () => {
  repository();
  const seen = join(dir, 'seen');
  for (const name of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-index-change']) {
    writeFileSync(join(vault, '.git', 'hooks', name), `#!/bin/sh\necho ${name} >> ${JSON.stringify(seen)}\n[ -n "$1" ] && echo HOOKED > "$1"\nexit 0\n`);
    chmodSync(join(vault, '.git', 'hooks', name), 0o755);
  }
  const { id } = await write();
  expect(existsSync(seen)).toBe(false);
  expect(subjects()[0]).toBe(`cli: add ${id} to projects/billing.md`);
});

test('commit leaves out an ignored note of a batch of two: the commit and its subject hold only the other note', async () => {
  repository();
  writeFileSync(join(vault, '.gitignore'), 'projects/jane-doe.md\n');
  writeFileSync(join(vault, 'projects/jane-doe.md'), plain);
  git(vault, 'add', '.gitignore');
  git(vault, 'commit', '-q', '-m', 'ignore');
  const writes: NoteWrite[] = ['projects/jane-doe.md', path].map((at) => ({ note: at, kind: 'append', additions: [log] }));
  await writeNotes(home, vault, 'plan', writes, { client: 'cli' });
  expect(git(vault, 'show', '--name-only', '--format=%s', 'HEAD').trim().split('\n')).toEqual([expect.stringMatching(/^cli: plan .* projects\/billing\.md$/), '', path]);
  expect(git(vault, 'log', '--format=%s')).not.toContain('jane-doe');
  // Only the ignored note: no commit, and the reason.
  await writeNotes(home, vault, 'plan', [{ note: 'projects/jane-doe.md', kind: 'append', additions: [{ kind: 'log', text: '- 2026-12-13 Paid (source: chat)' }] }], { client: 'cli' });
  expect(JSON.parse(auditLines()[1])).toMatchObject({ commit: null, uncommitted: 'ignored' });
});

test('commit leaves out a note in a nested repository, and neither repository changes', async () => {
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
  const [entry] = await append(home, read(vault, 'sub/n.md'), [log], { client: 'cli' });
  expect(readFileSync(join(sub, 'n.md'), 'utf8')).toContain(` ^${entry.id}\n`);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
  expect(JSON.parse(auditLines()[0])).toMatchObject({ ids: [entry.id], commit: null, uncommitted: 'nested-repository' });
});

test('a failed commit keeps the write and its audit line and names the written ids', async () => {
  const start = repository();
  writeFileSync(join(vault, '.git', 'index.lock'), '');
  const events: VaultEvent[] = [];
  await expect(append(home, read(vault, path), [log], { client: 'cli', onEvent: (event) => events.push(event) }))
    .rejects.toThrow(/^projects\/billing\.md: l[0-9a-z]{6} were written but not committed: git add failed in .*index\.lock/s);
  const entry = JSON.parse(auditLines()[0]);
  expect(entry).toMatchObject({ commit: null, uncommitted: 'commit-failed' });
  expect(readFileSync(note, 'utf8')).toContain(` ^${entry.ids[0]}\n`);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(events.map((event) => event.id)).toEqual(entry.ids);
});

test('a failed commit of the user\'s edits writes nothing', async () => {
  const start = repository();
  writeFileSync(note, `${plain}- user line\n`);
  writeFileSync(join(vault, '.git', 'index.lock'), '');
  await expect(write()).rejects.toThrow(/git add failed in .*index\.lock/s);
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- user line\n`);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(existsSync(join(home, 'audit.pending'))).toBe(false);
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

// The log takes 10 bytes, then reports a full disk.
function fullDisk() {
  let calls = 0;
  fault.writeSync = (real, fd, buffer, offset) => {
    if (calls++ === 0) return real(fd, buffer, offset, 10);
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
}
const journal = () => join(home, 'audit.pending');
const readJournal = () => JSON.parse(readFileSync(journal(), 'utf8'));

test('journal on failed append: no torn line, the journal keeps the full record, the error names the ids', async () => {
  repository();
  writeFileSync(join(home, 'audit.jsonl'), '{"old":true}\n');
  fullDisk();
  const events: VaultEvent[] = [];
  const error = await append(home, read(vault, path), [log], { client: 'cli', onEvent: (event) => events.push(event) })
    .catch((error: Error) => error);
  expect(events).toHaveLength(1);
  const { id, at } = events[0];
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const record = `{"at":"${at}","client":"cli","op":"append","ids":["${id}"],"commit":"${head}"}`;
  expect((error as Error).message).toBe(`projects/billing.md: ${id} were written but without its audit line ${record}, ` +
    `which ${journal()} keeps for the next write: ENOSPC: no space left on device, write`);
  expect(readFileSync(join(home, 'audit.jsonl'), 'utf8')).toBe('{"old":true}\n');
  expect(readFileSync(journal(), 'utf8')).toBe(`{"record":${record}}\n`);
  expect(statSync(journal()).mode & 0o777).toBe(0o600);
  expect(readFileSync(note, 'utf8')).toContain(` ^${id}\n`);
});

test('journal recovery: the next write appends the kept record before its own and removes the journal', async () => {
  repository();
  fullDisk();
  const first = await append(home, read(vault, path), [log], { client: 'cli' }).catch(() => readJournal().record);
  fault.writeSync = undefined;
  const { id } = await write('mcp');
  const lines = auditLines();
  expect(lines).toHaveLength(3);
  expect(JSON.parse(lines[0])).toEqual(first);
  expect(JSON.parse(lines[1])).toMatchObject({ client: 'mcp', ids: [id] });
  expect(existsSync(journal())).toBe(false);
});

test('journal recovery waits for the lock: a held lock leaves the journal and the log as they were', async () => {
  const kept = '{"record":{"at":"2026-12-12T09:00:00.000Z","client":"cli","op":"append","ids":["l000001"],"commit":null,"uncommitted":"no-repository"}}\n';
  writeFileSync(journal(), kept);
  writeFileSync(join(home, 'vault.lock'), `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  await expect(append(home, read(vault, path), [log], { client: 'cli', wait: 50 })).rejects.toThrow(/is held by process/);
  expect(readFileSync(journal(), 'utf8')).toBe(kept);
  expect(existsSync(join(home, 'audit.jsonl'))).toBe(false);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  rmSync(join(home, 'vault.lock'));
  await write();
  expect(JSON.parse(auditLines()[0]).ids).toEqual(['l000001']);
});

test('journal recovery: a record already in the log is not appended again, and a torn line stays on its own', async () => {
  const record = '{"at":"2026-12-12T09:00:00.000Z","client":"cli","op":"append","ids":["l000001"],"commit":null,"uncommitted":"no-repository"}';
  writeFileSync(journal(), `{"record":${record}}\n`);
  writeFileSync(join(home, 'audit.jsonl'), `${record}\n{"at":"2026-12-12T09:0`);
  const { id } = await write();
  const lines = auditLines();
  expect(lines.slice(0, 2)).toEqual([record, '{"at":"2026-12-12T09:0']);
  expect(JSON.parse(lines[2])).toMatchObject({ ids: [id], uncommitted: 'no-repository' });
  expect(lines).toHaveLength(4);
  expect(existsSync(journal())).toBe(false);
});

test('journal recovery: a torn copy of the kept record does not count as logged', async () => {
  const record = '{"at":"2026-12-12T09:00:00.000Z","client":"cli","op":"append","ids":["l000001"],"commit":null,"uncommitted":"no-repository"}';
  writeFileSync(journal(), `{"record":${record}}\n`);
  writeFileSync(join(home, 'audit.jsonl'), record.slice(0, 80));
  await write();
  expect(auditLines().slice(0, 2)).toEqual([record.slice(0, 80), record]);
});

test('journal recovery: the kept record without its newline gets only the newline, not a second copy', async () => {
  const record = '{"at":"2026-12-12T09:00:00.000Z","client":"cli","op":"append","ids":["l000001"],"commit":null,"uncommitted":"no-repository"}';
  writeFileSync(journal(), `{"record":${record}}\n`);
  writeFileSync(join(home, 'audit.jsonl'), `{"old":true}\n${record}`);
  const { id } = await write();
  const lines = auditLines();
  expect(lines.slice(0, 2)).toEqual(['{"old":true}', record]);
  expect(JSON.parse(lines[2])).toMatchObject({ ids: [id], uncommitted: 'no-repository' });
  expect(lines).toHaveLength(4);
  expect(existsSync(journal())).toBe(false);
});

test('journal unknown commit: a pending batch is matched to its commit by the subject', async () => {
  const start = repository();
  writeFileSync(note, `${plain}- 2026-12-12 Earlier (source: chat) ^l000001\n`);
  git(vault, 'commit', '-q', '-am', 'cli: add l000001 to projects/billing.md');
  const sha = git(vault, 'rev-parse', 'HEAD').trim();
  writeFileSync(journal(), JSON.stringify({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], head: start } }));
  await write();
  expect(JSON.parse(auditLines()[0])).toEqual({ at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], commit: sha });
  expect(existsSync(journal())).toBe(false);
});

test.each<[string, string | null, Record<string, string>]>([
  ['a commit that never happened', 'commit-failed', {}],
  ['a batch without a commit', 'no-repository', { uncommitted: 'no-repository' }],
])('journal unknown commit: %s whose block id is in a note is logged without a commit', async (_, reason, extra) => {
  const start = extra.uncommitted ? null : repository();
  writeFileSync(note, `${plain}- 2026-12-12 Earlier (source: chat) ^l000001\n`);
  writeFileSync(journal(), JSON.stringify({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], head: start, ...extra } }));
  await append(home, read(vault, path), [log], { client: 'cli' }).catch(() => {});
  expect(JSON.parse(auditLines()[0])).toEqual({ at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], commit: null, uncommitted: reason });
  expect(existsSync(journal())).toBe(false);
});

test('journal unknown commit: a batch found neither in a commit nor in a note is reported and kept, and the write refused', async () => {
  const start = repository();
  const pending = JSON.stringify({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], head: start } });
  writeFileSync(journal(), pending);
  await expect(write()).rejects.toThrow(`the audit journal ${journal()} holds a batch whose note write is unknown: ` +
    `{"at":"2026-12-12T09:00:00.000Z","client":"cli","op":"append","ids":["l000001"],"head":"${start}"}. No commit after ` +
    'its head and no note holds its block ids. If a note held them, append its record with "commit" set to the commit ' +
    'that holds them, or to null, to audit.jsonl; then remove the journal');
  expect(readFileSync(journal(), 'utf8')).toBe(pending);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(readFileSync(join(home, 'audit.jsonl'), 'utf8')).toBe('');
});

test.each<[string, () => void]>([
  ['not a journal', () => writeFileSync(join(home, 'audit.pending'), '{"pending":{"ids":["l000001"],"path":"people/sam.md"}}')],
  ['a record with note text for its time', () => writeFileSync(join(home, 'audit.pending'), JSON.stringify({
    record: { at: 'Sam is ill', client: 'cli', op: 'append', ids: ['l000001'], commit: null, uncommitted: 'no-repository' },
  }))],
  ['a symbolic link', () => symlinkSync(join(dir, 'elsewhere'), join(home, 'audit.pending'))],
  ['a second hard link', () => linkSync(join(dir, 'elsewhere'), join(home, 'audit.pending'))],
])('journal recovery: a journal that is %s refuses the write and stays, and the error holds none of it', async (_, make) => {
  writeFileSync(join(dir, 'elsewhere'), JSON.stringify({
    record: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], commit: null, uncommitted: 'no-repository' },
  }));
  make();
  const error = await write().catch((error: Error) => error);
  expect((error as Error).message).toMatch(/^the audit journal .*audit\.pending (is not a journal|cannot be read)/);
  expect((error as Error).message).not.toMatch(/sam|Sam|l000001/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(lstatSync(journal())).toBeTruthy();
  expect(existsSync(join(home, 'audit.jsonl')) ? readFileSync(join(home, 'audit.jsonl'), 'utf8') : '').toBe('');
});

test('journal unknown commit: a batch whose block id is in an inbox note is logged without a commit', async () => {
  mkdirSync(join(vault, 'inbox'));
  writeFileSync(join(vault, 'inbox', 'today.md'), '- 2026-12-12 Earlier (source: chat) ^l000001\n');
  writeFileSync(journal(), JSON.stringify({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], head: null, uncommitted: 'no-repository' } }));
  await write();
  expect(JSON.parse(auditLines()[0])).toEqual({ at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], commit: null, uncommitted: 'no-repository' });
  expect(existsSync(journal())).toBe(false);
});

test('journal unknown commit: a head git cannot walk is reported with the journal, unless the log holds the batch', async () => {
  repository();
  const record = '{"at":"2026-12-12T09:00:00.000Z","client":"cli","op":"append","ids":["l000001"],"commit":null,"uncommitted":"commit-failed"}';
  const pending = JSON.stringify({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'append', ids: ['l000001'], head: 'a'.repeat(40) } });
  writeFileSync(journal(), pending);
  await expect(write()).rejects.toThrow(new RegExp(`^the audit journal ${journal()} cannot be completed: git log failed`));
  expect(readFileSync(journal(), 'utf8')).toBe(pending);
  writeFileSync(join(home, 'audit.jsonl'), `${record}\n`);
  await write();
  expect(auditLines()[0]).toBe(record);
  expect(auditLines()).toHaveLength(3);
  expect(existsSync(journal())).toBe(false);
});

test('journal recovery: a recovered append that fails refuses the write and keeps the journal', async () => {
  const kept = '{"record":{"at":"2026-12-12T09:00:00.000Z","client":"cli","op":"append","ids":["l000001"],"commit":null,"uncommitted":"no-repository"}}\n';
  writeFileSync(journal(), kept);
  fullDisk();
  await expect(write()).rejects.toThrow(/ENOSPC/);
  expect(readFileSync(journal(), 'utf8')).toBe(kept);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(readFileSync(join(home, 'audit.jsonl'), 'utf8')).toBe('');
});

test('journal: the pending record is on disk before the note write, and a failed note write removes it', async () => {
  const start = repository();
  let seen;
  fault.renameSync = (real, from, to) => {
    if (String(to) !== note) return real(from, to);
    seen = readJournal();
    throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
  };
  await expect(write()).rejects.toThrow(/EIO/);
  expect(seen).toEqual({ pending: { at: expect.stringMatching(/Z$/), client: 'cli', op: 'append', ids: [expect.stringMatching(/^l[0-9a-z]{6}$/)], head: start } });
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(readdirSync(home).sort()).toEqual(['audit.jsonl']);
});

test('a journal whose config folder sync fails after its rename is removed, and the next write goes through', async () => {
  const start = repository();
  fault.openSync = (file) => {
    if (file !== home) return;
    fault.openSync = undefined;
    throw Object.assign(new Error('EIO: i/o error, open'), { code: 'EIO' });
  };
  await expect(write()).rejects.toThrow(/^EIO: i\/o error, open$/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(readdirSync(home).sort()).toEqual(['audit.jsonl']);
  const { id } = await write();
  expect(auditLines().map((line) => line && JSON.parse(line).ids)).toEqual([[id], '']);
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
    /were written but without its audit line \{.*\}, which .*audit\.pending keeps for the next write: ENOSPC: no space left on device, write; an event handler failed: listener broke$/);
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
    /^projects\/billing\.md: l[0-9a-z]{6} were written but without its audit line \{.*\}, which .*audit\.pending keeps for the next write: ENOSPC: no space left on device, write; an event handler failed: null$/);
});

test('a FIFO at audit.jsonl refuses the batch at once, before any write', async () => {
  const start = repository();
  const fifo = join(home, 'audit.jsonl');
  expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
  await expect(write()).rejects.toThrow(/audit\.jsonl is not a regular file with one link$/);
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

// A task the core wrote, open and ticked on 2026-12-14.
const task = '- [ ] Send the invoices (source: chat) ^t000001\n';
const tickedTask = '- [x] Send the invoices [completion:: 2026-12-14] (source: chat) ^t000001\n';
async function tickIt() {
  const { token } = previewTick(home, vault, 't000001', '2026-12-14');
  return tickTask(home, vault, 't000001', token, { client: 'cli' });
}

test('tick: one audit line with its id, one commit that changes only the line, and no token left', async () => {
  writeFileSync(note, `${plain}\n## Tasks\n\n${task}`);
  const start = repository();
  await tickIt();
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const entry = JSON.parse(auditLines()[0]);
  expect(entry).toEqual({ at: entry.at, client: 'cli', op: 'tick', ids: ['t000001'], commit: head });
  expect(git(vault, 'rev-parse', 'HEAD^').trim()).toBe(start);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe('cli: tick t000001 in projects/billing.md\n');
  expect(git(vault, 'show', 'HEAD:projects/billing.md')).toBe(`${plain}\n## Tasks\n\n${tickedTask}`);
  expect(git(vault, 'status', '--porcelain')).toBe('');
  expect(readdirSync(home).sort()).toEqual(['audit.jsonl', 'tokens']);
  expect(readdirSync(join(home, 'tokens'))).toEqual([]);
});

const pendingTick = (extra: object) => ({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'tick', ids: ['t000001'], ...extra } });

test('journal: a pending tick whose bytes the note holds is logged without a commit, though its id stood there before', async () => {
  const text = `${plain}\n## Tasks\n\n${tickedTask}- [ ] Next (source: chat) ^t000002\n`;
  writeFileSync(note, text);
  const hash = createHash('sha256').update(`${path}\0${text}`).digest('hex');
  writeFileSync(journal(), JSON.stringify(pendingTick({ head: null, uncommitted: 'no-repository', written: hash })));
  const { token } = previewTick(home, vault, 't000002', '2026-12-14');
  await tickTask(home, vault, 't000002', token, { client: 'cli' });
  expect(JSON.parse(auditLines()[0])).toEqual({ at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'tick', ids: ['t000001'], commit: null, uncommitted: 'no-repository' });
  expect(JSON.parse(auditLines()[1])).toMatchObject({ op: 'tick', ids: ['t000002'] });
  expect(existsSync(journal())).toBe(false);
});

test('journal: a pending tick whose write is unknown refuses the next write, though a note holds its id', async () => {
  writeFileSync(note, `${plain}\n## Tasks\n\n${task}`);
  writeFileSync(journal(), JSON.stringify(pendingTick({ head: null, uncommitted: 'no-repository', written: '0'.repeat(64) })));
  await expect(tickIt()).rejects.toThrow('note write is unknown');
  expect(readFileSync(note, 'utf8')).toBe(`${plain}\n## Tasks\n\n${task}`);
});

test('journal: a pending tick takes its commit by the subject, also when the log holds an earlier tick of its id', async () => {
  writeFileSync(note, `${plain}\n## Tasks\n\n${task}`);
  const start = repository();
  writeFileSync(note, `${plain}\n## Tasks\n\n${tickedTask}`);
  git(vault, 'commit', '-q', '-am', 'cli: tick t000001 in projects/billing.md');
  const sha = git(vault, 'rev-parse', 'HEAD').trim();
  // An earlier tick of the same line, before the user un-ticked it.
  const earlier = { at: '2026-12-01T09:00:00.000Z', client: 'cli', op: 'tick', ids: ['t000001'], commit: null, uncommitted: 'no-repository' };
  writeFileSync(join(home, 'audit.jsonl'), `${JSON.stringify(earlier)}\n`);
  writeFileSync(journal(), JSON.stringify(pendingTick({ head: start, written: '0'.repeat(64) })));
  await write();
  expect(auditLines().slice(0, 2).map((line) => JSON.parse(line))).toEqual([
    earlier, { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'tick', ids: ['t000001'], commit: sha },
  ]);
  expect(existsSync(journal())).toBe(false);
});

// A decision the core wrote, and a supersede of it on 2026-12-14.
const decision = '- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001\n';
const keptDecision = '- 2026-12-01 Keep the old checkout [status:: superseded] (source: chat) ^d000001\n';
const successor = { date: '2026-12-14', text: 'Move to the new checkout', source: 'chat' };
async function supersedeIt() {
  const { token } = await previewSupersede(home, vault, 'd000001', successor, { client: 'cli' });
  return supersedeDecision(home, vault, 'd000001', token, successor, { client: 'cli' });
}
const pendingSupersede = (extra: object) =>
  ({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'supersede', ids: ['d000001', 'd000009'], ...extra } });

test('supersede: one audit line with the old id and the new one, one commit that changes only the note, and no token left', async () => {
  writeFileSync(note, `${plain}\n## Decisions\n\n${decision}`);
  const start = repository();
  const result = await supersedeIt();
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  expect(JSON.parse(auditLines()[0])).toEqual({ at: expect.any(String), client: 'cli', op: 'supersede', ids: ['d000001', result.id], commit: head });
  expect(git(vault, 'rev-parse', 'HEAD^').trim()).toBe(start);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cli: supersede d000001 by ${result.id} in projects/billing.md\n`);
  expect(git(vault, 'show', 'HEAD:projects/billing.md')).toBe(`${plain}\n## Decisions\n\n${keptDecision}${result.text}\n`);
  expect(git(vault, 'status', '--porcelain')).toBe('');
  expect(readdirSync(join(home, 'tokens'))).toEqual([]);
});

test('journal: a pending supersede whose bytes the note holds is logged without a commit', async () => {
  const text = `${plain}\n## Decisions\n\n${keptDecision}- 2026-12-14 Move [status:: accepted] [supersedes:: ^d000001] (source: chat) ^d000009\n${decision.replace(/d000001/g, 'd000002')}`;
  writeFileSync(note, text);
  const hash = createHash('sha256').update(`${path}\0${text}`).digest('hex');
  writeFileSync(journal(), JSON.stringify(pendingSupersede({ head: null, uncommitted: 'no-repository', written: hash })));
  await write();
  expect(JSON.parse(auditLines()[0])).toEqual({
    at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'supersede', ids: ['d000001', 'd000009'], commit: null, uncommitted: 'no-repository',
  });
  expect(JSON.parse(auditLines()[1])).toMatchObject({ op: 'append' });
  expect(existsSync(journal())).toBe(false);
});

test('journal: a pending supersede whose write is unknown refuses the next write and stays', async () => {
  writeFileSync(note, `${plain}\n## Decisions\n\n${decision}`);
  writeFileSync(journal(), JSON.stringify(pendingSupersede({ head: null, uncommitted: 'no-repository', written: '0'.repeat(64) })));
  await expect(supersedeIt()).rejects.toThrow('note write is unknown');
  expect(readFileSync(note, 'utf8')).toBe(`${plain}\n## Decisions\n\n${decision}`);
  expect(existsSync(journal())).toBe(true);
});

test('journal: a pending supersede takes its commit by its subject', async () => {
  writeFileSync(note, `${plain}\n## Decisions\n\n${decision}`);
  const start = repository();
  writeFileSync(note, `${plain}\n## Decisions\n\n${keptDecision}`);
  git(vault, 'commit', '-q', '-am', 'cli: supersede d000001 by d000009 in projects/billing.md');
  const sha = git(vault, 'rev-parse', 'HEAD').trim();
  writeFileSync(journal(), JSON.stringify(pendingSupersede({ head: start, written: '0'.repeat(64) })));
  await write();
  expect(JSON.parse(auditLines()[0])).toEqual({ at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'supersede', ids: ['d000001', 'd000009'], commit: sha });
  expect(existsSync(journal())).toBe(false);
});

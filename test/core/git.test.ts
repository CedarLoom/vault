import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { commitMoves, moveFile, type NoteWrite, writeNotes } from '../../src/core/gateway.ts';
import {
  type Addition, append, read, RuleError, startRepository, supersedeDecision, uncommitted,
} from '../../src/core/index.ts';
import { brain, withSchema } from './shipped.ts';

// A test sets `fault.renameSync` to stand in for the gateway's, `real` being node's.
type RenameSync = (from: string, to: string) => void;
const fault = vi.hoisted(() => ({ renameSync: undefined as ((real: RenameSync, from: string, to: string) => void) | undefined }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const rename = fs.renameSync as RenameSync;
  return { ...fs, renameSync: (from: string, to: string) => (fault.renameSync ? fault.renameSync(rename, from, to) : rename(from, to)) };
});
// A test sets `spawned.timeouts` to record the `timeout` option of every git spawn.
const spawned = vi.hoisted(() => ({ timeouts: undefined as unknown[] | undefined }));
vi.mock('node:child_process', async (original) => {
  const cp = await original<typeof import('node:child_process')>();
  const spawnSync = (...args: Parameters<typeof cp.spawnSync>) => {
    if (args[0] === 'git') spawned.timeouts?.push((args[2] as { timeout?: number } | undefined)?.timeout);
    return cp.spawnSync(...args);
  };
  return { ...cp, spawnSync };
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
  dir = mkdtempSync(join(tmpdir(), 'git-'));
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
  fault.renameSync = undefined;
  spawned.timeouts = undefined;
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
async function write(client = 'cli') {
  const [added] = await append(brain, home, read(vault, path), [log], { client });
  return { id: added.id };
}

test('one batch gives one commit naming the client, the op and the id, and nothing in the config folder', async () => {
  const start = repository();
  const { id } = await write();
  expect(git(vault, 'rev-parse', 'HEAD^').trim()).toBe(start);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cli: append ${id} to projects/billing.md\n`);
  expect(git(vault, 'show', 'HEAD:projects/billing.md')).toBe(`${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}\n`);
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}\n`);
  expect(git(vault, 'status', '--porcelain')).toBe('');
  expect(readdirSync(home)).toEqual([]);
});

// A2: every batch's commit subject starts with `<client>: <op>`, so the vault's git log records it.
test('commit names the op: an append and a plan, and the config folder stays empty', async () => {
  repository();
  const [line] = await append(brain, home, read(vault, path), [log], { client: 'test' });
  await writeNotes(brain, home, vault, 'plan', [{ note: path, kind: 'append', additions: [{ kind: 'log', text: '- 2026-12-13 Paid (source: chat)' }] }], { client: 'test' });
  const [plan, appended] = subjects();
  expect(appended).toBe(`test: append ${line.id} to projects/billing.md`);
  expect(plan).toMatch(/^test: plan l[0-9a-z]{6} in projects\/billing\.md$/);
  expect(readdirSync(home)).toEqual([]);
});

test('move commits: a run\'s archive moves get one empty commit with their count that names no file', async () => {
  repository();
  mkdirSync(join(vault, 'inbox/web'), { recursive: true });
  writeFileSync(join(vault, 'inbox/web/b.txt'), 'raw');
  writeFileSync(join(vault, 'inbox/a.txt'), 'raw too');
  writeFileSync(join(vault, 'staged.md'), 'mine\n');
  git(vault, 'add', 'staged.md');
  const options = { client: 'test' };
  const head = git(vault, 'rev-parse', 'HEAD');
  for (const from of ['inbox/a.txt', 'inbox/web/b.txt']) await moveFile(brain, home, vault, { from, date: '2026-12-15' }, options);
  // The moves themselves make no commit.
  expect(git(vault, 'rev-parse', 'HEAD')).toBe(head);
  await commitMoves(home, vault, 2, '2026-12-15', options);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe('test: move 2 inbox files to archive/2026-12-15\n');
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD')).toBe('');
  // No move, or a dry run, no commit.
  await commitMoves(home, vault, 0, '2026-12-15', options);
  await commitMoves(home, vault, 1, '2026-12-15', { ...options, dryRun: true });
  expect(subjects()).toHaveLength(2);
  // The user's staged file stays staged and out of it, and the raw files stay out of git.
  expect(git(vault, 'diff', '--cached', '--name-only')).toBe('staged.md\n');
  expect(git(vault, 'ls-files', 'inbox', 'archive')).toBe('');
  // A git lock held by another client: the commit fails and says so; the files stay moved.
  writeFileSync(join(vault, '.git/index.lock'), '');
  await expect(commitMoves(home, vault, 1, '2026-12-15', options)).rejects.toThrow(/^1 inbox file moved but not committed: git commit failed/);
});

test('a note whose name has decomposed accents gets its commit', async () => {
  const name = 'projects/Jose\u0301.md';
  writeFileSync(join(vault, name), plain);
  repository();
  const [added] = await append(brain, home, read(vault, name), [log], { client: 'cli' });
  expect(git(vault, 'log', '-1', '--format=%s')).toMatch(new RegExp(`^cli: append ${added.id} to projects/Jos`));
  expect(git(vault, 'status', '--porcelain')).toBe('');
});

const added = (id: string) => `${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}\n`;
const subjects = () => git(vault, 'log', '--format=%s').trim().split('\n');

test('commits a dirty note: the user\'s edits, then the agent\'s line, and a revert takes back only the agent\'s', async () => {
  const start = repository();
  writeFileSync(note, `${plain}- user line\n`);
  const { id } = await write();
  expect(subjects()).toEqual([`cli: append ${id} to projects/billing.md`, 'cli: the user\'s edits to projects/billing.md, before append', 'start']);
  expect(git(vault, 'diff', start, 'HEAD^', '--', path)).toContain('\n+- user line\n');
  expect(git(vault, 'show', '--format=', 'HEAD', '--', path).split('\n').filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line)))
    .toEqual([`+- 2026-12-12 Sent the invoices (source: chat) ^${id}`]);
  git(vault, 'revert', '--no-edit', 'HEAD');
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- user line\n`);
});

test('user edits screened: a batch into a note whose uncommitted user line breaks a rule writes nothing and names the note and the rule', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  const start = repository();
  const dirty = `${plain}- user line on #payroll\n`;
  writeFileSync(note, dirty);
  const refused = await write().catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(RuleError);
  expect([(refused as RuleError).rule, (refused as RuleError).message]).toEqual(['No payroll',
    'projects/billing.md: your own edits there refused by the rule "No payroll" in rules.md; the batch wrote nothing: fix them, or commit them yourself']);
  expect([git(vault, 'rev-parse', 'HEAD').trim(), readFileSync(note, 'utf8'), git(vault, 'status', '--porcelain', '--', path)])
    .toEqual([start, dirty, ' M projects/billing.md\n']);
  // A preview refuses as the write would.
  await expect(append(brain, home, read(vault, path), [log], { client: 'cli', dryRun: true })).rejects.toThrow(/your own edits there refused by the rule "No payroll"/);
  // A secret is never the user's to commit.
  writeFileSync(note, `${plain}- token ghp_${'a'.repeat(36)}\n`);
  await expect(write()).rejects.toThrow(
    'projects/billing.md: your own edits there refused: a line holds a likely GitHub token; the batch wrote nothing: remove each line with a likely secret or contact detail from projects/billing.md and run again');
  // Also when a rule's line comes first: the advice never waives a secret.
  writeFileSync(note, `${plain}- user line on #payroll\n- token ghp_${'a'.repeat(36)}\n`);
  await expect(write()).rejects.toThrow(/refused by the rule "No payroll" in rules.md; the batch wrote nothing: remove each line with a likely secret or contact detail from projects\/billing.md and run again$/);
});

test('user edits screened on an unborn branch: a refused batch leaves no commit', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  git(vault, 'init', '-q', '-b', 'main');
  writeFileSync(note, `${plain}- user line on #payroll\n`);
  await expect(write()).rejects.toBeInstanceOf(RuleError);
  expect(spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: vault }).status).toBe(1);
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

test.each<[string, () => void]>([
  ...['--assume-unchanged', '--skip-worktree'].map((flag): [string, () => void] => [`a note under ${flag}`, () => {
    git(vault, 'update-index', flag, path);
  }]),
  ['a note readable only by the user', () => chmodSync(note, 0o600)],
  ['a note the index holds under another case', () => {
    const blob = git(vault, 'hash-object', '-w', note).trim();
    git(vault, 'update-index', '--add', '--cacheinfo', `100644,${blob},projects/BILLING.md`);
  }],
  ['a detached head', () => git(vault, 'checkout', '-q', '--detach')],
  ['no identity', () => {
    for (const name of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) vi.stubEnv(name, undefined);
    writeFileSync(join(dir, 'gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  }],
])('commit leaves out, repository states: no commit for %s, the write lands, and git and the config folder change nothing', async (_, change) => {
  repository();
  change();
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const index = readFileSync(join(vault, '.git', 'index'));
  const { id } = await write();
  expect(readFileSync(note, 'utf8')).toBe(added(id));
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
  expect(readFileSync(join(vault, '.git', 'index'))).toEqual(index);
  expect(readdirSync(home)).toEqual([]);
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
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const { id } = await write();
  expect(readFileSync(note, 'utf8')).toBe(added(id));
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
  expect(git(vault, 'status', '--porcelain', '--', 'other.md')).toBe('UU other.md\n');
});

test('repository states: no commit during a stopped rebase, which keeps its state', async () => {
  repository();
  git(vault, 'checkout', '-q', '-b', 'side');
  writeFileSync(join(vault, 'other.md'), 'side\n');
  git(vault, 'commit', '-q', '-am', 'side');
  expect(spawnSync('git', ['rebase', '-q', '--exec', 'false', 'HEAD^'], { cwd: vault }).status).toBe(1);
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  const { id } = await write();
  expect(readFileSync(note, 'utf8')).toBe(added(id));
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
});

test('an unborn branch gets an empty start commit, then the batch\'s commits; a staged file stays staged and out', async () => {
  git(vault, 'init', '-q', '-b', 'main');
  writeFileSync(join(vault, 'staged.md'), 'staged\n');
  git(vault, 'add', 'staged.md');
  const { id } = await write();
  expect(subjects()).toEqual([`cli: append ${id} to projects/billing.md`, 'cli: the user\'s edits to projects/billing.md, before append', 'cli: start the history']);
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
  expect(subjects()[0]).toBe(`cli: append ${id} to projects/billing.md`);
});

test('commit leaves out an ignored note of a batch of two: the commit and its subject hold only the other note', async () => {
  repository();
  writeFileSync(join(vault, '.gitignore'), 'projects/jane-doe.md\n');
  writeFileSync(join(vault, 'projects/jane-doe.md'), plain);
  git(vault, 'add', '.gitignore');
  git(vault, 'commit', '-q', '-m', 'ignore');
  const writes: NoteWrite[] = ['projects/jane-doe.md', path].map((at) => ({ note: at, kind: 'append', additions: [log] }));
  await writeNotes(brain, home, vault, 'plan', writes, { client: 'cli' });
  expect(git(vault, 'show', '--name-only', '--format=%s', 'HEAD').trim().split('\n')).toEqual([expect.stringMatching(/^cli: plan .* projects\/billing\.md$/), '', path]);
  expect(git(vault, 'log', '--format=%s')).not.toContain('jane-doe');
  // Only the ignored note: no commit.
  const head = git(vault, 'rev-parse', 'HEAD').trim();
  await writeNotes(brain, home, vault, 'plan', [{ note: 'projects/jane-doe.md', kind: 'append', additions: [{ kind: 'log', text: '- 2026-12-13 Paid (source: chat)' }] }], { client: 'cli' });
  expect(readFileSync(join(vault, 'projects/jane-doe.md'), 'utf8')).toContain('- 2026-12-13 Paid (source: chat) ^l');
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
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
  const [entry] = await append(brain, home, read(vault, 'sub/n.md'), [log], { client: 'cli' });
  expect(readFileSync(join(sub, 'n.md'), 'utf8')).toContain(` ^${entry.id}\n`);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(head);
});

test('a failed commit keeps the write and names the written ids', async () => {
  const start = repository();
  writeFileSync(join(vault, '.git', 'index.lock'), '');
  const error = await append(brain, home, read(vault, path), [log], { client: 'cli' }).catch((error: Error) => error);
  expect((error as Error).message).toMatch(/^projects\/billing\.md: l[0-9a-z]{6} were written but not committed: git add failed in .*index\.lock/s);
  const id = (error as Error).message.split(' ')[1];
  expect(readFileSync(note, 'utf8')).toBe(added(id));
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
});

test('a failed commit of the user\'s edits writes nothing', async () => {
  const start = repository();
  writeFileSync(note, `${plain}- user line\n`);
  writeFileSync(join(vault, '.git', 'index.lock'), '');
  await expect(write()).rejects.toThrow(/git add failed in .*index\.lock/s);
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- user line\n`);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(readdirSync(home)).toEqual([]);
});

test('no repository: the write lands, nothing runs git init and a repository above the vault stays as it was', async () => {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', 'vault');
  git(dir, 'commit', '-q', '-m', 'outer');
  const outer = git(dir, 'rev-parse', 'HEAD').trim();
  const { id } = await write();
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- 2026-12-12 Sent the invoices (source: chat) ^${id}\n`);
  expect(existsSync(join(vault, '.git'))).toBe(false);
  expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(outer);
  expect(git(dir, 'diff', '--cached', '--name-only')).toBe('');
  expect(readdirSync(home)).toEqual([]);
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

test('a failed note write leaves the note, the repository and the config folder as they were', async () => {
  const start = repository();
  fault.renameSync = (real, from, to) => {
    // The gateway renames onto the note's real path, which differs from `note` where the temporary folder is a link.
    if (String(to) !== realpathSync(note)) return real(from, to);
    throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
  };
  await expect(write()).rejects.toThrow(/EIO/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(readdirSync(home)).toEqual([]);
});

test('a config folder inside the vault is refused before any write', async () => {
  const inside = join(vault, 'config');
  mkdirSync(inside);
  await expect(append(brain, inside, read(vault, path), [log], { client: 'cli' })).rejects.toThrow(/lies inside the vault/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(readdirSync(inside)).toEqual([]);
});

test.each(['', 'CLI', '-cli', 'cli\nx', 'a'.repeat(65)])('refuses the client %j', async (client) => {
  await expect(append(brain, home, read(vault, path), [log], { client })).rejects.toThrow(/a client is a name/);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(readdirSync(home)).toEqual([]);
});

// A decision the core wrote, and a supersede of it on 2026-12-14.
const decision = '- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001\n';
const keptDecision = '- 2026-12-01 Keep the old checkout [status:: superseded] (source: chat) ^d000001\n';
const successor = { date: '2026-12-14', text: 'Move to the new checkout', source: 'chat' };
const supersedeIt = () => supersedeDecision(home, vault, 'd000001', successor, { client: 'cli' });

test('supersede: one commit that names the old id and the new one and changes only the note', async () => {
  writeFileSync(note, `${plain}\n## Decisions\n\n${decision}`);
  withSchema(vault);
  const start = repository();
  const result = await supersedeIt();
  expect(git(vault, 'rev-parse', 'HEAD^').trim()).toBe(start);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cli: supersede d000001 by ${result.id} in projects/billing.md\n`);
  expect(git(vault, 'show', 'HEAD:projects/billing.md')).toBe(`${plain}\n## Decisions\n\n${keptDecision}${result.text}\n`);
  expect(git(vault, 'status', '--porcelain')).toBe('');
  expect(readdirSync(home)).toEqual([]);
});

// The git calls the gateway makes, with the timeout each got.
async function timeouts(run: () => Promise<unknown>) {
  spawned.timeouts = [];
  await run();
  const found = [...new Set(spawned.timeouts)];
  spawned.timeouts = undefined;
  return found;
}

test('git timeout: every git call of a batch, a move commit and a repository start gets the timeout, 60 s by default', async () => {
  expect(await timeouts(() => startRepository(home, vault, [read(vault, path)], { client: 'cvault', gitTimeout: 1234 }))).toEqual([1234]);
  expect(await timeouts(() => commitMoves(home, vault, 1, '2026-12-15', { client: 'cvault', gitTimeout: 1234 }))).toEqual([1234]);
  expect(await timeouts(() => write())).toEqual([60000]);
  expect(subjects()).toHaveLength(3);
});

test('git timeout: every git call of a shared batch, its fetch, merge and push included, gets the timeout', async () => {
  repository();
  const remote = join(dir, 'remote.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(vault, 'remote', 'add', 'origin', remote);
  git(vault, 'push', '-q', '-u', 'origin', 'main');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, profile: 'shared' }));
  expect(await timeouts(() => append(brain, home, read(vault, path), [log], { client: 'cli', gitTimeout: 1234 }))).toEqual([1234]);
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'HEAD'));
});

test('git timeout: a git call before the write that runs too long writes nothing and frees the vault lock', async () => {
  const start = repository();
  git(vault, 'config', 'filter.slow.clean', 'sleep 10; cat');
  writeFileSync(join(vault, '.gitattributes'), `${path} filter=slow\n`);
  writeFileSync(note, `${plain}- user line\n`);
  await expect(append(brain, home, read(vault, path), [log], { client: 'cli', gitTimeout: 2000 }))
    .rejects.toThrow(/git add timed out after 2 s in \//);
  expect(readFileSync(note, 'utf8')).toBe(`${plain}- user line\n`);
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(existsSync(join(vault, '.git/index.lock'))).toBe(false);
  expect(readdirSync(home)).toEqual([]);
});

test('git timeout: a commit after the write that runs too long keeps the line, says not committed and frees the vault lock', async () => {
  const start = repository();
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor a; do [ "$a" = commit ] && exec sleep 10; done\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  const error = await append(brain, home, read(vault, path), [log], { client: 'cli', gitTimeout: 2000 }).catch((error: Error) => error);
  expect((error as Error).message)
    .toMatch(/^projects\/billing\.md: l[0-9a-z]{6} were written but not committed: git commit timed out after 2 s in \//);
  expect(readFileSync(note, 'utf8')).toBe(added((error as Error).message.split(' ')[1]));
  expect(git(vault, 'rev-parse', 'HEAD').trim()).toBe(start);
  expect(readdirSync(home)).toEqual([]);
});

test('uncommitted: reports untracked and changed notes in NFC, skips ignored files, leaves index and HEAD untouched, and handles clean and non-git vaults', () => {
  // Without a git repository (even when nested inside another repository), reports not checked.
  const outer = join(dir, 'outer');
  const nested = join(outer, 'vault');
  mkdirSync(nested, { recursive: true });
  git(outer, 'init', '-q');
  expect(uncommitted(vault)).toEqual({ ok: false, reason: 'not a git repository' });
  expect(uncommitted(nested)).toEqual({ ok: false, reason: 'not a git repository' });

  // Clean repository reports no uncommitted paths and uses the default 60 s git timeout.
  const start = repository();
  spawned.timeouts = [];
  expect(uncommitted(vault)).toEqual({ ok: true, paths: [] });
  expect(spawned.timeouts).toEqual([60000]);
  spawned.timeouts = undefined;

  // Modified tracked note, untracked note (with NFD Unicode name), staged rename and ignored file.
  writeFileSync(join(vault, '.gitignore'), 'ignored.md\n');
  git(vault, 'add', '.gitignore');
  git(vault, 'commit', '-q', '-m', 'add gitignore');
  writeFileSync(join(vault, 'projects/old.md'), '# Old\n');
  git(vault, 'add', 'projects/old.md');
  git(vault, 'commit', '-q', '-m', 'add old');

  writeFileSync(note, `${plain}- edited by hand\n`);
  writeFileSync(join(vault, 'projects/Cafe\u0301.md'), '# Cafe\n');
  writeFileSync(join(vault, 'ignored.md'), 'skip me\n');
  git(vault, 'mv', 'projects/old.md', 'projects/renamed.md');

  const headBefore = git(vault, 'rev-parse', 'HEAD');
  const statusBefore = git(vault, 'status', '--porcelain');
  const result = uncommitted(vault);
  expect(result).toEqual({
    ok: true,
    paths: ['projects/Caf\u00e9.md', 'projects/billing.md', 'projects/renamed.md'],
  });
  expect(git(vault, 'rev-parse', 'HEAD')).toBe(headBefore);
  expect(git(vault, 'status', '--porcelain')).toBe(statusBefore);
  expect(headBefore.trim()).not.toBe(start);
});

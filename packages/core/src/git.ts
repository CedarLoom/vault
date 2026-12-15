// The batch commit of the write gateway, into the vault's own git repository. Before a batch writes, the user's own
// state of each note it writes is committed, where it differs from HEAD; after the writes, the batch's change is a
// commit of its own. So `git revert` of the agent's commit undoes exactly its change. Each commit holds only the
// batch's notes and leaves the rest of the user's index as it was. A repository is started by `first`, which `sb init`
// and `sb migrate vault` run.
import { type SpawnSyncOptionsWithStringEncoding, spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// Why a batch, or a note of it, has no commit; `raw` for a move of an inbox file, as raw material stays out of git.
export const uncommittedReasons = [
  'no-repository', 'no-identity', 'detached-head', 'repository-busy', 'ignored', 'private', 'case-variant',
  'nested-repository', 'skip-worktree', 'commit-failed', 'raw',
] as const;
export type Uncommitted = (typeof uncommittedReasons)[number];
// The batch's commit to come: the head after the user's edits were committed, the paths the commits hold, and why the
// first left-out path stays out.
export type Base = { root: string; head: string; kept: string[]; left?: Uncommitted };

// Variables that point git at another repository, index or object store, as `git rev-parse --local-env-vars` lists
// them. A caller such as a git hook sets them; the vault's repository must not depend on them.
const local = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_OBJECT_DIRECTORY',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_INDEX_FILE', 'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_COMMON_DIR',
];

// The environment without them.
function scrubbed() {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
  for (const name of local) delete env[name];
  return env;
}

// Runs git in the vault `root`, never in a repository above it, and returns its exit status and output. Paths are
// literal pathspecs, except for a command that takes no pathspec magic (`literal: false`), such as check-ignore, which
// reads its paths as names.
function run(root: string, args: string[], { input, literal = true }: { input?: string; literal?: boolean } = {}) {
  const env = { ...scrubbed(), GIT_CEILING_DIRECTORIES: dirname(root) };
  const result = spawnSync('git', [...(literal ? ['--literal-pathspecs'] : []), '-C', root, ...args], {
    env, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  return result;
}

function git(root: string, args: string[], options?: Parameters<typeof run>[2]) {
  const result = run(root, args, options);
  const name = args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c');
  if (result.status !== 0) throw new Error(`git ${name} failed in ${root}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

// A commit of `paths` only, or, for `undefined`, of the index: no hook of the vault runs and nothing is signed, as a
// hook could rewrite the subject the recovery looks for or stop a commit after its notes landed, and the subject stays
// as written. Paths go as arguments, which git on macOS composes as it composes the names it stores.
function commitOnly(root: string, message: string, paths: string[] | undefined, allowEmpty = false) {
  git(root, [
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', 'commit', ...(paths ? ['--only'] : []),
    '--cleanup=verbatim', '-q', ...(allowEmpty ? ['--allow-empty'] : []), '-m', message, '--', ...(paths ?? []),
  ]);
}

// Stages the working-tree state of `paths`, removals included, a thousand at a time, within the argument limit, with
// no hook of the vault.
function add(root: string, paths: string[]) {
  for (let i = 0; i < paths.length; i += 1000) git(root, ['-c', 'core.hooksPath=/dev/null', 'add', '-A', '--', ...paths.slice(i, i + 1000)]);
}

// The NUL-separated entries of a git listing.
const entries = (out: string) => out.split('\0').filter((entry) => entry !== '');
const nfc = (path: string) => path.normalize('NFC');

// Why the batch gets no commit at all, or undefined: no repository, no identity to commit with, a merge, rebase or
// other operation in progress, whose state a commit would change (a stopped rebase also detaches HEAD), or a detached
// HEAD, whose commits vanish on the next checkout.
function stateOf(root: string): Uncommitted | undefined {
  if (!existsSync(join(root, '.git'))) return 'no-repository';
  if (['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].some((ident) => run(root, ['var', ident]).status !== 0)) return 'no-identity';
  const busy = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']
    .some((name) => existsSync(resolve(root, git(root, ['rev-parse', '--git-path', name]))));
  if (busy || git(root, ['ls-files', '-u', '-z']) !== '') return 'repository-busy';
  if (run(root, ['symbolic-ref', '-q', 'HEAD']).status !== 0) return 'detached-head';
  return undefined;
}

// Why the note at `path` stays out of the commits, or undefined. `index` maps the index's paths to their mode and tag,
// `head` holds HEAD's paths, both in NFC.
function leftOut(root: string, path: string, index: Map<string, { mode: string; tag: string }>, head: Set<string>): Uncommitted | undefined {
  const ignored = run(root, ['check-ignore', '-q', '--no-index', '--', path], { literal: false });
  if (ignored.status === 0) return 'ignored';
  if (ignored.status !== 1) throw new Error(`git check-ignore failed in ${root}: ${ignored.stderr.trim()}`);
  const file = lstatSync(join(root, path), { throwIfNoEntry: false });
  // Git stores its objects readable by others.
  if (file && (file.mode & 0o044) !== 0o044) return 'private';
  const name = nfc(path);
  const folded = name.toLowerCase();
  const variant = (paths: Iterable<string>) => [...paths].some((other) => other !== name && other.toLowerCase() === folded);
  if (variant(index.keys()) || variant(head)) return 'case-variant';
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join('/');
    if (existsSync(join(root, folder, '.git')) || index.get(nfc(folder))?.mode === '160000') return 'nested-repository';
  }
  const tag = index.get(name)?.tag;
  if (tag !== undefined && (tag === 'S' || tag !== tag.toUpperCase())) return 'skip-worktree';
  return undefined;
}

// Prepares the commits of a batch that writes `paths` of the vault `root`, its real path, or says why it gets none.
// Every check runs before git writes anything. The user's own state of each kept path that differs from HEAD (a
// change, an untracked file, a removal) is then committed as `<client>: the user's edits to <paths>, before <op>`, so
// the batch's own commit holds only its change; a forget makes no such commit, so the text it removes never enters
// the history in the batch that removes it. A branch without a commit first gets an empty one. Throws when such a
// commit fails: the batch then writes nothing. These commits stay when the batch's own write then fails: they hold
// only the user's state. Agent lines an earlier batch left without a commit, such as during a merge, go into the next
// user's-edits commit, so a revert of an agent commit never takes them back.
export function prepare(root: string, paths: string[], client: string, op: string): Base | { uncommitted: Uncommitted } {
  const state = stateOf(root);
  if (state) return { uncommitted: state };
  const born = run(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  if (born.status !== 0 && born.status !== 1) throw new Error(`git rev-parse failed in ${root}: ${born.stderr.trim()}`);
  const index = new Map<string, { mode: string; tag: string }>();
  for (const entry of entries(git(root, ['ls-files', '-s', '-z']))) {
    const [, mode, path] = /^(\d+) [0-9a-f]+ \d\t(.*)$/s.exec(entry)!;
    index.set(nfc(path), { mode, tag: 'H' });
  }
  for (const entry of entries(git(root, ['ls-files', '-v', '-z']))) {
    const known = index.get(nfc(entry.slice(2)));
    if (known) known.tag = entry[0];
  }
  const head = new Set(born.status === 0 ? entries(git(root, ['ls-tree', '-r', '-z', '--name-only', 'HEAD'])).map(nfc) : []);
  const kept: string[] = [];
  let left: Uncommitted | undefined;
  for (const path of paths) {
    const reason = leftOut(root, path, index, head);
    if (reason) left ??= reason;
    else kept.push(path);
  }
  // shortcut: a batch's paths go to status, diff and commit in one argument list; batches write tens of notes, so
  // chunk them when one grows near the argument limit.
  if (kept.length === 0) return { root, head: '', kept, ...(left && { left }) };
  if (born.status === 1) commitOnly(root, `${client}: start the history`, [], true);
  if (op !== 'forget') {
    const changed = entries(git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...kept]))
      .length > 0;
    if (changed) {
      add(root, kept.filter((path) => existsSync(join(root, path)) || index.has(nfc(path))));
      // A path only the index held is gone with the add; HEAD's and the working tree's remain.
      const mine = kept.filter((path) => existsSync(join(root, path)) || head.has(nfc(path)));
      const edited = mine.length > 0 ? entries(git(root, ['diff', '--cached', '--name-only', '-z', 'HEAD', '--', ...mine])) : [];
      if (edited.length > 0) commitOnly(root, `${client}: the user's edits to ${edited.join(', ')}, before ${op}`, mine);
    }
  }
  return { root, head: git(root, ['rev-parse', 'HEAD']), kept, ...(left && { left }) };
}

// Commits the working-tree state of the batch's kept paths with `message`, and returns the commit. Known limit: a
// user edit that lands between the batch's write and this commit goes into the commit, and a revert takes it back.
export function commit({ root, kept }: Base, message: string) {
  add(root, kept.filter((path) => existsSync(join(root, path)) || run(root, ['ls-files', '--error-unmatch', '--', path]).status === 0));
  const tracked = (path: string) => run(root, ['cat-file', '-e', `HEAD:${path}`], { literal: false }).status === 0;
  commitOnly(root, message, kept.filter((path) => existsSync(join(root, path)) || tracked(path)), true);
  return git(root, ['rev-parse', 'HEAD']);
}

// Starts a repository in the vault `root`, which must have none, and commits `paths` as its first commit: the commit
// holds those notes as they are on disk and nothing else. A file an ignore rule of the vault matches stays out; with
// no file left the commit holds none, so the branch never stays without a commit. `message` gives the commit message
// for the count of files it holds. Git's identity is checked before the repository starts, so a commit that cannot be
// made starts none. Returns the commit.
export function first(root: string, paths: string[], message: (count: number) => string) {
  if (existsSync(join(root, '.git'))) throw new Error(`${root} already has a git repository`);
  for (const ident of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) git(root, ['var', ident]);
  git(root, ['init', '-q']);
  const kept = paths.filter((path) => {
    const ignored = run(root, ['check-ignore', '-q', '--no-index', '--', path], { literal: false });
    if (ignored.status !== 0 && ignored.status !== 1) throw new Error(`git check-ignore failed in ${root}: ${ignored.stderr.trim()}`);
    return ignored.status === 1;
  });
  add(root, kept);
  // The new index holds only the kept notes.
  commitOnly(root, message(kept.length), undefined, true);
  return git(root, ['rev-parse', 'HEAD']);
}

// The commit after `head` on the current branch whose subject starts with `subject`, or undefined when there is none.
// Throws when git cannot walk from `head`, such as when the history no longer holds it.
export function findCommit(root: string, head: string, subject: string) {
  for (const line of git(root, ['log', '--format=%H %s', `${head}..HEAD`, '--']).split('\n')) {
    const space = line.indexOf(' ');
    if (space > 0 && line.slice(space + 1).startsWith(subject)) return line.slice(0, space);
  }
  return undefined;
}

// Whether `sb init` can start a repository in `folder`, or why not: git runs, the folder lies in no repository, found
// without the ceiling, unless `nested` (the user said yes to one there), and git has an identity to commit with. On
// macOS, /usr/bin/git without the developer tools opens an install dialog, so it is not run there.
export function gitStatus(folder: string, nested: boolean): { ok: true } | { ok: false; reason: string } {
  const options: SpawnSyncOptionsWithStringEncoding = { env: scrubbed(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  if (process.platform === 'darwin') {
    const path = spawnSync('/bin/sh', ['-c', 'command -v git'], options).stdout.trim();
    if (path === '/usr/bin/git' && spawnSync('/usr/bin/xcode-select', ['-p'], options).status !== 0) {
      return { ok: false, reason: 'git: not installed, run xcode-select --install' };
    }
  }
  const probe = spawnSync('git', ['--version'], options);
  if (probe.error || probe.status !== 0) return { ok: false, reason: 'git: not installed' };
  const top = spawnSync('git', ['-C', folder, 'rev-parse', '--show-toplevel'], options);
  if (top.status === 0 && !nested) return { ok: false, reason: `git: inside the repository ${top.stdout.trim()}` };
  if (['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].some((ident) => run(folder, ['var', ident]).status !== 0)) {
    return { ok: false, reason: 'git: no identity, set user.name and user.email' };
  }
  return { ok: true };
}

// The batch commit of the write gateway: commits the text it wrote to its notes, and the removal of the notes a forget
// deleted, and nothing else, into the vault's own git repository. It never changes another path of the user's index, and creates a repository only by `first`, which
// `sb migrate vault` runs after the user's yes.
import { spawnSync } from 'node:child_process';
import {
  closeSync, existsSync, fstatSync, futimesSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// Why a batch has no commit; `raw` for a move of an inbox file, as raw material stays out of git.
export const uncommittedReasons = ['no-repository', 'no-commit', 'detached-head', 'note-not-clean', 'commit-failed', 'private', 'raw'] as const;
export type Uncommitted = (typeof uncommittedReasons)[number];
// The branch moved to `sha`, but the user's index kept the note before the batch, so it stages the batch's removal.
export class IndexError extends Error {
  name = 'IndexError';
  sha: string;
  constructor(message: string, sha: string, options?: ErrorOptions) {
    super(message, options);
    this.sha = sha;
  }
}
// A note that can take the batch's commit: the branch head and the note's mode and blob in it, or for a new note no blob.
export type Base = { root: string; path: string; head: string; mode: string; blob: string | null };

// Variables that point git at another repository, index or object store, as `git rev-parse --local-env-vars` lists
// them. A caller such as a git hook sets them; the vault's repository must not depend on them.
const local = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_OBJECT_DIRECTORY',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_INDEX_FILE', 'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_COMMON_DIR',
];

// Runs git in the vault `root`, never in a repository above it, and returns its exit status and output. Paths are
// literal pathspecs, except for a command that takes no pathspec magic (`literal: false`), such as check-ignore, which
// reads its paths as names.
function run(root: string, args: string[], { input, index, literal = true }: { input?: string; index?: string; literal?: boolean } = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of local) delete env[name];
  Object.assign(env, { GIT_CEILING_DIRECTORIES: dirname(root), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' });
  if (index) env.GIT_INDEX_FILE = index;
  const result = spawnSync('git', [...(literal ? ['--literal-pathspecs'] : []), '-C', root, ...args], {
    env, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.error) throw result.error;
  return result;
}

function git(root: string, args: string[], options?: Parameters<typeof run>[2]) {
  const result = run(root, args, options);
  if (result.status !== 0) throw new Error(`git ${args[0]} failed in ${root}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

// The base of the note's commit, or why the batch gets none. `root` is the vault's real path, `path` the note's path
// in it and `text` the note as the gateway read it, or undefined for a note the batch creates. A note with changes that
// are not in HEAD, staged or not, gets no commit: the commit would carry them. So does a note that HEAD holds under
// another case or in a submodule. A new note gets one only where HEAD and the index hold nothing at its path and no
// ignore rule matches it: a commit would carry a file the user keeps out of the repository.
export function prepare(root: string, path: string, text: string | undefined): Base | { uncommitted: Uncommitted } {
  if (!existsSync(join(root, '.git'))) return { uncommitted: 'no-repository' };
  if (run(root, ['symbolic-ref', '-q', 'HEAD']).status !== 0) return { uncommitted: 'detached-head' };
  const resolved = run(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  if (resolved.status === 1) return { uncommitted: 'no-commit' };
  if (resolved.status !== 0) throw new Error(`git rev-parse failed in ${root}: ${resolved.stderr.trim()}`);
  const head = resolved.stdout.trim();
  // Nothing staged and nothing untracked or ignored at the note's path.
  if (git(root, ['status', '--porcelain=v1', '-z', '--ignored', '--untracked-files=all', '--', path]) !== '') {
    return { uncommitted: 'note-not-clean' };
  }
  const listed = run(root, ['ls-tree', '-z', head, '--', path]).stdout;
  if (text === undefined) {
    const ignored = run(root, ['check-ignore', '-q', '--no-index', '--', path], { literal: false });
    if (ignored.status === 0) return { uncommitted: 'note-not-clean' };
    if (ignored.status !== 1) throw new Error(`git check-ignore failed in ${root}: ${ignored.stderr.trim()}`);
    if (listed !== '' || git(root, ['ls-files', '-z', '--', path]) !== '') return { uncommitted: 'note-not-clean' };
    return { root, path, head, mode: '100644', blob: null };
  }
  const entry = /^(100644|100755) blob ([0-9a-f]+)\t([^\0]*)\0$/.exec(listed);
  // The text read, not the working tree as status sees it: status skips a note marked assume-unchanged or
  // skip-worktree. Git on macOS lists a name with decomposed accents composed, so names compare in NFC.
  if (!entry || entry[3].normalize('NFC') !== path.normalize('NFC') || git(root, ['hash-object', `--path=${path}`, '--stdin'], { input: text }) !== entry[2]) {
    return { uncommitted: 'note-not-clean' };
  }
  return { root, path, head, mode: entry[1], blob: entry[2] };
}

// Starts a repository in the vault `root`, which must have none, and commits `files`, each a note's path and text as
// read, as its first commit: the commit holds those paths and nothing else, and the index stages them as committed.
// A file an ignore rule of the vault matches stays out; with no file left the commit holds none, so the branch never
// stays without a commit. `message` gives the commit message for the count of files it holds. Git's identity is
// checked before the repository starts, so a commit that cannot be made starts none. Returns the commit.
export function first(root: string, files: { path: string; text: string; mode: string }[], message: (count: number) => string) {
  if (existsSync(join(root, '.git'))) throw new Error(`${root} already has a git repository`);
  for (const ident of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) git(root, ['var', ident]);
  git(root, ['init', '-q']);
  const kept = files.filter(({ path }) => {
    const ignored = run(root, ['check-ignore', '-q', '--no-index', '--', path], { literal: false });
    if (ignored.status !== 0 && ignored.status !== 1) throw new Error(`git check-ignore failed in ${root}: ${ignored.stderr.trim()}`);
    return ignored.status === 1;
  });
  const entries = kept.map(({ path, text, mode }) =>
    `${mode},${git(root, ['hash-object', '-w', `--path=${path}`, '--stdin'], { input: text })},${path}`);
  const dir = mkdtempSync(join(tmpdir(), 'sb-index-'));
  let sha;
  try {
    const index = join(dir, 'index');
    for (const entry of entries) git(root, ['update-index', '--add', '--cacheinfo', entry], { index });
    sha = git(root, ['commit-tree', git(root, ['write-tree'], { index }), '-F', '-'], { input: message(kept.length) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The empty old value: the branch must still have no commit.
  git(root, ['update-ref', '-m', message(kept.length), 'HEAD', sha, '']);
  for (const entry of entries) git(root, ['update-index', '--add', '--cacheinfo', entry]);
  return sha;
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

// Commits each change's text as the note of its base, or its removal for a text of null (a forget's deleted note), all
// on top of one head, and returns the commit. The tree is the
// head's with only those notes changed, built in a temporary index, so the user's staged changes stay staged. The
// user's index then takes the notes as committed, so the next commit keeps the batch's lines. As git does, the new index
// is written to the index's lock file and renamed over the index; the lock holds off every other git command from the
// staging to the branch move. The branch moves only if it still points at the head and the index still stages each
// note as in the head; else the lock goes and the index stays as it was.
export function commit(changes: { base: Base; text: string | null }[], message: string) {
  const { root, head } = changes[0].base;
  if (changes.some(({ base }) => base.root !== root || base.head !== head)) throw new Error('the notes of one commit have one head');
  const entries = changes.map(({ base: { path, mode, blob: before }, text }) =>
    ({ path, mode, before, blob: text === null ? null : git(root, ['hash-object', '-w', `--path=${path}`, '--stdin'], { input: text }) }));
  // The entry of a note in the index: its blob, or its removal.
  const stage = (path: string, mode: string, blob: string | null, index: string) => git(root,
    blob === null ? ['update-index', '--force-remove', '--', path] : ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`], { index });
  const dir = mkdtempSync(join(tmpdir(), 'sb-index-'));
  let sha;
  try {
    const index = join(dir, 'index');
    git(root, ['read-tree', head], { index });
    for (const { path, mode, blob } of entries) stage(path, mode, blob, index);
    const tree = git(root, ['write-tree'], { index });
    sha = git(root, ['commit-tree', tree, '-p', head, '-F', '-'], { input: message });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const index = resolve(root, git(root, ['rev-parse', '--git-path', 'index']));
  const lock = `${index}.lock`;
  let fd;
  try {
    fd = openSync(lock, 'wx', 0o666);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`the git index is locked: ${lock} exists`);
    throw error;
  }
  try {
    try {
      // The bytes and the time of one open index.
      const source = openSync(index, 'r');
      try {
        const { atimeMs, mtimeMs } = fstatSync(source);
        writeFileSync(fd, readFileSync(source));
        // The index's time, rounded down: git reads again each file that changed in or after that second (racy git).
        // The copy's own time would hide a staged file that the user changed again in the second it was staged.
        futimesSync(fd, Math.floor(atimeMs / 1000), Math.floor(mtimeMs / 1000));
      } finally {
        closeSync(source);
      }
    } finally {
      closeSync(fd);
    }
    // A user may have staged a note since `prepare`: their entry stays, and the batch gets no commit. A new note has
    // no entry to keep.
    for (const { path, mode, before } of entries) {
      const listed = run(root, ['ls-files', '-s', '-z', '--', path], { index: lock }).stdout;
      const staged = /^(\d+) ([0-9a-f]+) 0\t([^\0]*)\0$/.exec(listed);
      if (before === null ? listed !== '' :
        !staged || staged[1] !== mode || staged[2] !== before || staged[3].normalize('NFC') !== path.normalize('NFC')) {
        throw new Error(`${path} was staged while the batch was written`);
      }
    }
    for (const { path, mode, blob } of entries) stage(path, mode, blob, lock);
    git(root, ['update-ref', '-m', message, 'HEAD', sha, head]);
  } catch (error) {
    rmSync(lock, { force: true });
    throw error;
  }
  try {
    renameSync(lock, index);
  } catch (error) {
    rmSync(lock, { force: true });
    throw new IndexError(`${sha} holds the batch, but the git index kept ${entries.map(({ path }) => path).join(', ')} without it: ${(error as Error).message}`,
      sha, { cause: error });
  }
  return sha;
}

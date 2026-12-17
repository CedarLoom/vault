// The batch commit of the write gateway, into the vault's own git repository. Before a batch writes, the user's own
// state of each note it writes is committed, where it differs from HEAD; after the writes, the batch's change is a
// commit of its own. So `git revert` of the agent's commit undoes exactly its change. Each commit holds only the
// batch's notes and leaves the rest of the user's index as it was; the commit of a run's moves holds none. A repository
// is started by `first`, which `cvault init` runs.
import { type SpawnSyncOptionsWithStringEncoding, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// Default per-call timeout for git calls against a vault repository.
export const GIT_TIMEOUT_MS = 60_000;

export type Uncommitted = { ok: true; paths: string[] } | { ok: false; reason: string };

// The batch's commit to come: the vault's repository, the paths the commits hold and the ms each git call may run.
export type Base = { root: string; kept: string[]; timeout: number };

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

// The git command of `args`, such as `add`, past the options.
const command = (args: string[]) => args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c');

// Runs git in the vault `root`, never in a repository above it, and returns its exit status and output. Paths are
// literal pathspecs, except for a command that takes no pathspec magic (`literal: false`), such as check-ignore, which
// reads its paths as names. A call that runs past `timeout` ms gets SIGTERM, which lets git remove its lock files, and
// throws an error that names the command, so a stuck git never holds the vault lock. Known limit: a git stuck in
// uninterruptible I/O ignores SIGTERM and still holds it. `timeout` is required, so no call under the lock leaves it out;
// only gitStatus, before the lock, passes undefined. `index` names an index file of the call's own.
function run(
  root: string, args: string[], { input, literal = true, timeout, index }: { input?: string | Buffer; literal?: boolean; timeout: number | undefined; index?: string },
) {
  const env = { ...scrubbed(), GIT_CEILING_DIRECTORIES: dirname(root), ...(index === undefined ? {} : { GIT_INDEX_FILE: index }) };
  const result = spawnSync('git', [...(literal ? ['--literal-pathspecs'] : []), '-C', root, ...args], {
    env, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], timeout,
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    throw new Error(`git ${command(args)} timed out after ${timeout! / 1000} s in ${root}`);
  }
  if (result.error) throw result.error;
  return result;
}

function git(root: string, args: string[], timeout: number, input?: string | Buffer, index?: string) {
  const result = run(root, args, { timeout, input, index });
  if (result.status !== 0) throw new Error(`git ${command(args)} failed in ${root}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

// A commit of `paths` only, or, for `undefined`, of the index: no hook of the vault runs and nothing is signed, as a
// hook could rewrite the subject that records the batch or stop a commit after its notes landed, and the subject stays
// as written. Paths go as arguments, which git on macOS composes as it composes the names it stores.
function commitOnly(root: string, timeout: number, message: string, paths: string[] | undefined, allowEmpty = false) {
  git(root, [
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', 'commit', ...(paths ? ['--only'] : []),
    '--cleanup=verbatim', '-q', ...(allowEmpty ? ['--allow-empty'] : []), '-m', message, '--', ...(paths ?? []),
  ], timeout);
}

// Stages the working-tree state of `paths`, removals included, a thousand at a time, within the argument limit, with
// no hook of the vault.
function add(root: string, timeout: number, paths: string[]) {
  for (let i = 0; i < paths.length; i += 1000) git(root, ['-c', 'core.hooksPath=/dev/null', 'add', '-A', '--', ...paths.slice(i, i + 1000)], timeout);
}

// The NUL-separated entries of a git listing.
const entries = (out: string) => out.split('\0').filter((entry) => entry !== '');
const nfc = (path: string) => path.normalize('NFC');

// Whether the batch gets no commit at all: no repository, no identity to commit with, a merge, rebase or other
// operation in progress, whose state a commit would change (a stopped rebase also detaches HEAD), or a detached HEAD,
// whose commits vanish on the next checkout.
function uncommittable(root: string, timeout: number) {
  if (!existsSync(join(root, '.git'))) return true;
  if (['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].some((ident) => run(root, ['var', ident], { timeout }).status !== 0)) return true;
  const busy = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']
    .some((name) => existsSync(resolve(root, git(root, ['rev-parse', '--git-path', name], timeout))));
  if (busy || git(root, ['ls-files', '-u', '-z'], timeout) !== '') return true;
  return run(root, ['symbolic-ref', '-q', 'HEAD'], { timeout }).status !== 0;
}

// The lstat of `file`, or undefined when it is gone, also when a folder above it became a file (ENOTDIR).
function lstatOf(file: string) {
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined;
    throw error;
  }
}

// Whether the note at `path` stays out of the commits: private, a case variant of another path, inside a nested
// repository or skip-worktree. `index` maps the index's paths to their mode and tag, `cases` maps each lower-cased path
// of the index and HEAD to those paths, in NFC.
function leftOut(root: string, path: string, index: Map<string, { mode: string; tag: string }>, cases: Map<string, Set<string>>) {
  const file = lstatOf(join(root, path));
  // Git stores its objects readable by others.
  if (file && (file.mode & 0o044) !== 0o044) return true;
  const name = nfc(path);
  if ([...(cases.get(name.toLowerCase()) ?? [])].some((other) => other !== name)) return true;
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join('/');
    if (existsSync(join(root, folder, '.git')) || index.get(nfc(folder))?.mode === '160000') return true;
  }
  const tag = index.get(name)?.tag;
  return tag !== undefined && (tag === 'S' || tag !== tag.toUpperCase());
}

// The repository's state for the commit of `paths`, read once: whether HEAD has a commit, the index's paths with their
// mode and tag and HEAD's paths with their object ids, in NFC, and `out`, whether a path stays out of the commits: behind a symbolic link,
// which git refuses to read through, ignored by a .gitignore rule, or left out (leftOut). The ignore rules are read in
// one git call for all paths, given as git on macOS composes the names it takes as arguments (core.precomposeunicode),
// so they match as a call per path did. `rev` names the commit whose paths `head` holds, HEAD by default.
function tree(root: string, timeout: number, paths: string[], rev = 'HEAD') {
  const born = run(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { timeout });
  if (born.status !== 0 && born.status !== 1) throw new Error(`git rev-parse failed in ${root}: ${born.stderr.trim()}`);
  const index = new Map<string, { mode: string; tag: string }>();
  for (const entry of entries(git(root, ['ls-files', '-s', '-z'], timeout))) {
    const match = /^(\d+) [0-9a-f]+ \d\t(.*)$/s.exec(entry);
    if (!match || match[1] === undefined || match[2] === undefined) continue;
    index.set(nfc(match[2]), { mode: match[1], tag: 'H' });
  }
  for (const entry of entries(git(root, ['ls-files', '-v', '-z'], timeout))) {
    const known = index.get(nfc(entry.slice(2)));
    const tag = entry[0];
    if (known && tag !== undefined) known.tag = tag;
  }
  const head = new Map<string, string>();
  for (const entry of born.status === 0 ? entries(git(root, ['ls-tree', '-r', '-z', rev], timeout)) : []) {
    const match = /^\d+ \w+ ([0-9a-f]+)\t(.*)$/s.exec(entry);
    if (match?.[1] !== undefined && match[2] !== undefined) head.set(nfc(match[2]), match[1]);
  }
  const cases = new Map<string, Set<string>>();
  for (const name of [...index.keys(), ...head.keys()]) {
    const folded = name.toLowerCase();
    cases.set(folded, (cases.get(folded) ?? new Set()).add(name));
  }
  const linked = (path: string) => path.split('/').slice(0, -1).some((_, i, parts) => lstatOf(join(root, ...parts.slice(0, i + 1)))?.isSymbolicLink() === true);
  const composes = run(root, ['config', '--bool', 'core.precomposeunicode'], { timeout }).stdout.trim() === 'true';
  const form = (path: string) => (composes ? nfc(path) : path);
  const readable = paths.filter((path) => !linked(path));
  const ignored = readable.length === 0 ? new Set<string>() : new Set(checkIgnore(root, timeout, readable.map(form)));
  const out = (path: string) => linked(path) || ignored.has(form(path)) || leftOut(root, path, index, cases);
  return { born: born.status === 0, index, head, out };
}

// The paths of `paths` a .gitignore rule matches, from one git call. Each goes with a ./ before it, so a
// name such as `:(exclude)a.md` is no pathspec magic, which check-ignore refuses with or without --literal-pathspecs.
function checkIgnore(root: string, timeout: number, paths: string[]) {
  const result = run(root, ['check-ignore', '--no-index', '-z', '--stdin'], { input: paths.map((path) => `./${path}`).join('\0'), literal: false, timeout });
  if (result.status !== 0 && result.status !== 1) throw new Error(`git check-ignore failed in ${root}: ${result.stderr.trim()}`);
  return entries(result.stdout).map((path) => path.slice(2));
}

// Prepares the commits of a batch that writes `paths` of the vault `root`, its real path, or undefined when it gets none.
// Every check runs before git writes anything. The user's own state of each kept path that differs from HEAD (a
// change, an untracked file, a removal) is then committed as `<client>: the user's edits to <paths>, before <op>`, so
// the batch's own commit holds only its change; a forget makes no such commit, so the text it removes never enters
// the history in the batch that removes it. A branch without a commit first gets an empty one. Throws when such a
// commit fails: the batch then writes nothing. These commits stay when the batch's own write then fails: they hold
// only the user's state. Agent lines an earlier batch left without a commit, such as during a merge or after a crash
// between its note write and its commit, go into the user's-edits commit of the next batch that writes that note, so a
// revert of an agent commit never takes them back. Before that commit, `screen(path, text, held)` reads each kept note
// as it is and as HEAD holds it, and throws to refuse it: then git writes nothing. Each git call may run `timeout` ms.
// Known limits: a timeout in the user's-edits commit leaves their edits staged, and the next batch that writes the
// note commits them; an edit saved between the screen and the commit goes in unscreened.
export const prepare = (
  root: string, paths: string[], client: string, op: string, timeout: number, screen?: (path: string, text: string, held: string | undefined) => void,
): Base | undefined =>
  edits(root, paths, client, timeout, op === 'forget' ? undefined : (edited) => `${client}: the user's edits to ${edited.join(', ')}, before ${op}`, screen);

// Gives `screen` each note of `kept` as it is and HEAD's text of it (headTexts), read in one git call.
function screenRead(root: string, timeout: number, kept: string[], head: Map<string, string>, screen: (path: string, text: string, held: string | undefined) => void) {
  const texts = headTexts(root, timeout, head, kept);
  for (const path of kept) {
    const note = readNote(join(root, path));
    if (typeof note === 'object') screen(path, note.bytes.toString('utf8'), texts.get(path));
  }
}

// The screen of the user's edits prepare runs, without a commit, for a dry run: `screen` gets each note of `paths`
// git may hold, as prepare gives it, in a repository that can commit.
export function screenUserEdits(root: string, paths: string[], timeout: number, screen: (path: string, text: string, held: string | undefined) => void) {
  if (paths.length === 0 || uncommittable(root, timeout)) return;
  const { head, out } = tree(root, timeout, paths);
  screenRead(root, timeout, paths.filter((path) => !out(path)), head, screen);
}

// The commit of the state of each kept path of `paths` that differs from HEAD, as prepare makes it, with the subject
// `message` gives for the paths it holds; none for an undefined `message`. Undefined when the repository gets no commit.
// A branch without a commit first gets `<client>: start the history`.
function edits(
  root: string, paths: string[], client: string, timeout: number, message: ((edited: string[]) => string) | undefined,
  screen?: (path: string, text: string, held: string | undefined) => void,
): Base | undefined {
  if (uncommittable(root, timeout)) return undefined;
  // The commit of a run's moves (commitMoves) holds no note: it is empty.
  if (paths.length === 0) return { root, kept: [], timeout };
  const { born, index, head, out } = tree(root, timeout, paths);
  const kept = paths.filter((path) => !out(path));
  // shortcut: a batch's paths go to status, diff and commit in one argument list; batches write tens of notes, so
  // chunk them when one grows near the argument limit.
  if (kept.length === 0) return { root, kept, timeout };
  const changed = message !== undefined &&
    entries(git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...kept], timeout)).length > 0;
  // Before the first commit too, so a refused batch leaves no commit behind.
  if (changed && screen !== undefined) screenRead(root, timeout, kept, head, screen);
  if (!born) commitOnly(root, timeout, `${client}: start the history`, [], true);
  if (message !== undefined) {
    if (changed) {
      add(root, timeout, kept.filter((path) => existsSync(join(root, path)) || index.has(nfc(path))));
      // A path only the index held is gone with the add; HEAD's and the working tree's remain.
      const mine = kept.filter((path) => existsSync(join(root, path)) || head.has(nfc(path)));
      const edited = mine.length > 0 ? entries(git(root, ['diff', '--cached', '--name-only', '-z', 'HEAD', '--', ...mine], timeout)) : [];
      if (edited.length > 0) commitOnly(root, timeout, message(edited), mine);
    }
  }
  return { root, kept, timeout };
}

// Commits the working-tree state of the batch's kept paths with `message`. Known limit: a user edit that lands between
// the batch's write and this commit goes into the commit, and a revert takes it back.
export function commit({ root, kept, timeout }: Base, message: string) {
  add(root, timeout, kept.filter((path) => existsSync(join(root, path)) || run(root, ['ls-files', '--error-unmatch', '--', path], { timeout }).status === 0));
  const tracked = (path: string) => run(root, ['cat-file', '-e', `HEAD:${path}`], { literal: false, timeout }).status === 0;
  commitOnly(root, timeout, message, kept.filter((path) => existsSync(join(root, path)) || tracked(path)), true);
}

// The notes (`.md`) of the vault `root` whose working-tree state differs from HEAD: changed, new or removed, both paths
// of a rename, in path order; none without a repository. Left out: ignored notes, notes in a top folder of `leave`
// (in lower case), a note in a dot folder, such as Obsidian's .trash/, where no batch writes, and a note the user staged
// in part, whose index differs from both HEAD and the working tree. As git status names them, so git takes them back.
export function changedNotes(root: string, timeout: number, leave: string[]) {
  if (!existsSync(join(root, '.git'))) return [];
  // Not git(), whose trim would cut the blank that starts the first entry.
  const status = run(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { timeout });
  if (status.status !== 0) throw new Error(`git status failed in ${root}: ${status.stderr.trim()}`);
  const fields = entries(status.stdout);
  const paths = new Set<string>();
  // A path git names twice, such as a staged removal (D) or rename source and an untracked file (??) of the same name,
  // has an index that differs from both HEAD and the working tree: staged in part.
  const seen = new Map<string, number>();
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i] as string;
    const [x = ' ', y = ' '] = entry;
    const both = [entry.slice(3), ...(/[RC]/.test(x + y) ? [fields[++i] ?? ''] : [])];
    for (const path of both) seen.set(path, (seen.get(path) ?? 0) + 1);
    if (x !== ' ' && x !== '?' && y !== ' ') continue;
    for (const path of both) {
      const parts = path.split('/');
      if (path.endsWith('.md') && !leave.includes(nfc(parts[0] ?? '').toLowerCase()) && !parts.some((part) => part.startsWith('.'))) paths.add(path);
    }
  }
  return [...paths].filter((path) => seen.get(path) === 1).sort();
}

// The texts of `paths` in HEAD, by path, from one git call, by `head`'s object ids, as the working tree holds them:
// through the smudge filters and line-end conversion git checks the path out with, so a line reads as in the note. A
// path HEAD does not hold, or with a newline, which --batch cannot name, gets none, so all its lines count as new.
function headTexts(root: string, timeout: number, head: Map<string, string>, paths: string[]) {
  const texts = new Map<string, string>();
  const named = paths.flatMap((path) => {
    const id = head.get(nfc(path));
    return id === undefined || path.includes('\n') ? [] : [{ id, path }];
  });
  if (named.length === 0) return texts;
  const result = spawnSync('git', ['-C', root, 'cat-file', '--batch', '--filters'], {
    env: { ...scrubbed(), GIT_CEILING_DIRECTORIES: dirname(root) }, input: named.map(({ id, path }) => `${id} ${path}\n`).join(''),
    maxBuffer: 1024 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], timeout,
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') throw new Error(`git cat-file timed out after ${timeout / 1000} s in ${root}`);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git cat-file failed in ${root}: ${result.stderr.toString().trim()}`);
  const out = result.stdout;
  let at = 0;
  for (const { path } of named) {
    const end = out.indexOf(10, at);
    if (end === -1) break;
    const header = /^[0-9a-f]+ (\w+) (\d+)$/.exec(out.subarray(at, end).toString());
    at = end + 1;
    if (header?.[1] === undefined || header[2] === undefined) continue;
    if (header[1] === 'blob') texts.set(path, out.subarray(at, at + Number(header[2])).toString('utf8'));
    at += Number(header[2]) + 1;
  }
  return texts;
}

// How many notes one session commit holds at most, and names in its subject: the rest go into the next.
const SESSION_NOTES = 200;
const SESSION_NAMED = 20;

// Commits the session's edits: the first SESSION_NOTES notes of changedNotes that git may hold (tree) and `screen`
// passes, given each note's text and HEAD's, in one commit `<client>: session edits in <paths>`, naming the first
// SESSION_NAMED and how many more. It commits the bytes the screen read (commitRead), so an edit made after the read
// stays out of the commit; a removed note is a removal, and a note that is no regular file stays out. Returns the paths
// it holds, none when nothing differs from HEAD or the repository gets no commit (uncommittable). A dry run screens as
// the commit would, every note and not only the first SESSION_NOTES, and commits nothing.
export function commitSessionEdits(
  root: string, client: string, timeout: number, leave: string[], screen: (path: string, text: string, held: string | undefined) => boolean,
  dryRun = false,
) {
  if (uncommittable(root, timeout)) return [];
  const paths = changedNotes(root, timeout, leave);
  if (paths.length === 0) return [];
  // The branch and commit the run screens against and commits on: a switch or a commit before it commits fails it.
  const ref = git(root, ['symbolic-ref', '-q', 'HEAD'], timeout);
  const tip = run(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { timeout }).stdout.trim() || undefined;
  const { born, index, head, out } = tree(root, timeout, paths, tip);
  const candidates = paths.filter((path) => !out(path));
  // A note where the index or HEAD holds a file above it, or entries below it, would replace them in the commit and the
  // index (a file/folder conflict), so it waits until they are gone.
  const files = new Set([...index.keys(), ...head.keys()]);
  const above = (path: string) => path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'));
  const folders = new Set([...files].flatMap(above));
  const clashes = (path: string) => folders.has(nfc(path)) || above(nfc(path)).some((folder) => files.has(folder));
  // Without core.fileMode, as on exFAT, every file looks executable: git add keeps the index's mode.
  const fileMode = run(root, ['config', '--bool', 'core.fileMode'], { timeout }).stdout.trim() !== 'false';
  const kept: Read[] = [];
  // HEAD's texts are read a chunk of notes at a time, so a backlog of large notes never needs them all at once.
  for (let at = 0; at < candidates.length && (dryRun || kept.length < SESSION_NOTES); at += SESSION_NOTES) {
    const chunk = candidates.slice(at, at + SESSION_NOTES);
    const held = headTexts(root, timeout, head, chunk);
    for (const path of chunk) {
      if (!dryRun && kept.length === SESSION_NOTES) break;
      const note = readNote(join(root, path));
      if (note === 'missing') {
        if (head.has(nfc(path))) kept.push({ path });
        continue;
      }
      if (note === undefined || clashes(path)) continue;
      const { stat, bytes } = note;
      // Git keeps a file executable by the owner's execute bit alone.
      const exec = fileMode ? (stat.mode & 0o100) !== 0 : index.get(nfc(path))?.mode === '100755';
      if (screen(path, bytes.toString('utf8'), held.get(path))) kept.push({ path, bytes, mode: exec ? '100755' : '100644' });
    }
  }
  if (kept.length === 0 || dryRun) return kept.map(({ path }) => path);
  if (!born) commitOnly(root, timeout, `${client}: start the history`, [], true);
  const names = kept.map(({ path }) => path);
  const more = names.length - SESSION_NAMED;
  const message = `${client}: session edits in ${names.slice(0, SESSION_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return commitRead(root, timeout, message, kept, ref, tip ?? git(root, ['rev-parse', '--verify', `${ref}^{commit}`], timeout)) ? names : [];
}

// The bytes and stat of the note at `file`, read through one descriptor that follows no link at the path's last part, so
// the file checked is the file read; 'missing' when it is gone, undefined when it is a link or no regular file.
function readNote(file: string) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    // A socket fails the open with a code Node on macOS gives no name.
    if (code === 'ELOOP' || lstatSync(file, { throwIfNoEntry: false })?.isFile() === false) return undefined;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    return stat.isFile() ? { stat, bytes: readFileSync(fd) } : undefined;
  } finally {
    closeSync(fd);
  }
}

// A note as read: its bytes and file mode, or none for a removed note.
type Read = { path: string; bytes?: Buffer; mode?: string };

// Commits `notes` as read on top of `parent`, the tip of the branch `ref` the notes were screened against, through a
// temporary index, so the commit holds those bytes and no later change, and gives the real index the same entries, its
// others staying as they were. No hook runs and nothing is signed, as for commitOnly. Each note's bytes pass the clean
// filters git add would run (--path), such as git-crypt's, LFS's or core.autocrlf. False when the tree stays the
// parent's. Throws, with the real index as it was, when HEAD no longer names `ref` or `ref` moved: the commit then
// lands on no other branch; and when the ref update fails or throws without moving `ref`, after setting the notes'
// index entries back to what they were, an intent-to-add entry (git add -N) as one.
function commitRead(root: string, timeout: number, message: string, notes: Read[], ref: string, parent: string) {
  const zero = '0'.repeat(parent.length);
  const info = notes.map(({ path, bytes, mode }) => (bytes === undefined ? `0 ${zero}\t${path}\0` :
    `${mode} ${git(root, ['hash-object', '-w', `--path=${path}`, '--stdin'], timeout, bytes)}\t${path}\0`)).join('');
  const temp = `${resolve(root, git(root, ['rev-parse', '--git-path', 'index'], timeout))}.cvault-${process.pid}-${randomBytes(4).toString('hex')}`;
  let tree;
  try {
    git(root, ['read-tree', parent], timeout, undefined, temp);
    git(root, ['update-index', '-z', '--index-info'], timeout, info, temp);
    tree = git(root, ['write-tree'], timeout, undefined, temp);
  } finally {
    rmSync(temp, { force: true });
  }
  if (tree === git(root, ['rev-parse', `${parent}^{tree}`], timeout)) return false;
  const made = git(root, ['-c', 'commit.gpgSign=false', 'commit-tree', tree, '-p', parent, '-F', '-'], timeout, message);
  const tipOf = () => {
    try {
      return run(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { timeout }).stdout.trim();
    } catch {
      return undefined;
    }
  };
  const moved = `HEAD moved while the session edits were committed in ${root}; the next run commits them`;
  if (run(root, ['symbolic-ref', '-q', 'HEAD'], { timeout }).stdout.trim() !== ref || tipOf() !== parent) throw new Error(moved);
  const paths = notes.map(({ path }) => path);
  const listed = new Map(entries(git(root, ['ls-files', '-s', '-z', '--', ...paths], timeout)).map((entry) => [entry.slice(entry.indexOf('\t') + 1), entry]));
  // git status shows an intent-to-add entry as ' A'; ls-files lists it as an empty blob, which update-index would stage.
  const status = entries(run(root, ['status', '--porcelain=v1', '-z', '--', ...paths], { timeout }).stdout);
  const intents: string[] = [];
  for (let i = 0; i < status.length; i++) {
    const entry = status[i] as string;
    if (/[RC]/.test(entry.slice(0, 2))) i++;
    else if (entry.startsWith(' A ')) intents.push(entry.slice(3));
  }
  const earlier = paths.map((path) => (intents.includes(path) ? undefined : listed.get(path)) ?? `0 ${zero}\t${path}`).join('\0');
  const restore = () => {
    git(root, ['update-index', '-z', '--index-info'], timeout, `${earlier}\0`);
    if (intents.length > 0) git(root, ['add', '--intent-to-add', '--', ...intents], timeout);
  };
  git(root, ['update-index', '-z', '--index-info'], timeout, info);
  let result;
  try {
    result = run(root, ['-c', 'core.hooksPath=/dev/null', 'update-ref', '-m', message, ref, made, parent], { timeout });
  } catch (error) {
    // A timeout can come after the ref moved: the commit then stands, and the index holds its entries.
    if (tipOf() === made) return true;
    restore();
    throw error;
  }
  if (result.status !== 0) {
    restore();
    throw new Error(`${moved}: ${result.stderr.trim()}`);
  }
  return true;
}

// The remote and the remote's branch ref of the current branch's upstream, or undefined when it has none.
function upstream(root: string, timeout: number) {
  const branch = git(root, ['symbolic-ref', '-q', 'HEAD'], timeout);
  const [remote, ref] = git(root, ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', branch], timeout).split('\0');
  return remote && ref ? { remote, ref } : undefined;
}

// A git error as a report names it, on one line of at most 1,000 characters: a credential in a remote URL, as in
// https://user:token@host, up to the URL's last @, left out, and each control character, such as a terminal escape a
// remote sends, as `?`. Each pattern runs in linear time: a scheme starts a word and has at most 32 characters.
export const redact = (text: string) =>
  text.replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/'"<>]+@/gi, '$1').replace(/\s+/g, ' ').replace(/[\0-\x1f\x7f]/g, '?').slice(0, 1000);
const noUpstream = 'the branch has no upstream: set one with git push -u <remote> <branch>';

// Why a call of git over the network failed, or undefined when it ran: its exit or its timeout.
function remote(root: string, args: string[], timeout: number) {
  try {
    const result = run(root, ['-c', 'core.hooksPath=/dev/null', ...args], { timeout });
    return result.status === 0 ? undefined : redact(`git ${command(args)} failed: ${result.stderr.trim()}`);
  } catch (error) {
    return redact((error as Error).message);
  }
}

// Fetches the upstream of the batch's branch and merges it into the branch, with no editor, hook or signature, after
// prepare committed the user's edits. Returns `failed` when the branch has no upstream or the fetch failed, and
// merges nothing then: the batch goes on locally. The merge overwrites no file of the user's, ignored ones included. A
// merge that conflicts is aborted and returns the conflicting paths; one that fails otherwise, such as over a user's
// uncommitted or ignored file it would overwrite, or runs past the timeout, is aborted and throws. `merged` says
// whether HEAD moved; it is false also when the remote lacks the upstream branch, which the push then makes. Known
// limit: a merge stopped by its timeout during its checkout, before git records the merge, leaves the upstream's files
// in the working tree; later merges fail and say so until the user cleans them up.
export function pull({ root, timeout }: Base): { merged: boolean; failed?: string; conflicts?: string[] } {
  const up = upstream(root, timeout);
  if (!up) return { merged: false, failed: noUpstream };
  const failed = remote(root, ['fetch', '--quiet', '--no-recurse-submodules', '--', up.remote], timeout);
  if (failed !== undefined) return { merged: false, failed };
  // An upstream branch the remote does not have yet, as in a clone of an empty repository: the push makes it.
  if (run(root, ['rev-parse', '--verify', '-q', '@{upstream}'], { timeout }).status !== 0) return { merged: false };
  const before = git(root, ['rev-parse', 'HEAD'], timeout);
  const abort = () => {
    if (existsSync(resolve(root, git(root, ['rev-parse', '--git-path', 'MERGE_HEAD'], timeout)))) {
      git(root, ['-c', 'core.hooksPath=/dev/null', 'merge', '--abort'], timeout);
    }
  };
  let merge;
  let conflicts;
  try {
    // The options the user's git config could change: a merge commit, never a fast-forward only, squash, autostash
    // or stop before the commit, and no submodule work.
    merge = run(root, [
      '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'submodule.recurse=false', 'merge', '--no-edit', '--no-stat',
      '--no-overwrite-ignore', '--ff', '--commit', '--no-squash', '--no-autostash', '-q', '@{upstream}',
    ], { timeout });
    if (merge.status === 0) return { merged: git(root, ['rev-parse', 'HEAD'], timeout) !== before };
    conflicts = entries(git(root, ['diff', '--name-only', '--diff-filter=U', '-z'], timeout)).map(nfc);
  } catch (error) {
    // A merge stopped by its timeout must not stay in progress: every later batch would go uncommitted. The first
    // error says more than one of the abort.
    try {
      abort();
    } catch {}
    throw error;
  }
  abort();
  if (conflicts.length > 0) return { merged: false, conflicts };
  throw new Error(`git merge failed in ${root}: ${redact(merge.stderr.trim())}`);
}

// Pushes the branch with no hook of the vault or signature, and returns why it failed, or undefined: to its upstream,
// or, in a team vault, to the review branch's remote and ref (review), which a branch without an upstream gets as its
// upstream. The commits stay local on a failure; the next batch's push takes them along.
export function push({ root, timeout }: Base, branch?: Review) {
  const to = branch ?? upstream(root, timeout);
  if (!to) return noUpstream;
  const track = branch && !branch.upstream ? ['--set-upstream'] : [];
  return remote(root, ['push', '--quiet', '--no-signed', '--recurse-submodules=no', ...track, '--', to.remote, `HEAD:${to.ref}`], timeout);
}

export type Review = { remote: string; ref: string; upstream: boolean };

// The review branch a team vault's batch commits on and pushes to: the current branch, pushed to its upstream or, when
// it has none, to the same name on the repository's only remote. Undefined in a vault without a repository, whose
// batches stay uncommitted as in any profile. Throws before git writes anything when the repository cannot commit
// (uncommittable), when the branch is, or pushes to, the default branch of its remote (the remote's HEAD, compared in
// NFC and case-insensitively, as a macOS file system stores the branch), when that default is not known, or when the
// branch has no single remote or push URL to push to. The default is the one the push URL's repository names now, or,
// when it cannot be reached or `offline` asks for no network call, the one refs/remotes/<remote>/HEAD records, which
// stands in only when the push URL is the fetch URL, as it records the fetched repository's default; one that answers
// and names none refuses. Known limit: no fetch updates that record once it exists, so after a
// rename of the default an offline batch may commit locally on the new default; its push fails offline, and the next
// batch that reaches the remote refuses before it pushes. git remote set-head <remote> --auto refreshes it.
export function review(root: string, timeout: number, offline = false): Review | undefined {
  if (!existsSync(join(root, '.git'))) return undefined;
  if (uncommittable(root, timeout)) {
    throw new Error('a team vault commits each batch on its review branch, and the repository cannot commit now: finish the merge or rebase, switch to a branch from a detached HEAD, or set a git identity');
  }
  const branch = git(root, ['symbolic-ref', '-q', 'HEAD'], timeout);
  const short = (full: string) => full.replace(/^refs\/heads\//, '');
  const up = upstream(root, timeout);
  if (up?.remote === '.') {
    throw new Error(`a team vault pushes its review branch, and the branch ${short(branch)} tracks a local branch: push it once with git push -u <remote> ${short(branch)}`);
  }
  const remotes = up ? [up.remote] : git(root, ['remote'], timeout).split('\n').filter((name) => name !== '');
  const [name] = remotes;
  if (name === undefined) throw new Error('a team vault pushes its review branch, and the repository has no remote: add one with git remote add <name> <url>');
  if (remotes.length > 1) {
    throw new Error(`a team vault pushes its review branch, and the repository has several remotes: push the branch once with git push -u <remote> ${short(branch)}`);
  }
  // The repository the push goes to, which a pushurl may set apart from the one fetches read.
  const urls = git(root, ['remote', 'get-url', '--push', '--all', name], timeout).split('\n').filter((url) => url !== '');
  if (urls.length !== 1) {
    throw new Error(`a team vault pushes its review branch to one repository, and the remote ${name} has ${urls.length} push URLs: keep one`);
  }
  let live;
  try {
    if (!offline) live = run(root, ['-c', 'core.hooksPath=/dev/null', 'ls-remote', '--symref', '--', urls[0]!, 'HEAD'], { timeout });
  } catch {}
  const prefix = `refs/remotes/${name}/`;
  const known = live?.status === 0 ? /^ref: refs\/heads\/([^\t\n]+)\tHEAD$/m.exec(live.stdout)?.[1] : undefined;
  if (live?.status === 0 && known === undefined) {
    throw new Error(`the remote ${name} names no default branch: push the default branch to it first, or set one on the git host`);
  }
  const target = run(root, ['symbolic-ref', '-q', `${prefix}HEAD`], { timeout }).stdout.trim();
  const last = target.startsWith(prefix) && target.length > prefix.length ? target.slice(prefix.length) : undefined;
  if ((known ?? last) === undefined) {
    throw new Error(`the default branch of the remote ${name} is not known: run git remote set-head ${name} --auto`);
  }
  if (known === undefined && git(root, ['remote', 'get-url', name], timeout) !== urls[0]) {
    throw new Error(`the remote ${name} pushes to another repository than it fetches from, and the default branch of that repository is not known without reaching it`);
  }
  const base = `refs/heads/${known ?? last}`;
  const ref = up?.ref ?? branch;
  if (!ref.startsWith('refs/heads/')) {
    throw new Error(`a team vault pushes its review branch to a branch, and the branch ${short(branch)} pushes to ${ref}: push it once with git push -u ${name} ${short(branch)}`);
  }
  const same = (full: string) => nfc(full).toLowerCase() === nfc(base).toLowerCase();
  if (same(branch) || same(ref)) {
    const what = same(branch) ? `the branch ${short(branch)} is` : `the branch ${short(branch)} pushes to`;
    throw new Error(`a team vault writes on a review branch, and ${what} ${short(base)}, the default branch of ${name}: switch to a review branch with git switch --no-track -c <name>`);
  }
  return { remote: name, ref, upstream: up !== undefined };
}

// Starts a repository in the vault `root`, which must have none, and commits `paths` as its first commit: the commit
// holds those notes as they are on disk and nothing else. A file an ignore rule of the vault matches stays out; with
// no file left the commit holds none, so the branch never stays without a commit. `message` gives the commit message
// for the files it holds. Git's identity is checked before the repository starts, so a commit that cannot be
// made starts none. Returns the commit. Each git call may run `timeout` ms. Known limit: a timeout after `git init`
// leaves a repository with no commit, which the next batch starts with `start the history`.
export function first(root: string, paths: string[], message: (kept: string[]) => string, timeout: number) {
  if (existsSync(join(root, '.git'))) throw new Error(`${root} already has a git repository`);
  for (const ident of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) git(root, ['var', ident], timeout);
  git(root, ['init', '-q'], timeout);
  const kept = paths.filter((path) => {
    const ignored = run(root, ['check-ignore', '-q', '--no-index', '--', path], { literal: false, timeout });
    if (ignored.status !== 0 && ignored.status !== 1) throw new Error(`git check-ignore failed in ${root}: ${ignored.stderr.trim()}`);
    return ignored.status === 1;
  });
  add(root, timeout, kept);
  // The new index holds only the kept notes.
  commitOnly(root, timeout, message(kept), undefined, true);
  return git(root, ['rev-parse', 'HEAD'], timeout);
}

// Whether `cvault init` can start a repository in `folder`, or why not: git runs, the folder lies in no repository, found
// without the ceiling, unless `nested` (the user said yes to one there), and git has an identity to commit with. On
// macOS, /usr/bin/git without the developer tools opens an install dialog, so it is not run there. It runs before the
// vault lock, so its git calls have no timeout.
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
  if (['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].some((ident) => run(folder, ['var', ident], { timeout: undefined }).status !== 0)) {
    return { ok: false, reason: 'git: no identity, set user.name and user.email' };
  }
  return { ok: true };
}

// The vault's real path when it has a git repository of its own that git can read, else why not.
function repository(vault: string): { root: string } | { reason: string } {
  let root: string;
  try {
    root = realpathSync(vault);
  } catch (error) {
    return { reason: (error as Error).message };
  }
  if (!existsSync(join(root, '.git'))) return { reason: 'not a git repository' };
  if (process.platform === 'darwin') {
    const options: SpawnSyncOptionsWithStringEncoding = { env: scrubbed(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
    const path = spawnSync('/bin/sh', ['-c', 'command -v git'], options).stdout.trim();
    if (path === '/usr/bin/git' && spawnSync('/usr/bin/xcode-select', ['-p'], options).status !== 0) {
      return { reason: 'git not installed, run xcode-select --install' };
    }
  }
  return { root };
}

// Runs a git listing in the vault's repository, without touching it, its index or HEAD: its output, or why it failed.
function listing(vault: string, args: string[], timeout: number): { ok: true; out: string } | { ok: false; reason: string } {
  const repo = repository(vault);
  if ('reason' in repo) return { ok: false, reason: repo.reason };
  let result;
  try {
    result = run(repo.root, args, { timeout });
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    return { ok: false, reason: err.code === 'ENOENT' ? 'git not installed' : err.message };
  }
  if (result.status !== 0) return { ok: false, reason: result.stderr.trim() || `git ${command(args)} exited ${result.status}` };
  return { ok: true, out: result.stdout };
}

// The vault paths with uncommitted changes (staged, modified, deleted or untracked, excluding .gitignore matches), in
// NFC, without touching the repository, its index or HEAD. Returns `{ ok: false, reason }` when the vault has no git
// repository of its own or git cannot run.
export function uncommitted(vault: string, timeout = GIT_TIMEOUT_MS): Uncommitted {
  const result = listing(vault, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], timeout);
  if (!result.ok) return result;
  const fields = result.out.split('\0');
  const paths: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const path = nfc(entry.slice(3));
    if (!seen.has(path)) {
      seen.add(path);
      paths.push(path);
    }
    // Porcelain v1 -z emits a second NUL-terminated field (the original path) for renames and copies.
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') i++;
  }
  paths.sort();
  return { ok: true, paths };
}

// The date, YYYY-MM-DD, of the last commit of HEAD's history that changed each path HEAD holds, in NFC, from one git
// log, as uncommitted reads the repository; none on a branch without a commit. A merge commit names no path: a path
// merged in keeps the date of its own commit. A path HEAD no longer holds, such as a note removed from git and then
// ignored, has no date.
export function lastCommitted(vault: string, timeout = GIT_TIMEOUT_MS): { ok: true; dates: Map<string, string> } | { ok: false; reason: string } {
  const dates = new Map<string, string>();
  const born = listing(vault, ['rev-parse', '--verify', '-q', 'HEAD'], timeout);
  if (!born.ok) return born.reason === `git rev-parse exited 1` ? { ok: true, dates } : born;
  const held = listing(vault, ['ls-tree', '-r', '-z', '--name-only', 'HEAD'], timeout);
  if (!held.ok) return held;
  const tracked = new Set(entries(held.out).map(nfc));
  const result = listing(vault, ['log', '--format=%x01%cs', '-z', '--name-only', '--no-renames', 'HEAD'], timeout);
  if (!result.ok) return result;
  let date = '';
  for (const field of result.out.split('\0')) {
    const entry = field.replace(/^\n/, '');
    if (entry.startsWith('\x01')) date = entry.slice(1);
    else if (tracked.has(nfc(entry)) && !dates.has(nfc(entry))) dates.set(nfc(entry), date);
  }
  return { ok: true, dates };
}

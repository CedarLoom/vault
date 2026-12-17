// The write gateway: appends agent lines to a vault note under the vault lock, refuses a note that changed after the
// caller read it, and gives each new line a block id. Every other line of the note stays byte for byte. It also
// supersedes one decision line in place and adds its successor (supersede). Each batch commits to the vault's git
// repository, whose log is the record of the batches. A batch whose new text breaks a rule of the screen (screen.ts)
// writes nothing: its refusal names the rule, never the text or the note. startRepository starts the vault's git repository under the vault lock.
// writeNotes writes several notes in one batch and one commit: record lines, meetings, new notes and the views of the
// schema. moveFile moves one inbox file to the archive under the lock and with no
// commit, as raw material stays out of git; commitMoves records a run's moves in one empty commit that names no file.
// The record kinds, views and the guard of a batch come from the schema the caller passes (schema.ts). createSchema
// writes the vault's schema.json when it is missing; createFiles commits files made outside a batch, such as the
// .gitignore lines of ignoreRaw.
import { randomBytes, randomInt } from 'node:crypto';
import {
  accessSync, type BigIntStats, closeSync, constants, copyFileSync, fchmodSync, fstatSync, fsyncSync, linkSync,
  lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync,
  unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { profileOf, readConfig } from './config.ts';
import { changedNotes, commit, commitSessionEdits, first, GIT_TIMEOUT_MS, prepare, pull, push, review, screenUserEdits } from './git.ts';
import { parseLine } from './line.ts';
import { parse } from './note.ts';
import { records } from './records.ts';
import { checkSchema, keepsNoPersonalData, loadSchema, meetingOf, parseSchema, type Schema } from './schema.ts';
import { breaking, masked, rules } from './screen.ts';
import { addLines, bare, fenced, rowsOf, sectionRows, unheld } from './sections.ts';
import { isDate } from './values.ts';

// A new line without its block id: a list line with its `(source: ...)`, or for a meeting its `### HH:MM title` line.
export type Addition = { kind: string; text: string };
// A line as written: its block id without the caret, its 1-based line number in the note and its text with the id.
export type Added = { id: string; line: number; text: string };
// The writer of a batch, such as `cli` or `hermes-home`: named in the commit.
// `dryRun` runs every check of the batch and returns its lines without writing anything. `gitTimeout` is how long, in
// ms, each git call under the vault lock may run before it is stopped and fails.
export type Options = {
  client: string; wait?: number; gitTimeout?: number; dryRun?: boolean;
};
// The kinds of batch: lines added under their headings, a decision line superseded by a new one, a view written, an
// inbox file moved, a person forgotten, a source added, notes rewritten in place on a team review branch, or a batch of
// notes: a daily plan, the notes of a starter, one new note or the planned lines of `cvault note append`.
type Op = 'append' | 'supersede' | 'view' | 'move' | 'forget' | 'source' | 'rewrite' | Multi;
type Multi = 'plan' | 'starter' | 'note' | 'lines';
const isMulti = (op: unknown): op is Multi => op === 'plan' || op === 'starter' || op === 'note' || op === 'lines';
// What a later write compares: any change of the file, its replacement included, changes one of these.
type Stat = { dev: bigint; ino: bigint; mode: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
// A note as read: `path` is relative to `vault`, with `/` between its parts.
export type Snapshot = { vault: string; path: string; text: string; stat: Stat };

export class ConflictError extends Error {
  override name = 'ConflictError';
}
export class LockError extends Error {
  override name = 'LockError';
}
// A batch the screen refused. `rule` is the rule's heading in `rules.md` or `secret: <kind>`; the message names it,
// never the text.
export class RuleError extends Error {
  override name = 'RuleError';
  readonly rule: string;
  constructor(rule: string, message: string) {
    super(message);
    this.rule = rule;
  }
}

// How long append waits for a lock that a running process holds, and how often it looks again.
const WAIT_MS = 10_000;
const POLL_MS = 10;
// How long each git call under the vault lock may run (Options.gitTimeout).
// The write gateway uses git.ts's default timeout for each git call under the lock.
const ID_LENGTH = 6;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const stat = (s: BigIntStats): Stat =>
  ({ dev: s.dev, ino: s.ino, mode: s.mode, size: s.size, mtimeNs: s.mtimeNs, ctimeNs: s.ctimeNs });
const same = (a: Stat, b: Stat) =>
  a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.size === b.size && a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs;
const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// The parts of a file path: a relative path without a hidden, empty, `.` or `..` part or a control character, which
// would split a commit subject, in a vault given by its absolute path; for a note (`note`), a `.md` path.
function noteParts(vault: string, path: string, note = true) {
  if (!isAbsolute(vault)) throw new Error(`the vault must be an absolute path: ${vault}`);
  const parts = path.split('/');
  if ((note && !path.endsWith('.md')) || /[\\\0-\x1f\x7f]/.test(path) || parts.some((part) => part === '' || part.startsWith('.'))) {
    throw new Error(`not a ${note ? 'note' : 'file'} path inside the vault: ${path}`);
  }
  return parts;
}

// A missing note keeps its code, so callers that pass file system errors on still do, and names the note, not its real path.
const missing = (path: string) => Object.assign(new Error(`no note at ${path}`), { code: 'ENOENT' });

// The absolute path of a note, by noteParts, in a folder whose real path lies inside the vault's.
function locate(vault: string, path: string) {
  noteParts(vault, path);
  const root = realpathSync(vault);
  let folder;
  try {
    folder = realpathSync(join(root, dirname(path)));
  } catch (error) {
    throw code(error) === 'ENOENT' ? missing(path) : error;
  }
  if (folder !== root && !folder.startsWith(root + sep)) throw new Error(`${path} lies outside the vault`);
  return join(folder, basename(path));
}

// Where a new note goes: the vault's real path, the real path of the deepest folder of the note's path that exists, the
// folders below it that do not, and the file name, by noteParts. Each folder that exists must have its real path inside
// the vault's. A folder is taken by its name on disk, so on a file system that ignores case, `career/` that is
// `Career/` on disk lands in the repository as `Career/`, not as a second folder.
export function locateNew(vault: string, path: string, note = true) {
  const parts = noteParts(vault, path, note);
  const root = realpathSync(vault);
  let folder = root;
  const missing = [];
  for (const part of parts.slice(0, -1)) {
    if (missing.length === 0 && lstatSync(join(folder, part), { throwIfNoEntry: false }) !== undefined) {
      const names = readdirSync(folder);
      const fold = (name: string) => name.normalize('NFC').toLowerCase();
      const onDisk = names.find((name) => name === part) ??
        names.find((name) => name.normalize('NFC') === part.normalize('NFC')) ??
        names.find((name) => fold(name) === fold(part)) ?? part;
      folder = realpathSync(join(folder, onDisk));
      if (folder !== root && !folder.startsWith(root + sep)) throw new Error(`${path} lies outside the vault`);
      if (!lstatSync(folder).isDirectory()) throw new Error(`${path}: ${relative(root, folder)} is not a folder`);
    } else missing.push(part);
  }
  const name = parts.at(-1);
  if (name === undefined) throw new Error(`not a note path inside the vault: ${path}`);
  return { root, folder, missing, name };
}

// The note's text and stat. A symlink or a second hard link is refused: the write replaces the file by a rename, which
// would turn the link into a copy.
function load(file: string, path: string) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (code(error) === 'ELOOP') throw new Error(`${path} is a symbolic link`);
    throw code(error) === 'ENOENT' ? missing(path) : error;
  }
  try {
    const before = fstatSync(fd, { bigint: true });
    // No link left, and the path is gone or holds another file: another writer replaced or removed the note between the
    // open and this stat. A file system that reports no link for the note itself is refused below.
    if (before.isFile() && before.nlink === 0n) {
      const now = lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!now || now.ino !== before.ino || now.dev !== before.dev) throw new ConflictError(`${path} changed while it was read; read it again`);
    }
    if (!before.isFile() || before.nlink !== 1n) throw new Error(`${path} is not a regular file with one link`);
    const bytes = readFileSync(fd);
    const after = stat(fstatSync(fd, { bigint: true }));
    if (!same(stat(before), after) || BigInt(bytes.length) !== after.size) {
      throw new ConflictError(`${path} changed while it was read; read it again`);
    }
    let text;
    try {
      // Fatal: a replacement character would change the bytes of the lines around it.
      text = decoder.decode(bytes);
    } catch {
      throw new Error(`${path} is not valid UTF-8`);
    }
    return { text, stat: after };
  } finally {
    closeSync(fd);
  }
}

export function read(vault: string, path: string): Snapshot {
  return { vault, path, ...load(locate(vault, path), path) };
}

function kindSpec(schema: Schema, kind: string) {
  const spec = Object.hasOwn(schema.kinds, kind) ? schema.kinds[kind] : undefined;
  if (spec === undefined) throw new Error(`unknown kind: ${kind}`);
  return spec;
}

function viewSpec(schema: Schema, view: string) {
  const spec = Object.hasOwn(schema.views, view) ? schema.views[view] : undefined;
  if (spec === undefined) throw new Error(`no view under the heading ${view}`);
  return spec;
}

// Each addition is one line that the note's structure keeps where it lands: a top-level `- ` list line with a source and
// no block id that opens no code block, or for the meeting kind a heading below the level of its heading, such as
// `## Meetings`. An ordered marker such as `2.` cannot interrupt a paragraph, so the line would join the user's text
// above it.
function validate(schema: Schema, { kind, text }: Addition) {
  const { meeting } = kindSpec(schema, kind);
  if (/[\r\n]/.test(text)) throw new Error(`a ${kind} line holds a line break: ${JSON.stringify(text)}`);
  // A lone surrogate would reach the note as U+FFFD, unlike the text append returns.
  if (!text.isWellFormed()) throw new Error(`a ${kind} line holds a lone surrogate: ${JSON.stringify(text)}`);
  if (meeting) {
    if (!new RegExp(`^#{${meeting.level},6} [^\\r\\n]*[^\\s#]$`).test(text) || / \^[A-Za-z0-9-]+$/.test(text)) {
      throw new Error(`a ${kind} line is a ${'#'.repeat(meeting.level)} heading without a block id: ${text}`);
    }
    return;
  }
  const line = parseLine(text);
  if (!line || line.indent !== '' || line.marker !== '-' || line.end !== '' || line.id !== undefined ||
    line.author !== 'agent' || /^(`{3,}|~{3,})/.test(line.text)) {
    throw new Error(`a ${kind} line is a top-level - list line with a (source: ...) and without a block id: ${text}`);
  }
}

// The holder of the lock file as its content names it; undefined when the file is gone. The inode and the content
// come from one open file, so they belong to the same lock.
function holder(file: string) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    if (code(error) === 'ENOENT') return undefined;
    throw error;
  }
  let text;
  let ino;
  try {
    ino = fstatSync(fd, { bigint: true }).ino;
    text = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  let pid;
  let host;
  try {
    ({ pid, host } = JSON.parse(text));
  } catch {}
  return { ino, pid: Number.isSafeInteger(pid) && pid > 0 ? (pid as number) : undefined, host: host as unknown };
}

// Only a lock of this host whose process is gone is dead. A lock of another host or of unknown content counts as held.
function dead(lock: ReturnType<typeof holder>) {
  if (lock?.pid === undefined || lock.host !== hostname()) return false;
  try {
    process.kill(lock.pid, 0);
    return false;
  } catch (error) {
    return code(error) === 'ESRCH';
  }
}

// Removes a dead lock. The break file lets one process at a time break, so a waiter never removes the lock that
// another waiter took after an earlier break. False when another process is breaking.
function breakLock(file: string, seen: NonNullable<ReturnType<typeof holder>>) {
  const breaker = `${file}.break`;
  try {
    closeSync(openSync(breaker, 'wx', 0o600));
  } catch (error) {
    if (code(error) === 'EEXIST') return false;
    throw error;
  }
  try {
    const now = holder(file);
    if (now?.ino === seen.ino && dead(now)) unlinkSync(file);
  } finally {
    unlinkSync(breaker);
  }
  return true;
}

// Takes the vault lock in the config folder and returns its release. The lock appears with its content by a hard link
// of a written and synced file, so it is never empty. A dead holder's lock is broken; a live one is waited for until
// `wait` ms. A lock of another host stays: a process in another pid namespace that shares the config folder looks dead
// from here, and breaking its lock would lose its write.
async function lock(home: string, wait: number) {
  if (!isAbsolute(home)) throw new Error(`the config folder must be an absolute path: ${home}`);
  const file = join(home, 'vault.lock');
  const mine = join(home, `.vault.lock.${process.pid}.${randomBytes(4).toString('hex')}`);
  // Created before the try, so a name another process took is never removed.
  const fd = openSync(mine, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const end = Date.now() + wait;
    for (;;) {
      try {
        linkSync(mine, file);
        break;
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
      }
      const lock = holder(file);
      if (lock && dead(lock) && breakLock(file, lock)) continue;
      if (Date.now() >= end) {
        if (lock && dead(lock)) {
          throw new LockError(`the vault lock ${file} of the ended process ${lock.pid} could not be broken: ` +
            `remove ${file}.break when no write runs`);
        }
        const who = lock?.pid === undefined ? 'an unknown process' : `process ${lock.pid} on ${String(lock.host)}`;
        throw new LockError(`the vault lock ${file} is held by ${who}; remove it if no write runs`);
      }
      await sleep(POLL_MS);
    }
  } finally {
    rmSync(mine, { force: true });
  }
  const ino = lstatSync(file, { bigint: true }).ino;
  return () => {
    // Only this write's lock: never one that another process took.
    if (holder(file)?.ino === ino) unlinkSync(file);
  };
}

const blank = (line: string) => line.trim() === '';

// The vault's real path, after a check that the config folder, which holds the lock, lies outside it.
export function outsideVault(home: string, vault: string) {
  const root = realpathSync(vault);
  const config = realpathSync(home);
  if (config === root || config.startsWith(root + sep)) throw new Error(`the config folder ${home} lies inside the vault`);
  return root;
}

// The block ids of a note's text.
const noteIds = (text: string) =>
  new Set([...text.matchAll(/ \^([A-Za-z0-9-]+)[ \t]*\r?$/gm)].flatMap((match) => (match[1] === undefined ? [] : [match[1]])));
// A new block id of the prefix that `ids` does not hold, added to `ids`.
function newId(prefix: string, ids: Set<string>) {
  let id;
  do {
    id = prefix + Array.from({ length: ID_LENGTH }, () => randomInt(36).toString(36)).join('');
  } while (ids.has(id));
  ids.add(id);
  return id;
}

// The text of a new note with a new block id at the end of each of its records (records.ts), as an added line gets one.
function withIds(schema: Schema, path: string, text: string) {
  const rows = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const ids = noteIds(text);
  const given: string[] = [];
  for (const item of records(schema, parse(text), path)) {
    const row = rows[item.line - 1] ?? '';
    const end = /\r?\n$/.exec(row)?.[0] ?? '';
    const id = newId(kindSpec(schema, item.kind).prefix, ids);
    rows[item.line - 1] = `${row.slice(0, row.length - end.length).replace(/[ \t]+$/, '')} ^${id}${end}`;
    given.push(id);
  }
  return { text: rows.join(''), ids: given };
}

// The note's text with the additions under their headings, and each added line with its id and line number.
function insert(schema: Schema, text: string, path: string, additions: Addition[]) {
  let lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n';
  const ids = noteIds(text);
  const added: { id: string; at: number; text: string }[] = [];
  for (const { kind, text: body } of additions) {
    const { prefix, heading, meeting } = kindSpec(schema, kind);
    const id = newId(prefix, ids);
    const note = parse(lines.join(''));
    if (note.front && 'error' in note.front) throw new Error(`${path}: its front matter is broken: ${note.front.error}`);
    // Each section's heading index in `lines`.
    let at = (note.front?.lines.length ?? 0) + note.lines.length;
    const sections = note.sections.map((section) => {
      const start = at;
      at += 1 + section.lines.length;
      return { ...section, start };
    });
    const line = `${body} ^${id}`;
    const section = sections.find((s) => s.level === 2 && s.title === heading);
    let pos;
    let block;
    if (section === undefined) {
      pos = lines.length;
      block = [...(pos > 0 && !blank(lines[pos - 1] ?? '') ? [eol] : []), `## ${heading}${eol}`, eol, line + eol];
    } else {
      // A list line goes after the section's own lines, before its subsections; a meeting after its subsections.
      let end = section.start + 1 + section.lines.length;
      if (meeting) end = sections.find((s) => s.start > section.start && s.level <= 2)?.start ?? lines.length;
      pos = end;
      while (pos > section.start + 1 && blank(lines[pos - 1] ?? '')) pos--;
      // Under a heading with only blank lines, after its first blank line.
      if (pos === section.start + 1 && pos < end) pos++;
      block = [...(meeting && pos > section.start + 1 && !blank(lines[pos - 1] ?? '') ? [eol] : []), line + eol];
    }
    // A code block that never closes runs past every heading, so a line after the last heading would be code.
    if (note.fence && sections.every((s) => s.start < pos)) {
      throw new Error(`${path} ends inside a code block that never closes: close it first`);
    }
    // A last line without a line ending gets one before a line follows it.
    const tail = pos > 0 ? lines[pos - 1] : undefined;
    if (pos === lines.length && tail !== undefined && !tail.endsWith('\n')) lines[pos - 1] = tail + eol;
    lines = [...lines.slice(0, pos), ...block, ...lines.slice(pos)];
    for (const entry of added) if (entry.at >= pos) entry.at += block.length;
    added.push({ id, at: pos + block.length - 1, text: line });
  }
  return { text: lines.join(''), added: added.map(({ id, at, text }): Added => ({ id, line: at + 1, text })) };
}

// Replaces the note by a temporary file of its mode and a rename, after a last check that it is still the note read.
// Known limit: a save by an editor or a sync client between that check and the rename is lost, as no editor honors
// the lock.
function replace(file: string, path: string, text: string, read: Stat) {
  const temp = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  const changed = () => {
    const now = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    return !now || !same(stat(now), read);
  };
  const conflict = () => new ConflictError(`${path} changed while it was written; read it again`);
  // Exclusive create at mode 0600, before the try, so a name another process took is never removed.
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      fchmodSync(fd, Number(read.mode & 0o7777n));
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (changed()) throw conflict();
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

// The record of a batch, which its commit subject states: its client, op, and the ids of an append, a supersede (the
// old line's, then the new one's) or a batch of several notes.
type Batch = { client: string } & (
  | { op: 'append' | 'supersede' | Multi; ids: string[] }
  | { op: 'view' | 'move' | 'forget' | 'source' | 'rewrite' }
);
// The commit subject of a batch, `<client>: <op>` and what it did; the note's path follows it, but for a forget, whose
// subject names no path. So `git log` of the vault is the record of the batches.
const subject = (batch: Batch) => batch.op === 'append' ? `${batch.client}: append ${batch.ids.join(' ')} to ` :
  batch.op === 'supersede' ? `${batch.client}: supersede ${batch.ids[0]} by ${batch.ids[1]} in ` :
  isMulti(batch.op) && 'ids' in batch ? `${batch.client}: ${batch.op}${batch.ids.length > 0 ? ` ${batch.ids.join(' ')}` : ''} in ` :
  batch.op === 'forget' ? `${batch.client}: forget a person` :
  `${batch.client}: ${batch.op} `;

// The note as read now, which must still be the snapshot. Throws ConflictError when the note changed after the
// snapshot was read, and for a write an error for a read-only note.
function current(file: string, snapshot: Snapshot, write: boolean) {
  const note = snapshot.path;
  const now = load(file, note);
  if (!same(now.stat, snapshot.stat) || now.text !== snapshot.text) {
    throw new ConflictError(`${note} changed after it was read; read it again`);
  }
  // The rename needs no write access to the note, so a note the user made read-only is refused here.
  try {
    if (write) accessSync(file, constants.W_OK);
  } catch {
    throw new Error(`${note} is read-only`);
  }
  return now;
}

// The change of one note of a batch, checked against the note as it is: the note's path in the repository, through the
// real folders as git does not follow a symbolic link; its text before, undefined for a new note, and after; the lines it
// adds; `put`, the write itself, which runs after git's checks; `keep` for a write that stays out of git, when that is
// known before git is asked. A note the step deletes has an empty `text`.
type Step = { path: string; text: string; added: Added[]; put: () => void; keep?: true };

// The record of a batch of these steps by `client`, for its commit subject.
function recordOf(op: Op, client: string, steps: Step[]): Batch {
  if (op === 'view' || op === 'move' || op === 'forget' || op === 'source' || op === 'rewrite') return { client, op };
  return { client, op, ids: steps.flatMap((step) => step.added.map((entry) => entry.id)) };
}

// The schema's guard of a batch, given the vault's real path `root`, then the refused folders: a note whose path, as it
// lands through the real folders, starts with a refused folder in any case takes no write, such as through a link or
// in another case. In a vault that keeps no personal data, `noPersonal`, the folder of person notes is
// refused the same way, except to a forget, which removes such a note.
function fence(schema: Schema, root: string, notes: string[], noPersonal: ReturnType<typeof keepsNoPersonalData>, op: Op) {
  schema.guard(root);
  const people = op === 'forget' ? undefined : noPersonal?.folder;
  if (schema.refused.length === 0 && people === undefined) return;
  const fold = (name: string) => name.normalize('NFC').toLowerCase();
  const refused = new Set(schema.refused.map(fold));
  for (const note of notes) {
    const { folder, missing, name } = locateNew(root, note);
    const top = relative(root, join(folder, ...missing, name)).split(sep)[0] ?? '';
    if (refused.has(fold(top))) throw new Error(`${note} lands in ${top}/, a folder the vault's schema.json refuses writes to`);
    if (people !== undefined && fold(top) === fold(people)) {
      throw new Error(`${note} is a person note in ${top}/, and this vault keeps no personal data: write it in your personal vault`);
    }
  }
}

// Runs a batch on the notes `steps` returns, `note` naming them in an error. `texts(root)`, given the vault's real
// path, returns the new lines the screen reads; `validate` throws for a change the gateway refuses by its shape;
// `steps(write)` checks the notes and returns their changes, none when nothing changes. Under the lock, git's checks
// run before the writes, and the batch is committed to the vault's git repository, one commit for all its notes that
// git may hold (git.ts), whose subject is the batch's record; a batch without a commit, such as in a vault without a
// repository, leaves no record. When a note write fails after earlier ones landed, the batch commits those and throws
// an error that names the rest; when the first fails, it writes nothing. Known limit: a crash between a note write and
// the commit leaves the note uncommitted, until the user's-edits commit of the next batch that writes that note takes
// it in (git.ts). In a vault whose config names the shared profile, or the team one on a review branch (git.ts review,
// which refuses the remote's default branch before git writes anything), the branch's upstream is merged after git's checks,
// and the notes read again, before the writes, and the branch pushed after the commit (git.ts pull, push): a merge
// conflict, or a line the merged rules.md refuses, throws ConflictError and writes nothing; a failed fetch or push goes
// to stderr, and the batch stands. A note the caller read before a merge changed it conflicts. Throws RuleError, and
// writes nothing to the vault, when a line breaks a rule of the screen, such as a contact detail in a vault that keeps no personal data; ConflictError, and writes nothing, when a note changed after it was read or, for a create, exists;
// LockError when the lock stays held for `wait` ms; an error, and writes nothing, when the schema is not valid
// (checkSchema), its guard throws or one of `targets`, the batch's notes, lands in a refused folder or, in a vault
// whose schema keeps no personal data, in the folder of person notes (fence), before the screen or under
// the lock; an error that names the note when its commit
// failed. A dry run runs the checks of the lines and the notes without the lock and returns the steps' lines. It checks
// no write access (lock, a read-only note) and writes no note, folder or commit. With `drop`, a line the screen finds is
// left out instead: `drop` takes the found texts with their rules, removes their lines and says how many it removed and
// whether any write is left; the texts are read and screened again until the screen finds none; a batch with no write
// left writes nothing. A found text whose line `drop` cannot remove refuses the batch.
// A shared or team vault's pull or push that failed: the batch stands, its commits stay local and the next batch's push
// takes them along.
const unsynced = (step: 'pull' | 'push', reason: string) =>
  process.stderr.write(`cvault: the ${step} of the vault failed, so its commits stay local: ${reason}\n`);

async function batch(
  schema: Schema, home: string, vault: string, note: string, targets: string[], op: Op, texts: (root: string) => string[],
  { client, wait = WAIT_MS, gitTimeout = GIT_TIMEOUT_MS, dryRun }: Options,
  validate: () => void, steps: (write: boolean, root: string) => Step[],
  drop?: (found: Map<string, string>, root: string) => { removed: number; left: boolean },
) {
  checkSchema(schema);
  const root = outsideVault(home, vault);
  const profile = profileOf(home);
  const noPersonal = keepsNoPersonalData(schema);
  fence(schema, root, targets, noPersonal, op);
  // Before the validation, whose errors quote the text.
  let found;
  for (;;) {
    const all = breaking(rules(root), texts(root), noPersonal !== undefined);
    found = all.values().next().value;
    if (found && drop) {
      const { removed, left: more } = drop(new Map([...all].map(([text, { rule }]) => [text, rule])), root);
      if (removed > 0) {
        if (more) continue;
        return [];
      }
    }
    break;
  }
  if (found) throw new RuleError(found.rule, found.reason);
  validate();
  if (dryRun) {
    // The screen of the user's edits the write would commit first (git.ts prepare), so a preview refuses as the write would.
    if (op !== 'forget') screenUserEdits(root, targets, gitTimeout, userEdits(root, noPersonal !== undefined));
    return steps(false, root).flatMap((step) => step.added);
  }
  const shared = profile === 'shared';
  const release = await lock(home, wait);
  let result;
  try {
    // Again under the lock: a change, such as a repointed vault or folder link, made while the batch waited for it.
    const locked = outsideVault(home, vault);
    fence(schema, locked, targets, noPersonal, op);
    let list = steps(true, locked);
    if (list.length === 0) return [];
    // A team batch's review branch, before git writes anything: a batch on the remote's default branch writes nothing.
    let branch;
    try {
      branch = profile === 'team' ? review(locked, gitTimeout) : undefined;
    } catch (error) {
      throw new Error(`${note}: ${(error as Error).message}; the batch wrote nothing`);
    }
    // Before the write, so an error of git writes nothing.
    let prepared = list.some((step) => step.keep) ? undefined :
      prepare(locked, list.map((step) => step.path), client, op, gitTimeout, userEdits(locked, noPersonal !== undefined));
    const synced = (shared || branch !== undefined) && prepared !== undefined;
    // A review branch without an upstream has nothing to merge: its first push makes it.
    if (synced && prepared && (shared || branch?.upstream)) {
      const { merged, failed, conflicts } = pull(prepared);
      if (conflicts) {
        throw new ConflictError(`${note}: merging the upstream branch conflicts in ${conflicts.join(', ')}; the merge was aborted and the batch wrote nothing: merge it by hand and run again`);
      }
      if (failed !== undefined) unsynced('pull', failed);
      // The merge may have changed the notes, folders, rules and ignore rules: the fence, the screen, the steps and the
      // commit's paths read them again, and a note read before the batch conflicts.
      if (merged) {
        fence(schema, locked, targets, noPersonal, op);
        if (breaking(rules(locked), texts(locked), noPersonal !== undefined).size > 0) {
          throw new ConflictError(`${note}: the merged rules.md refuses a line of the batch, which wrote nothing: run it again`);
        }
        list = steps(true, locked);
        prepared = prepare(locked, list.map((step) => step.path), client, op, gitTimeout, userEdits(locked, noPersonal !== undefined));
        if (!prepared) throw new Error(`${note}: the merge left the repository unable to commit, and the batch wrote nothing: check git status`);
      }
    }
    // The pull request review is a rewrite's guard: it sees only what git commits.
    const out = op === 'rewrite' ? list.filter((step) => !prepared?.kept.includes(step.path)).map((step) => step.path) : [];
    if (out.length > 0) {
      throw new Error(`${out.join(', ')}: a rewrite edits and keeps lines only in notes git commits, for the pull request review to see them; the batch wrote nothing`);
    }
    let done = 0;
    let stopped: unknown;
    try {
      for (const step of list) {
        step.put();
        done++;
      }
    } catch (error) {
      // The notes stay as they were: the caller gets the write's error, such as a ConflictError.
      if (done === 0) throw error;
      stopped = error;
    }
    const landed = list.slice(0, done);
    const failures = [];
    if (stopped !== undefined) {
      failures.push({ error: stopped as Error, what: `${list.slice(done).map((step) => step.path).join(', ')} stayed as they were` });
    }
    // Only the notes git may hold, in the commit and in its subject: a note kept out of git stays out of both.
    const paths = new Set(landed.map((step) => step.path));
    const committed = prepared?.kept.filter((path) => paths.has(path)) ?? [];
    if (committed.length > 0) {
      const record = subject(recordOf(op, client, landed));
      try {
        commit({ ...prepared!, kept: committed }, op === 'forget' ? record : `${record}${committed.join(', ')}`);
      } catch (error) {
        failures.push({ error: error as Error, what: 'not committed' });
      }
    }
    // A batch whose commit failed pushes nothing: its writes are not in the branch.
    if (synced && prepared && failures.every(({ what }) => what !== 'not committed')) {
      const failed = push(prepared, branch);
      if (failed !== undefined) unsynced('push', failed);
    }
    result = { added: landed.flatMap((step) => step.added), landed, failures };
  } finally {
    release();
  }
  const { added, landed, failures } = result;
  if (failures[0] !== undefined) {
    const what = failures.map(({ error, what }) => `${what}: ${error.message}`).join('; ');
    const done = op === 'append' ? `${added.map((entry) => entry.id).join(' ')} were written` :
      isMulti(op) ? `${landed.map((step) => step.path).join(', ')} were written` : `the ${op} was written`;
    throw new Error(`${note}: ${done} but ${what}`, { cause: failures[0].error });
  }
  return added;
}

const checkClient = (client: string) => {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(client)) {
    throw new Error(`a client is a name of lowercase letters, digits and dashes: ${JSON.stringify(client)}`);
  }
};

// Appends the lines to the note of the snapshot, each under its kind's heading with a new block id, and returns them.
// `home` is the config folder ($CVAULT_HOME), which holds the vault lock. Throws RuleError, and writes nothing to
// the vault, when a line breaks a rule of the screen; an error, and writes nothing, for a note the lines cannot go into.
// The rest is the batch's (batch).
export async function append(schema: Schema, home: string, snapshot: Snapshot, additions: Addition[], options: Options) {
  checkClient(options.client);
  // Copies: a later change to the caller's objects changes none of the lines.
  const given = additions.map(({ kind, text }): Addition => ({ kind, text }));
  const note = snapshot.path;
  if (given.length === 0) return [];
  locate(snapshot.vault, note);
  return batch(schema, home, snapshot.vault, note, [note], 'append',
    () => given.map((item) => item.text),
    options,
    () => given.forEach((item) => validate(schema, item)),
    (write, root) => {
      const file = locate(root, note);
      const now = current(file, snapshot, write);
      const { text, added } = insert(schema, now.text, note, given);
      const path = relative(root, file).split(sep).join('/');
      return [{ path, text, added, put: () => replace(file, note, text, now.stat) }];
    });
}

// The lines of a text that the screen reads, and its check: one line of well-formed text each.
const textLines = (text: string) => text.split(/\r?\n/);
function wellFormed(what: string, text: string) {
  // A lone surrogate would reach the note as U+FFFD, unlike the text written.
  if (!text.isWellFormed()) throw new Error(`${what} holds a lone surrogate`);
}

// Writes a new note `file` with `bytes` and `mode` by an exclusive create, after making the `missing` folders below
// `folder` one by one; `path` names it in an error. A failure removes only what this write made.
function putNew(folder: string, missing: string[], file: string, bytes: string, mode: number, path: string) {
  const made: string[] = [];
  let fd: number | undefined;
  try {
    for (const part of missing) {
      const dir = join(made.at(-1) ?? folder, part);
      // Fails on a folder another process made meanwhile, which could be a symbolic link.
      mkdirSync(dir, 0o755);
      made.push(dir);
    }
    fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
    try {
      fchmodSync(fd, mode);
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (fd !== undefined) rmSync(file, { force: true });
    for (const dir of made.reverse()) {
      try {
        rmdirSync(dir);
      } catch {}
    }
    if (code(error) === 'EEXIST') throw new ConflictError(`${path} or a folder of its path appeared while it was written`);
    throw error;
  }
}

// A line a section may hold: no heading of level 1 or 2, which would end the section; no fence, which could
// run past it; no setext underline or thematic break, which would turn the line above into a heading or end a list.
export const breaksSection = (line: string) =>
  /^ {0,3}#{1,2}(?:[ \t]|$)/.test(line) || /^ {0,3}(`{3,}|~{3,})/.test(line) || /^ {0,3}([-=*_])(?:[ \t]*\1)*[ \t]*$/.test(line);

// Why lines under the named `## ` heading of a view placed `at: heading` break its form, as `heading` or `lines[<i>]`
// with the reason, or undefined. The heading's text has the view's heading form `title`; the heading has no block id,
// trailing blank or closing #s, and is no record kind's heading, whose section holds records. Each line has the view's
// line form and is no heading row, section break or line with a block id.
export function namedViewIssue(schema: Schema, view: string, heading: string, lines: string[]) {
  const { line: form, place } = viewSpec(schema, view);
  if (!('title' in place)) return `the view ${view} is not placed at a heading a write names`;
  if (!/^## [^\s#]/.test(heading) || bare(heading) !== heading || /\s#+$/.test(heading) || !place.title.test(heading.slice(3))) {
    return `heading is no ## heading whose text has the heading form of the view ${view}, or holds a block id, a trailing blank or closing #s`;
  }
  if (Object.values(schema.kinds).some((spec) => `## ${spec.heading}` === heading)) {
    return `heading is the heading of a record kind, whose section holds records: ${heading.slice(3)}`;
  }
  const bad = lines.findIndex((line) => !form.test(line) || bare(line) !== line || breaksSection(line) || /^ {0,3}#{1,6}(\s|$)/.test(line));
  return bad < 0 ? undefined : `lines[${bad}] is not of the form of the view ${view}, or is a heading, holds a block id or a trailing blank`;
}

// A supersede of one line of the record kind `kind`, such as a decision: its block id, 1-based line number and text
// before and after, each with its line ending; and the new line. `check` throws for a supersede that is no longer the
// one computed before the lock.
export type Supersede = {
  kind: string; id: string; line: number; before: string; after: string; text: string; check: () => void;
};

// Replaces the line `line` of the snapshot's note, which must be `before` and hold ` ^<id>`, by `after`, and adds the
// new line under the note's first heading of its kind, such as `## Decisions`, with a new block id: every other byte of
// the note stays. It returns the old line, then the new one, each with its line number after the write. Under the lock,
// `check` runs before git's checks, so what is written is what was checked. The screen reads the old line after the edit and the new line. The rest is the batch's (batch); a dry run runs
// `check` and writes nothing.
export async function supersede(
  schema: Schema, home: string, snapshot: Snapshot, change: Supersede, options: Options,
): Promise<[Added, Added]> {
  checkClient(options.client);
  const note = snapshot.path;
  locate(snapshot.vault, note);
  const { kind, id, line, before, after, text, check } = change;
  const edited = after.replace(/\r?\n$/, '');
  const item: Addition = { kind, text };
  const added = await batch(schema, home, snapshot.vault, note, [note], 'supersede',
    () => [edited, text],
    options,
    () => {
      const { prefix } = kindSpec(schema, kind);
      if (!new RegExp(`^${prefix}[0-9a-z]{${ID_LENGTH}}$`).test(id)) throw new Error(`a supersede takes a ${kind}'s block id, such as ${prefix}1a2b3c: ${id}`);
      const ends = (row: string) => row.endsWith(` ^${id}${row.slice(row.trimEnd().length)}`);
      if (!ends(before) || !ends(after.replace(/\r?\n$/, '')) || /[\r\n]/.test(edited) || !edited.isWellFormed()) {
        throw new Error(`a supersede changes one line that holds ^${id}`);
      }
      validate(schema, item);
    },
    (write, root) => {
      const file = locate(root, note);
      const now = current(file, snapshot, write);
      const lines: string[] = now.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
      if (lines[line - 1] !== before) throw new ConflictError(`${note}:${line} is not the line to supersede; read it again`);
      check();
      const changed = [...lines.slice(0, line - 1), after, ...lines.slice(line)].join('');
      const { text: final, added: [next] } = insert(schema, changed, note, [item]);
      if (next === undefined) throw new Error(`${note}: insert returned no line`);
      // The old line's number after the new line above it, when insert put it there.
      const old = { id, line: next.line <= line ? line + 1 : line, text: edited };
      const path = relative(root, file).split(sep).join('/');
      return [{
        path, text: final, added: [old, next], put: () => replace(file, note, final, now.stat),
      }];
    });
  const [old, next] = added;
  if (old === undefined || next === undefined) throw new Error(`${note}: supersede returned fewer than two lines`);
  return [old, next];
}

// The first rule a user's edit of the note at `path` breaks, given its text and HEAD's, by the rules of the vault `root`,
// and whether a new line holds a likely secret or contact detail, which no rule waives: the screen reads the lines HEAD
// does not hold. rules.md and goals.md at the root, which name the rules, are screened for secrets and contact details
// only, as the rules audit leaves them out of its rule check.
function editBreaks(root: string, contacts: boolean) {
  const ruleSet = rules(root);
  return (path: string, text: string, head: string | undefined) => {
    const held = new Set((head ?? '').split(/\r?\n/));
    const named = path === 'rules.md' || path === 'goals.md';
    const lines = text.split(/\r?\n/).filter((line) => !held.has(line));
    const hit = breaking(named ? [] : ruleSet, lines, contacts).values().next().value;
    return hit && { ...hit, exposes: breaking([], lines, contacts).size > 0 };
  };
}

// The screen of the user's edits a batch commits before its write (git.ts prepare): a note whose new lines break a
// rule refuses the batch with RuleError, which names the note and the rule, never the line.
function userEdits(root: string, contacts: boolean) {
  const breaks = editBreaks(root, contacts);
  return (path: string, text: string, head: string | undefined) => {
    const hit = breaks(path, text, head);
    if (hit === undefined) return;
    // Only a rule of rules.md is the user's to waive: a secret or a contact detail must leave the note.
    const fix = hit.exposes ? `remove each line with a likely secret or contact detail from ${path} and run again` : 'fix them, or commit them yourself';
    throw new RuleError(hit.rule, `${path}: your own edits there ${hit.reason}; the batch wrote nothing: ${fix}`);
  };
}

// Commits the edits of a session that ended, the user's and the agent's, under the vault lock: each changed, new or
// removed note of the vault that git may hold, in one commit `<client>: session edits in <paths>`, as a batch commits
// the user's edits before it writes (git.ts commitSessionEdits). Raw notes in inbox/ and archive/, and person notes in
// a vault that keeps no personal data, stay out, as no batch commits them. The screen reads each note's lines that
// HEAD does not hold: a note with a line that breaks a rule stays uncommitted, and stderr names it and the rule.
// rules.md and goals.md at the root, which name the rules, are screened for secrets and contact details only, as the
// rules audit leaves them out of its rule check.
// Returns the paths committed: none when no note changed, as then it takes no lock and reads no schema.json; or when
// the repository gets no commit, as in a vault without one or without a valid schema.json. A team vault commits only
// on a review branch (git.ts review, by the remote's default branch as last recorded, with no network call): off it,
// as on the default branch, the edits stay as they are. It pushes nothing: the next batch's push takes the commit
// along. The next run commits what stayed. Throws LockError when the lock stays held for `wait` ms.
export async function commitSession(home: string, vault: string, { client, wait = WAIT_MS, gitTimeout = GIT_TIMEOUT_MS }: Options) {
  checkClient(client);
  if (changedNotes(outsideVault(home, vault), gitTimeout, RAW_FOLDERS).length === 0) return [];
  const release = await lock(home, wait);
  try {
    // Only now, under the lock, so a schema.json changed while the run waited counts.
    const scope = sessionScope(home, vault, gitTimeout);
    if (scope === undefined) return [];
    const root = outsideVault(home, vault);
    if (!onSessionBranch(home, root, gitTimeout)) return [];
    const breaks = editBreaks(root, scope.contacts);
    const screened = (path: string, text: string, head: string | undefined) => {
      const hit = breaks(path, text, head);
      if (hit) process.stderr.write(`cvault: ${path} stays uncommitted: ${hit.reason}\n`);
      return hit === undefined;
    };
    return commitSessionEdits(root, client, gitTimeout, scope.leave, screened);
  } finally {
    release();
  }
}

// Rewrites existing notes in place in one batch `rewrite`, only in a team vault on its review branch, where the pull
// request review guards the edit: `edit(note, text, read)` returns a note's new text from its text as read, under the
// lock, where `read(other)` gives the text of a note of `kept`, which holds lines an edit removes; `texts()` the new lines
// the screen reads. A batch that changes a note commits each note of `kept` with it, the user's state of it first (git.ts
// prepare), so the removed lines are in the history it pushes. Each note must exist, as its path lands on disk (ops.ts rewriteNotes). It
// checks the review branch before a dry run too, so a preview on the default branch is refused as the write would be.
// Returns each note it changes with its text before and after. Throws, and writes nothing, in another profile, without
// a repository and off a review branch (git.ts review), and for a note git does not commit, such as an ignored one;
// ConflictError, and writes nothing, for a note that changed after its first read; the rest is the batch's (batch).
export async function rewrite(
  schema: Schema, home: string, vault: string, notes: string[], kept: string[],
  edit: (note: string, text: string, read: (other: string) => string) => string, texts: () => string[], options: Options,
) {
  checkClient(options.client);
  const profile = profileOf(home);
  if (profile !== 'team') throw new Error(`a rewrite edits notes in place only in a team vault on its review branch, and this vault's profile is ${profile}`);
  if (review(outsideVault(home, vault), options.gitTimeout ?? GIT_TIMEOUT_MS) === undefined) {
    throw new Error('a rewrite edits notes in place only in a team vault on its review branch, and the vault has no repository');
  }
  // The notes as first read: a note that differs under the lock, such as by the merge of the upstream branch, conflicts,
  // so a rewrite never replaces lines nobody previewed.
  const first = new Map(notes.map((note) => [note, load(locate(outsideVault(home, vault), note), note).text]));
  const changes: { note: string; before: string; after: string }[] = [];
  await batch(schema, home, vault, notes.join(', '), [...notes, ...kept], 'rewrite', texts, options, () => {}, (write, root) => {
    changes.length = 0;
    const others = new Map(kept.map((note) => {
      const file = locate(root, note);
      return [note, { path: relative(root, file).split(sep).join('/'), text: load(file, note).text }];
    }));
    const read = (other: string) => others.get(other)?.text ?? '';
    const edited = notes.flatMap((note): Step[] => {
      const file = locate(root, note);
      const now = load(file, note);
      if (now.text !== first.get(note)) throw new ConflictError(`${note} changed after it was read; preview the rewrite again`);
      if (write) {
        try {
          accessSync(file, constants.W_OK);
        } catch {
          throw new Error(`${note} is read-only`);
        }
      }
      const text = edit(note, now.text, read);
      if (text === now.text) return [];
      const path = relative(root, file).split(sep).join('/');
      changes.push({ note: path, before: now.text, after: text });
      return [{ path, text, added: [], put: () => replace(file, note, text, now.stat) }];
    });
    if (edited.length === 0) return [];
    return [...edited, ...[...others.values()].map(({ path, text }) => ({ path, text, added: [], put: () => {} }))];
  });
  return changes;
}

// Raw notes, which no batch commits.
const RAW_FOLDERS = ['inbox', 'archive'];

// What a session commit of the vault leaves out and whether it screens contact details, or undefined when no note
// changed, as then it reads no schema.json, or without a valid schema.json, which the next batch reports, as the
// person folder is not known.
function sessionScope(home: string, vault: string, gitTimeout: number) {
  const root = outsideVault(home, vault);
  if (changedNotes(root, gitTimeout, RAW_FOLDERS).length === 0) return undefined;
  let schema;
  try {
    schema = loadSchema(root);
  } catch {
    return undefined;
  }
  const people = keepsNoPersonalData(schema)?.folder;
  const leave = [...RAW_FOLDERS, ...(people === undefined ? [] : [people.normalize('NFC').toLowerCase()])];
  return { leave, contacts: keepsNoPersonalData(schema) !== undefined };
}

// Whether a session commit may commit in the vault `root`: outside a team vault always, in one only on a review branch.
function onSessionBranch(home: string, root: string, gitTimeout: number) {
  if (profileOf(home) !== 'team') return true;
  try {
    return review(root, gitTimeout, true) !== undefined;
  } catch {
    return false;
  }
}

// The notes a session commit holds back now for a rule, each with the rule's name, never the line: its screen of the
// notes it would take, read without the lock and committing nothing. None where it would commit nothing, as with the
// config's sessions key off, where no session end starts one.
export function heldBack(home: string, vault: string, gitTimeout = GIT_TIMEOUT_MS) {
  if (readConfig(home)?.sessions === 'off') return [];
  const scope = sessionScope(home, vault, gitTimeout);
  const root = outsideVault(home, vault);
  if (scope === undefined || !onSessionBranch(home, root, gitTimeout)) return [];
  const breaks = editBreaks(root, scope.contacts);
  const held: { note: string; rule: string }[] = [];
  commitSessionEdits(root, 'cvault', gitTimeout, scope.leave, (path, text, head) => {
    const hit = breaks(path, text, head);
    if (hit) held.push({ note: path, rule: hit.rule });
    return hit === undefined;
  }, true);
  return held;
}

// Removes the note, after a last check that it is still the note read, as `replace` checks.
function remove(file: string, path: string, read: Stat) {
  if (!same(stat(lstatSync(file, { bigint: true })), read)) throw new ConflictError(`${path} changed while it was written; read it again`);
  unlinkSync(file);
}

// Forgets a person: deletes the person note of the snapshot, in one batch and one commit whose subject names no person or
// path. A note that changed after its snapshot refuses the forget
// (ConflictError) and writes nothing. The rest is the batch's (batch).
export async function forget(schema: Schema, home: string, vault: string, snapshot: Snapshot, options: Options) {
  checkClient(options.client);
  locate(vault, snapshot.path);
  return batch(schema, home, vault, 'the forget', [snapshot.path], 'forget', () => [], options, () => {},
    (write, root) => {
      const file = locate(root, snapshot.path);
      const now = current(file, snapshot, write);
      const path = relative(root, file).split(sep).join('/');
      return [{ path, text: '', added: [], put: () => remove(file, snapshot.path, now.stat) }];
    });
}

// Adds a source: a new file of the UTF-8 `text` at `to`, `<folder>/<name>` or `<folder>/<sub>/<name>`, where
// `<folder>` is a folder the vault's schema.json refuses writes to, such as sources/: no note write lands there, and
// this write only adds a file, never replacing one. It refuses a name its folder holds in any case or Unicode
// normalization, or a missing folder on its way with such a twin, and a path through a symbolic link, under the lock.
// The screen reads the path and each line of the text. One batch `source`, committed as `<client>: source <path>` and
// synced as any batch (batch). A vault that keeps no personal data takes no source in its folder of person notes.
// Returns the path written, with its folders as the vault names them. Throws ConflictError, and writes nothing, for a
// name that exists; an error for a path it refuses.
export async function addSource(schema: Schema, home: string, vault: string, to: string, text: string, options: Options) {
  checkClient(options.client);
  const parts = noteParts(vault, to, false);
  if (parts.length < 2 || parts.length > 3) throw new Error(`a source goes into a refused folder, as <folder>/<name> or <folder>/<sub>/<name>: ${to}`);
  const fold = (name: string) => name.normalize('NFC').toLowerCase();
  const refused = new Set(schema.refused.map(fold));
  const people = keepsNoPersonalData(schema)?.folder;
  let written = to;
  await batch(schema, home, vault, to, [], 'source', () => [to, ...textLines(text)], options,
    () => wellFormed(to, text),
    (_write, root) => {
      throughLink(root, to, false);
      const { folder, missing, name } = locateNew(root, to, false);
      const file = join(folder, ...missing, name);
      const path = relative(root, file).split(sep).join('/');
      const top = path.split('/')[0] ?? '';
      if (!refused.has(fold(top))) throw new Error(`${to} lands in ${top}/, a folder the vault's schema.json does not refuse: a source goes into a refused folder`);
      if (people !== undefined && fold(top) === fold(people)) {
        throw new Error(`${to} is in ${top}/, the folder of person notes, and this vault keeps no personal data: write it in your personal vault`);
      }
      // The first part that is missing, a folder or the file itself, must have no twin in its folder on disk.
      const next = missing[0] ?? name;
      if (readdirSync(folder).some((each) => fold(each) === fold(next))) {
        throw new ConflictError(missing.length === 0 ? `${to} exists, in this or another case: a source never replaces a file` :
          `${to}: its folder ${next} exists in another case: write the source into the folder as it is named`);
      }
      written = path;
      return [{ path, text, added: [], put: () => putNew(folder, missing, file, text, 0o644, to) }];
    });
  return written;
}

// One write of a batch of several notes (writeNotes). `fresh` is the text a missing note starts as.
// - append: record lines, each under its kind's heading with a new block id; a line the section holds is skipped.
// - meeting: a record of the schema's meeting kind, such as a `### HH:MM title` meeting of a daily note, with a new block
//   id, unless the note has it, and its outcome lines under it, each with its source and without an id; a line the
//   meeting holds is skipped.
// - create: a new note of the text; a note that starts with the text stays as it is, one with other text is refused.
// - view: lines of a view of the schema, without block ids (viewText), under `heading`, a `## ` heading line, for a view
//   placed `at: heading` and only there. `screen`, when given, names the lines of
//   the view the screen reads, such as the daily review's lines from the plan, and leaves out those it copies from
//   notes the screen passed or names from rules.md; each must be one of its lines.
export type NoteWrite = { note: string; fresh?: string } & (
  | { kind: 'append'; additions: Addition[] }
  | { kind: 'meeting'; heading: string; lines: string[] }
  | { kind: 'create'; text: string }
  | { kind: 'view'; view: string; lines: string[]; screen?: string[]; heading?: string }
);
// The guard of a batch: `check`, under the lock, throws for a change that is no longer the one computed before it.
export type Guard = { check: () => void };

// The note's text with the lines of the view by its placement (schema.ts): at the note's end, after a blank line, as a
// section of its heading; under the write's `heading`, once each, the heading added at the note's end when missing; or
// under its heading path, once each, within `max` lines unless the user grew it, and `empty` only to start it.
function viewText(schema: Schema, note: string, text: string, view: string, lines: string[], heading?: string) {
  const { place } = viewSpec(schema, view);
  if ('at' in place && place.at === 'heading') return addLines(note, text, [heading as string], lines, true);
  if ('at' in place) {
    if (fenced(rowsOf(text))) throw new Error(`${note} ends inside a code fence that never closes; close it and run again`);
    return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}\n## ${view}\n\n${lines.join('\n')}\n`;
  }
  const { under, empty, max } = place;
  const held = sectionRows(text, under);
  if (held === undefined) return addLines(note, text, under, lines.length === 0 && empty !== undefined ? [empty] : lines);
  const items = held.filter((row) => row.startsWith('- '));
  const count = items.length + unheld(items, lines).length;
  if (max !== undefined && count > max.lines && count > items.length) {
    throw new Error(`${note} would hold ${count} ${view.toLowerCase()} lines: at most ${max.lines}, ${max.why}`);
  }
  // A section that holds every line stays as it is: addLines adds none.
  return addLines(note, text, under, lines);
}

// The new lines of a write that the screen reads.
export function textsOf(write: NoteWrite) {
  switch (write.kind) {
    case 'append': return write.additions.map((item) => item.text);
    case 'meeting': return [write.heading, ...write.lines];
    case 'create': return textLines(write.text);
    case 'view': return write.heading === undefined ? write.lines : [write.heading, ...write.lines];
  }
}

// Checks a write by its shape, before the lock.
function checkWrite(schema: Schema, write: NoteWrite) {
  const { note } = write;
  if (write.fresh !== undefined) wellFormed(`the new text of ${note}`, write.fresh);
  switch (write.kind) {
    case 'append':
      for (const item of write.additions) {
        if (Object.hasOwn(schema.kinds, item.kind) && schema.kinds[item.kind]?.meeting) throw new Error(`a ${item.kind} goes in as a meeting write`);
        validate(schema, item);
      }
      return;
    case 'meeting': {
      const meeting = meetingOf(schema);
      if (!meeting) throw new Error(`a meeting write takes a meeting kind, and the schema has none: ${note}`);
      const { kind, folder, level } = meeting;
      const dated = note.startsWith(`${folder}/`) ? /^(\d{4}-\d{2}-\d{2})\.md$/.exec(note.slice(folder.length + 1)) : null;
      if (!dated || !isDate(dated[1])) throw new Error(`a ${kind} goes into a ${folder} note, ${folder}/<YYYY-MM-DD>.md: ${note}`);
      const hashes = `${'#'.repeat(level)} `;
      if (!write.heading.startsWith(hashes) || !meeting.title.test(write.heading.slice(hashes.length))) {
        throw new Error(`a ${kind} heading is ${hashes}${meeting.form}: ${write.heading}`);
      }
      validate(schema, { kind, text: write.heading });
      for (const line of write.lines) {
        const parts = parseLine(line);
        if (/[\r\n]/.test(line) || !line.isWellFormed() || breaksSection(line) || !parts || parts.indent !== '' ||
          parts.marker !== '-' || parts.end !== '' || parts.id !== undefined || parts.author !== 'agent') {
          throw new Error(`a ${kind} line is a top-level - list line with a (source: ...) and without a block id: ${line}`);
        }
      }
      return;
    }
    case 'create':
      wellFormed(note, write.text);
      return;
    case 'view': {
      const { notes, line: form } = viewSpec(schema, write.view);
      const at = notes.path.exec(note);
      if (at === null || (notes.date && !isDate(at[1]))) throw new Error(`the view ${write.view} goes into ${notes.label}: ${note}`);
      for (const line of write.lines) {
        if (/[\r\n]/.test(line) || !line.isWellFormed() || breaksSection(line) || !form.test(line)) {
          throw new Error(`a line of the view ${write.view} is not of its form: ${JSON.stringify(line)}`);
        }
      }
      const { place } = viewSpec(schema, write.view);
      const named = 'at' in place && place.at === 'heading';
      if (named !== (write.heading !== undefined)) {
        throw new Error(named ? `a write of the view ${write.view} names its ## heading` : `the core places the view ${write.view}: a write names no heading`);
      }
      const heading = write.heading;
      if (heading !== undefined) {
        if (/[\r\n]/.test(heading) || !heading.isWellFormed()) throw new Error(`the heading of the view ${write.view} is one well-formed line`);
        const issue = namedViewIssue(schema, write.view, heading, write.lines);
        if (issue !== undefined) throw new Error(`a write of the view ${write.view}: ${issue}`);
      }
      for (const line of write.screen ?? []) {
        if (!write.lines.includes(line)) throw new Error(`a line the screen reads is no line of the view ${write.view}: ${JSON.stringify(line)}`);
      }
      return;
    }
  }
}

// Writes the notes of `writes` in one batch of op `op`: one lock and one commit (batch). The writes of one note apply
// in their order to the note as read under the lock; a note that ends as it was gets no write. A view batch writes one
// note. A note batch creates one new note: it refuses a path whose name its folder holds in any case or Unicode
// normalization, or a folder on its way that is missing but has such a twin, so a vault synced to a file system that
// ignores case gets no twin, and a path through a symbolic link, under the lock (in a dry run, without it). It gives
// each record of the note a new block id. Known limit: another program that swaps a folder for a link between that
// check and the write is followed, as for the new notes of a plan or starter. The screen reads each write's new lines. With `drop`, the daily run's batches leave out a line the screen finds
// instead of refusing (drop below). Returns the added lines with their notes, the notes it changed, and why a line or a
// new note stayed out. The rest is the batch's.
export async function writeNotes(
  schema: Schema, home: string, vault: string, op: 'view' | Multi, given: NoteWrite[], options: Options & { drop?: boolean },
) {
  checkClient(options.client);
  // A copy: a later change to the caller's objects changes nothing of the batch. It holds the writes as given, less the
  // lines a drop left out.
  const writes: NoteWrite[] = structuredClone(given);
  let notes = [...new Set(writes.map((write) => write.note))];
  if (notes.length === 0) return { added: [], changed: [], skipped: [] as string[] };
  // In a vault that keeps no personal data, a view line the core built, which the screen does not read, such as a Health
  // line that names an inbox file, gets each contact detail masked.
  if (keepsNoPersonalData(schema)) {
    for (const write of writes) {
      if (write.kind === 'view' && write.screen !== undefined) write.lines = write.lines.map((line) => (write.screen!.includes(line) ? line : masked(line)));
    }
  }
  if (!isMulti(op) && (notes.length > 1 || writes.some((write) => write.kind !== op))) throw new Error(`a ${op} batch makes ${op} writes to one note`);
  if (op === 'note' && (writes.length !== 1 || writes[0]?.kind !== 'create')) throw new Error('a note batch makes one create write');
  for (const note of notes) noteParts(vault, note);
  const dropped: string[] = [];
  const changed: string[] = [];
  const out: (Added & { note: string })[] = [];
  const place = (root: string, note: string) => {
    const { folder, missing, name } = locateNew(root, note);
    const file = join(folder, ...missing, name);
    return { file, exists: missing.length === 0 && lstatSync(file, { throwIfNoEntry: false }) !== undefined };
  };
  // A new note of a plan by its path below its top folder, without .md, such as clientx/clientx; of a note batch by its
  // path, which its commit subject names.
  const named = (note: string) => (op === 'plan' ? note.slice(note.indexOf('/') + 1).replace(/\.md$/, '') :
    op === 'note' ? note.replace(/\.md$/, '') : undefined);
  const texts = (root: string) => {
    notes = [...new Set(writes.map((write) => write.note))];
    const screened: string[] = [];
    for (const note of notes) {
      // A note this batch creates takes its first line from the caller, such as `# <name>`, and a plan names it by its
      // path below its folder (named): the screen reads both.
      const fresh = writes.find((write) => write.note === note && write.fresh !== undefined)?.fresh?.replace(/\n$/, '');
      if (!place(root, note).exists) screened.push(...[fresh, named(note)].filter((text) => text !== undefined));
      for (const write of writes) {
        if (write.note !== note) continue;
        // A view's screen names the lines the agent supplied: only they are screened; the others, copies of vault lines
        // and lines the core builds such as the Health block's, go in as given.
        if (write.kind === 'view' && write.screen !== undefined) screened.push(...write.screen);
        else screened.push(...textsOf(write));
      }
    }
    return screened;
  };
  const steps = (write: boolean, root: string) => {
    const list: Step[] = [];
    // The folders the new notes of this list make, by their path folded as locateNew matches a folder on disk (NFC, any
    // case), so a later note in one of them goes into it as made and makes it no second time.
    const planned = new Map<string, string>();
    out.length = 0;
    changed.length = 0;
    for (const note of notes) {
      const mine = writes.filter((entry) => entry.note === note);
      if (op === 'note') {
        throughLink(root, note);
        const { folder, missing, name } = locateNew(root, note);
        const fold = (each: string) => each.normalize('NFC').toLowerCase();
        // The first part that is missing, a folder or the note itself, must have no twin in its folder on disk.
        const next = missing[0] ?? name;
        if (readdirSync(folder).some((each) => fold(each) === fold(next))) {
          throw new ConflictError(missing.length === 0 ? `${note} exists, in this or another case: a new note never replaces one` :
            `${note}: its folder ${next} exists in another case: write the note into the folder as it is named`);
        }
      }
      const { file, exists } = place(root, note);
      const now = exists ? load(locate(root, note), note) : undefined;
      if (now && write) {
        try {
          accessSync(file, constants.W_OK);
        } catch {
          throw new Error(`${note} is read-only`);
        }
      }
      const first = mine[0];
      if (first === undefined) continue;
      let text = now?.text ?? (first.kind === 'create' ? first.text : mine.find((entry) => entry.fresh !== undefined)?.fresh);
      if (text === undefined) throw new Error(`${note} is missing`);
      const ids: string[] = [];
      if (op === 'note') {
        const given = withIds(schema, note, text);
        text = given.text;
        ids.push(...given.ids);
      }
      for (const entry of mine) {
        if (entry.kind === 'create') {
          if (now && !now.text.startsWith(entry.text)) throw new ConflictError(`${note} exists with other text`);
        } else if (entry.kind === 'append') {
          for (const item of entry.additions) {
            const spec = kindSpec(schema, item.kind);
            if (unheld(sectionRows(text, [`## ${spec.heading}`]) ?? [], [item.text]).length === 0) continue;
            const result = insert(schema, text, note, [item]);
            text = result.text;
            const inserted = result.added[0];
            if (inserted !== undefined) {
              ids.push(inserted.id);
            }
          }
        } else if (entry.kind === 'meeting') {
          const meeting = meetingOf(schema);
          if (meeting === undefined) throw new Error(`a meeting write takes a meeting kind, and the schema has none: ${note}`);
          const { kind, heading } = meeting;
          if (sectionRows(text, [`## ${heading}`, entry.heading]) === undefined) {
            const result = insert(schema, text, note, [{ kind, text: entry.heading }]);
            text = result.text;
            const inserted = result.added[0];
            if (inserted !== undefined) {
              ids.push(inserted.id);
            }
          }
          text = addLines(note, text, [`## ${heading}`, entry.heading], entry.lines);
        } else {
          text = viewText(schema, note, text, entry.view, entry.lines, entry.heading);
        }
      }
      if (text === now?.text) continue;
      changed.push(note);
      // Without a CR, so a note with CRLF line endings finds its lines too.
      const rows = rowsOf(text).map((row) => row.replace(/\r$/, ''));
      const added = ids.map((id): Added => {
        const at = rows.findIndex((row) => row.endsWith(` ^${id}`));
        return { id, line: at + 1, text: rows[at] ?? '' };
      });
      out.push(...added.map((entry) => ({ ...entry, note })));
      const bytes = text;
      if (now) {
        list.push({ path: relative(root, file).split(sep).join('/'), text: bytes, added, put: () => replace(file, note, bytes, now.stat) });
      } else {
        const where = locateNew(root, note);
        const folded = (dir: string) => dir.normalize('NFC').toLowerCase();
        let folder = where.folder;
        const missing = [...where.missing];
        for (let made; missing[0] !== undefined && (made = planned.get(folded(join(folder, missing[0])))) !== undefined; missing.shift()) folder = made;
        missing.forEach((_, i) => planned.set(folded(join(folder, ...missing.slice(0, i + 1))), join(folder, ...missing.slice(0, i + 1))));
        const landed = join(folder, ...missing, where.name);
        const path = relative(where.root, landed).split(sep).join('/');
        const reused = folder !== where.folder;
        list.push({
          path, text: bytes, added, put: () => {
            // A folder an earlier note of the list made may have been swapped for a link since.
            if (reused && realpathSync(folder) !== folder) throw new ConflictError(`${note}: a folder of its path changed while it was written`);
            putNew(folder, missing, landed, bytes, 0o644, note);
          },
        });
      }
    }
    return list;
  };
  // Leaves out each line of `writes` whose text the screen found.
  const drop = (found: Map<string, string>, root: string) => {
    let removed = 0;
    const hit = (...texts: (string | undefined)[]) => texts.map((text) => (text === undefined ? undefined : found.get(text))).find(Boolean);
    const gone = new Set<number>();
    for (const note of new Set(writes.map((write) => write.note))) {
      // A new note whose first line goes takes all its writes along, and its one message names no note: its path may hold
      // the term.
      const fresh = writes.find((write) => write.note === note && write.fresh !== undefined)?.fresh?.replace(/\n$/, '');
      const rule = place(root, note).exists ? undefined : hit(fresh, named(note));
      if (rule) {
        writes.forEach((write, i) => write.note === note && gone.add(i));
        dropped.push(`a new note was left out by the rule ${JSON.stringify(rule)}`);
        removed++;
      }
    }
    writes.forEach((write, i) => {
      if (gone.has(i)) return;
      const left = (rule: string | undefined) => {
        if (!rule) return false;
        dropped.push(`a line for ${write.note} was left out by the rule ${JSON.stringify(rule)}`);
        removed++;
        return true;
      };
      switch (write.kind) {
        case 'append': {
          const kept = write.additions.filter((item) => !left(hit(item.text)));
          if (kept.length === 0) gone.add(i);
          write.additions = kept;
          return;
        }
        case 'meeting':
          if (left(hit(write.heading))) gone.add(i);
          else write.lines = write.lines.filter((line) => !left(hit(line)));
          return;
        case 'view': {
          // A named heading the screen finds takes its lines with it.
          if (write.heading !== undefined && left(hit(write.heading))) {
            gone.add(i);
            return;
          }
          if (write.screen !== undefined) {
            // The agent's lines only.
            const out = new Set(write.screen.filter((line) => left(hit(line))));
            if (out.size === 0) return;
            write.screen = write.screen.filter((line) => !out.has(line));
            write.lines = write.lines.filter((line) => !out.has(line));
          } else {
            const kept = write.lines.filter((line) => !left(hit(line)));
            if (kept.length === write.lines.length) return;
            if (kept.length === 0) gone.add(i);
            write.lines = kept;
          }
          return;
        }
        case 'create':
          // Whole: a fix note without its heading would block a rerun of the plan.
          if (left(hit(...textsOf(write)))) gone.add(i);
      }
    });
    const rest = writes.filter((_, i) => !gone.has(i));
    writes.length = 0;
    writes.push(...rest);
    return { removed, left: writes.length > 0 };
  };
  const label = notes.length === 1 && notes[0] !== undefined ? notes[0] : `the ${op}`;
  await batch(schema, home, vault, label, [...notes], op, texts, options, () => writes.forEach((write) => checkWrite(schema, write)), steps,
    options.drop ? drop : undefined);
  return { added: [...out], changed: [...changed], skipped: [...dropped] };
}

// Throws when a part of the note's path below the vault's real path `root` is a symbolic link, such as a folder linked
// to another folder of the vault. lstat takes a part by its name in any case where the file system ignores case.
function throughLink(root: string, note: string, isNote = true) {
  let path = root;
  for (const part of noteParts(root, note, isNote)) {
    path = join(path, part);
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (found === undefined) return;
    if (found.isSymbolicLink()) throw new Error(`${note}: ${relative(root, path).split(sep).join('/')} is a symbolic link`);
  }
}

// A name in one folder: no separator, not . or ..
const isName = (s: string) => s !== '.' && s !== '..' && /^[^/\\\0-\x1f\x7f]+$/.test(s);
// The folder of a path in inbox/ that the daily run reads: null at the top, the folder one level down, undefined for any
// other path (deeper, skipped/, a dot folder, a separator in a name).
export function inboxFolder(path: string) {
  const [top, ...rest] = path.split('/');
  if (top !== 'inbox' || rest.length === 0 || rest.length > 2 || !rest.every(isName)) return undefined;
  if (rest.length === 1) return null;
  const sub = rest[0];
  return sub === undefined || sub.startsWith('.') || sub.toLowerCase() === 'skipped' ? undefined : sub;
}

// A file move of moveFile: the inbox file `from` to archive/<date>/ (a file of inbox/<folder>/ to
// archive/<date>/<folder>/, or <folder>-<n>/ while a file holds that name).
export type Move = { from: string; date: string };

// Moves one file of inbox/ to the archive and returns its new path in the vault. The file never replaces another: a
// taken name gets -1, -2 and so on, chosen under the vault lock and taken by a hard link, or where the volume has none
// by an exclusive copy, before the source goes. Each folder of the target path must have its real path inside the vault;
// a missing one is made. The batch, op `move`, has no commit, as raw material stays out of git: the caller records its
// run's moves with commitMoves. It reads no text, so the screen does not apply, and it emits no event. `guard` checks the
// move under the lock before the move. The rest is the batch's.
export async function moveFile(schema: Schema, home: string, vault: string, move: Move, options: Options & { guard?: Guard }) {
  checkClient(options.client);
  const { from, date } = move;
  let dest = '';
  // A move writes no note, so no refused folder applies.
  await batch(schema, home, vault, from, [], 'move', () => [], options, () => {
    if (inboxFolder(from) === undefined) throw new Error(`${from} is not a file in inbox/ or one of its folders`);
    if (!isDate(date)) throw new Error(`an archive date is YYYY-MM-DD: ${date}`);
  }, (_, root) => {
    const first = from.split('/')[0] ?? '';
    const top = realpathSync(join(root, first));
    const folder = realpathSync(join(root, dirname(from)));
    if (top !== join(root, first) || (folder !== top && !folder.startsWith(top + sep))) {
      throw new Error(`${from} lies outside the vault's ${first}/ folder`);
    }
    const src = join(folder, basename(from));
    if (!lstatSync(src).isFile()) throw new Error(`${from} is not a file`);
    const sub = inboxFolder(from);
    let dir = sub ?? '';
    for (let n = 1; sub && lstatSync(join(root, 'archive', date, dir), { throwIfNoEntry: false })?.isDirectory() === false; n++) dir = `${sub}-${n}`;
    const parts = ['archive', date, ...(sub ? [dir] : [])];
    const name = basename(from);
    // The folder of the target path as far as it exists, and the folders below it to make. A link on the way is refused,
    // so the file lands in archive/ itself.
    let at = root;
    const missing: string[] = [];
    for (const part of parts) {
      const next = join(at, part);
      if (missing.length === 0 && lstatSync(next, { throwIfNoEntry: false }) !== undefined) {
        if (realpathSync(next) !== next || !lstatSync(next).isDirectory()) throw new Error(`${parts.join('/')} is not a folder inside the vault`);
        at = next;
      } else missing.push(part);
    }
    const ext = extname(name);
    let target = name;
    for (let n = 1; missing.length === 0 && lstatSync(join(at, target), { throwIfNoEntry: false }) !== undefined; n++) target = `${basename(name, ext)}-${n}${ext}`;
    const file = join(at, ...missing, target);
    dest = relative(root, file).split(sep).join('/');
    const put = () => {
      let dir = at;
      for (const part of missing) {
        dir = join(dir, part);
        try {
          mkdirSync(dir, 0o755);
        } catch (error) {
          if (code(error) !== 'EEXIST') throw error;
        }
        if (realpathSync(dir) !== dir) throw new Error(`${relative(root, dir)} appeared as a link while the file moved`);
      }
      try {
        try {
          linkSync(src, file);
        } catch (error) {
          if (code(error) !== 'ENOTSUP' && code(error) !== 'EPERM') throw error;
          // A volume without hard links (exFAT, FAT): an exclusive copy with the file's times.
          copyFileSync(src, file, constants.COPYFILE_EXCL);
          try {
            const { atime, mtime } = statSync(src);
            utimesSync(file, atime, mtime);
          } catch (copyError) {
            unlinkSync(file);
            throw copyError;
          }
        }
      } catch (error) {
        if (code(error) === 'EEXIST') throw new ConflictError(`${dest} appeared while ${from} moved`);
        throw error;
      }
      try {
        unlinkSync(src);
      } catch (error) {
        unlinkSync(file);
        throw error;
      }
    };
    options.guard?.check();
    return [{ path: dest, text: '', added: [], put, keep: true }];
  });
  return dest;
}

// Records the `count` moves of one run, by moveFile, in one empty commit under the vault lock: `<client>: move <count>
// inbox files to archive/<date>`. It names no file, as raw material stays out of git, and leaves the user's staged changes as they are. No move, or a vault that
// gets no commit (git.ts prepare), makes none, nor does a dry run, whose moves were not made. Throws when the commit
// fails; the files stay moved.
export async function commitMoves(
  home: string, vault: string, count: number, date: string, { client, wait = WAIT_MS, gitTimeout = GIT_TIMEOUT_MS, dryRun }: Options,
) {
  checkClient(client);
  const root = outsideVault(home, vault);
  if (!isDate(date)) throw new Error(`an archive date is YYYY-MM-DD: ${date}`);
  if (count === 0 || dryRun) return;
  const files = `${count} inbox file${count === 1 ? '' : 's'}`;
  let release;
  try {
    release = await lock(home, wait);
    const base = prepare(root, [], client, 'move', gitTimeout);
    if (base) commit(base, `${client}: move ${files} to archive/${date}`);
  } catch (error) {
    throw new Error(`${files} moved but not committed: ${(error as Error).message}`, { cause: error });
  } finally {
    release?.();
  }
}

// Writes the vault's schema.json from the file `from` when the vault has none, and returns whether it did. The file is
// checked first (parseSchema) and goes in under the vault lock by an exclusive create, so an existing schema.json, or
// a link by that name, stays as it is. In a vault with a repository it is committed alone as `<client>: schema.json`,
// after the user's state of the path (git.ts prepare); without one the vault just gets the file. Throws for a file
// that is no valid schema, and when the commit fails, after the write.
export async function createSchema(
  home: string, vault: string, from: string, { client, wait = WAIT_MS, gitTimeout = GIT_TIMEOUT_MS }: Pick<Options, 'client' | 'wait' | 'gitTimeout'>,
) {
  checkClient(client);
  const text = readFileSync(from, 'utf8');
  parseSchema(text, from);
  const root = outsideVault(home, vault);
  const missing = (at: string) => lstatSync(join(at, 'schema.json'), { throwIfNoEntry: false }) === undefined;
  if (!missing(root)) return false;
  const release = await lock(home, wait);
  try {
    const locked = outsideVault(home, vault);
    const file = join(locked, 'schema.json');
    if (!missing(locked)) return false;
    // Before the write, so an error of git writes nothing.
    const prepared = prepare(locked, ['schema.json'], client, 'schema.json', gitTimeout);
    // Write and fsync a temp file, then publish via linkSync so concurrent readers never see a partial file and an
    // existing schema.json or symlink is never replaced.
    const temp = join(locked, `.schema.json.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    try {
      try {
        fchmodSync(fd, 0o644);
        writeFileSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      try {
        linkSync(temp, file);
      } catch (error) {
        if (code(error) === 'EEXIST') return false;
        throw error;
      }
    } finally {
      rmSync(temp, { force: true });
    }
    if (prepared && prepared.kept.length > 0) {
      try {
        commit(prepared, `${client}: schema.json`);
      } catch (error) {
        throw new Error(`schema.json was written but not committed: ${(error as Error).message}`, { cause: error });
      }
    }
    return true;
  } finally {
    release();
  }
}

// Creates files of the vault outside a note batch, such as .gitignore lines or Obsidian presets, under the vault lock:
// `paths(root)` names the vault paths it may create, read under the lock; `write` creates them and returns the paths
// it created, told whether they will be committed; those are committed alone as `message(paths)`, after the user's own
// state of the named paths (git.ts prepare). A team vault commits only on its review branch (git.ts review): elsewhere
// this throws before `write` runs, as a batch would. Throws when the commit fails, after the write. Returns the paths
// created.
export async function createFiles(
  home: string, vault: string, paths: (root: string) => string[], op: string, message: (paths: string[]) => string,
  { client, wait = WAIT_MS, gitTimeout = GIT_TIMEOUT_MS }: Pick<Options, 'client' | 'wait' | 'gitTimeout'>,
  write: (root: string, committed: boolean) => string[],
) {
  checkClient(client);
  outsideVault(home, vault);
  const release = await lock(home, wait);
  try {
    const locked = outsideVault(home, vault);
    if (profileOf(home) === 'team') review(locked, gitTimeout);
    // Before the write, so an error of git writes nothing.
    const prepared = prepare(locked, paths(locked), client, op, gitTimeout);
    const created = write(locked, prepared !== undefined);
    const kept = prepared?.kept.filter((path) => created.includes(path)) ?? [];
    if (kept.length > 0) {
      try {
        commit({ ...prepared!, kept }, message(kept));
      } catch (error) {
        throw new Error(`${created.join(', ')} written but not committed: ${(error as Error).message}`, { cause: error });
      }
    }
    return created;
  } finally {
    release();
  }
}

// The .gitignore lines that keep raw material out of git: the inbox, its archive and the rules screen's log.
const RAW = ['/inbox/', '/archive/', '/skipped.log'];
// A .gitignore line as a path, so `inbox`, `inbox/` and `/inbox/` count as one, and so does the user's negation
// `!inbox/`, which a line added after it would override.
const ignored = (line: string) => line.trim().replace(/^!/, '').replace(/^\/|\/$/g, '');
const unignored = (text: string) => {
  const have = new Set(text.split('\n').map(ignored));
  return RAW.filter((line) => !have.has(ignored(line)));
};

// Adds the RAW lines the vault's .gitignore lacks at its end, creating it when missing, and commits it alone as
// `<client>: .gitignore` (createFiles). Every line it has stays. Returns undefined when the file holds them or got
// them, else a line for the caller to show, so the setup goes on and the next call tries again: for a .gitignore that
// is no regular file with one link, such as a link, one that cannot be read, a repository that cannot commit now, a
// team vault off its review branch, and a failed commit.
export async function ignoreRaw(home: string, vault: string, options: Pick<Options, 'client' | 'wait' | 'gitTimeout'>) {
  const byHand = `add ${RAW.join(', ')} to it by hand`;
  const regular = `the vault's .gitignore is no regular file with one link: ${byHand}`;
  // The text of an open .gitignore, which must be a regular file with one link, as a note must.
  const text = (fd: number) => {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error(regular);
    return readFileSync(fd, 'utf8');
  };
  // Opens the .gitignore of `root` without following a link, or undefined when it is missing.
  const open = (root: string, flags: number) => {
    try {
      return openSync(join(root, '.gitignore'), flags | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (code(error) === 'ELOOP') throw new Error(regular);
      if (code(error) === 'ENOENT') return undefined;
      throw error;
    }
  };
  try {
    // A first look without the lock, so a vault whose .gitignore holds the lines takes no lock.
    const fd = open(outsideVault(home, vault), constants.O_RDONLY);
    if (fd !== undefined) {
      try {
        if (unignored(text(fd)).length === 0) return undefined;
      } finally {
        closeSync(fd);
      }
    }
    await createFiles(home, vault, () => ['.gitignore'], '.gitignore', () => `${options.client}: .gitignore`, options, (root, committed) => {
      // Lines written now would stay uncommitted, and no later run would commit them.
      if (!committed && lstatSync(join(root, '.git'), { throwIfNoEntry: false }) !== undefined) {
        throw new Error('the repository cannot commit now (a merge or rebase, a detached HEAD or no git identity): the next run adds the lines');
      }
      let fd = open(root, constants.O_RDWR | constants.O_APPEND);
      const made = fd === undefined;
      fd ??= openSync(join(root, '.gitignore'), constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
      try {
        // Readable by others whatever the umask, so git keeps it, as schema.json.
        if (made) fchmodSync(fd, 0o644);
        const now = text(fd);
        const added = unignored(now);
        if (added.length === 0) return [];
        const gap = now === '' || now.endsWith('\n') ? '' : '\n';
        writeFileSync(fd, `${gap}# cvault: raw inbox files, their archive and skipped.log stay out of git\n${added.join('\n')}\n`);
        return ['.gitignore'];
      } finally {
        closeSync(fd);
      }
    });
  } catch (error) {
    return `git: .gitignore: ${(error as Error).message}`;
  }
  return undefined;
}

// Starts the git repository of the vault, which must have none, under the vault lock, with a first commit that holds
// the notes of the snapshots and the vault's schema.json and .gitignore, each when it is a file, and nothing else (git.ts first). `cvault init`
// runs it on a vault without a repository, so each later commit of an agent can be reverted. A file that group or
// others cannot read stays out, as git stores its objects readable by others; with no note left, the first commit
// holds none. Throws ConflictError, and starts nothing, when a note changed after it was read. It writes no note, so it
// emits no event. Returns the commit.
export async function startRepository(
  home: string, vault: string, snapshots: Snapshot[], { client, wait = WAIT_MS, gitTimeout = GIT_TIMEOUT_MS }: Pick<Options, 'client' | 'wait' | 'gitTimeout'>,
) {
  checkClient(client);
  const root = outsideVault(home, vault);
  const release = await lock(home, wait);
  try {
    const files = snapshots.flatMap((snapshot) => {
      if (realpathSync(snapshot.vault) !== root) throw new Error(`${snapshot.path} is not a note of ${vault}`);
      const file = locate(vault, snapshot.path);
      const { stat: now } = current(file, snapshot, false);
      if ((now.mode & 0o044n) !== 0o044n) return [];
      return [relative(root, file).split(sep).join('/')];
    });
    const shared = ['schema.json', '.gitignore'].filter((name) => {
      const stat = lstatSync(join(root, name), { throwIfNoEntry: false });
      return stat?.isFile() && (stat.mode & 0o044) === 0o044;
    });
    const notes = (kept: string[]) => kept.filter((path) => !shared.includes(path)).length;
    return first(root, [...files, ...shared], (kept) => `${client}: start the repository with ${notes(kept)} notes`, gitTimeout);
  } finally {
    release();
  }
}

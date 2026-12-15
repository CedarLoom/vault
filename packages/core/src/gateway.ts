// The write gateway: appends agent lines to a vault note under the vault lock, refuses a note that changed after the
// caller read it, and gives each new line a block id. Every other line of the note stays byte for byte; a people note
// also gets the `consent` key in its front matter when it has none (people.ts). It also creates a note at a path no
// file holds (create), fills an empty section of a note (fill), ticks one task line in place (tick), supersedes one
// decision line in place and adds its successor (supersede), and gives the agent lines of a note's records that have
// none a block id in place, for `sb migrate vault` (addIds). Each batch commits to the vault's git repository and
// appends one audit line in the config folder; an append emits one event per line, a tick or a supersede one. A batch
// whose new text breaks a rule of the screen (screen.ts), or that the people policy (people.ts) refuses, writes nothing
// to the vault: its refusal gets an audit line and a `rule.blocked` event that name the rule, never the text or the
// note.
// startRepository starts the vault's git repository under the vault lock. writeNotes writes several notes in one batch
// and one commit: record lines, meetings, new notes, the views of kinds.ts, front matter changes and the Home.md entry
// of a new project. moveFile moves one inbox file to the archive, or back, under the lock with an audit line and no
// commit, as raw material stays out of git.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  accessSync, type BigIntStats, closeSync, constants, copyFileSync, fchmodSync, fstatSync, fsyncSync, ftruncateSync,
  futimesSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync,
  rmdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { editFront, type FrontChange } from './front.ts';
import { type Base, commit, findCommit, first, prepare, type Uncommitted, uncommittedReasons } from './git.ts';
import { type Kind, kinds, type View, viewParts, views } from './kinds.ts';
import { parseLine, serializeLine } from './line.ts';
import { parse } from './note.ts';
import { notePaths } from './paths.ts';
import { noteLines, noteRefusal, personNote, policy, refusals, rewrite, withConsent } from './people.ts';
import { records } from './records.ts';
import { breaking, rules } from './screen.ts';
import { addLines, bare, fenced, homeEntry, levels, rowsOf, sectionRows, unheld } from './sections.ts';
import { isDate } from './values.ts';

// A new line without its block id: a list line with its `(source: ...)`, or for a meeting its `### HH:MM title` line.
export type Addition = { kind: Kind; text: string };
// A line as written: its block id without the caret, its 1-based line number in the note and its text with the id.
export type Added = { id: string; line: number; text: string };
// The events of data-model.md §9: one for each line a batch adds, emitted after the batch's commit and audit line, or one
// for a batch the screen refuses, after its audit line.
export type VaultEvent =
  | { type: 'item.added'; id: string; kind: Kind; note: string; client: string; at: string }
  | { type: 'item.state_changed'; id: string; from: string; to: string; note: string; client: string; at: string }
  | { type: 'decision.superseded'; id: string; by: string; note: string; client: string; at: string }
  | { type: 'person.forgotten'; count: number; at: string }
  | { type: 'rule.blocked'; rule: string; client: string; at: string };
// The writer of a batch, such as `cli`, `mcp` or `hermes-home`: named in the commit, the audit line and the events.
// `dryRun` runs every check of the batch and returns its lines without writing anything (append, addIds).
export type Options = { client: string; wait?: number; onEvent?: (event: VaultEvent) => void; dryRun?: boolean };
// The kinds of batch: lines added under their headings, a new note, an empty section filled, a task line ticked, a
// decision line superseded by a new one, block ids added to lines in place, a view written, a front matter change, an
// inbox file moved, or a batch of several notes: a daily plan, a health answer or its undo.
type Op = 'append' | 'create' | 'fill' | 'tick' | 'supersede' | 'ids' | 'view' | 'front' | 'move' | 'forget' | Multi;
type Multi = 'plan' | 'answer' | 'undo';
const isMulti = (op: unknown): op is Multi => op === 'plan' || op === 'answer' || op === 'undo';
// What a later write compares: any change of the file, its replacement included, changes one of these.
type Stat = { dev: bigint; ino: bigint; mode: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint; birthtimeNs: bigint };
// A note as read: `path` is relative to `vault`, with `/` between its parts.
export type Snapshot = { vault: string; path: string; text: string; stat: Stat };

export class ConflictError extends Error {
  name = 'ConflictError';
}
export class LockError extends Error {
  name = 'LockError';
}
// A batch the screen or the people policy refused. `rule` is the rule's heading in `rules.md`, `secret: <kind>` or
// `people: <rule>`; the message names it and, when they failed, the refusal's audit line or event, never the text.
export class RuleError extends Error {
  name = 'RuleError';
  readonly rule: string;
  constructor(rule: string, message: string) {
    super(message);
    this.rule = rule;
  }
}

// How long append waits for a lock that a running process holds, and how often it looks again.
const WAIT_MS = 10_000;
const POLL_MS = 10;
const ID_LENGTH = 6;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const stat = (s: BigIntStats): Stat =>
  ({ dev: s.dev, ino: s.ino, mode: s.mode, size: s.size, mtimeNs: s.mtimeNs, ctimeNs: s.ctimeNs, birthtimeNs: s.birthtimeNs });
const same = (a: Stat, b: Stat) =>
  a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.size === b.size && a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;
const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// A note's paths for the people policy (people.ts): as its caller gave it, through the real folders as git stores it,
// and as the volume stores it, `stored` being its real path by the volume. They differ by a symbolic link, such as
// contacts/ to people/, and in case on a volume that ignores case.
const policyPaths = (root: string, note: string, file: string, stored: string) =>
  [note, relative(root, file), relative(realpathSync.native(root), stored)].map((path) => path.split(sep).join('/'));

// The parts of a note path: a relative `.md` path without a hidden, empty, `.` or `..` part, in a vault given by its
// absolute path.
function noteParts(vault: string, path: string) {
  if (!isAbsolute(vault)) throw new Error(`the vault must be an absolute path: ${vault}`);
  const parts = path.split('/');
  if (!path.endsWith('.md') || /[\\\0]/.test(path) || parts.some((part) => part === '' || part.startsWith('.'))) {
    throw new Error(`not a note path inside the vault: ${path}`);
  }
  return parts;
}

// The absolute path of a note, by noteParts, in a folder whose real path lies inside the vault's.
function locate(vault: string, path: string) {
  noteParts(vault, path);
  const root = realpathSync(vault);
  const folder = realpathSync(join(root, dirname(path)));
  if (folder !== root && !folder.startsWith(root + sep)) throw new Error(`${path} lies outside the vault`);
  return join(folder, basename(path));
}

// Where a new note goes: the vault's real path, the real path of the deepest folder of the note's path that exists, the
// folders below it that do not, and the file name, by noteParts. Each folder that exists must have its real path inside
// the vault's. A folder is taken by its name on disk, so on a file system that ignores case, `career/` that is
// `Career/` on disk lands in the repository as `Career/`, not as a second folder.
function locateNew(vault: string, path: string) {
  const parts = noteParts(vault, path);
  const root = realpathSync(vault);
  let folder = root;
  const missing = [];
  for (const part of parts.slice(0, -1)) {
    if (missing.length === 0 && lstatSync(join(folder, part), { throwIfNoEntry: false }) !== undefined) {
      const names = readdirSync(folder);
      const fold = (name: string) => name.normalize('NFC').toLowerCase();
      const onDisk = names.find((name) => name.normalize('NFC') === part.normalize('NFC')) ??
        names.find((name) => fold(name) === fold(part)) ?? part;
      folder = realpathSync(join(folder, onDisk));
      if (folder !== root && !folder.startsWith(root + sep)) throw new Error(`${path} lies outside the vault`);
      if (!lstatSync(folder).isDirectory()) throw new Error(`${path}: ${relative(root, folder)} is not a folder`);
    } else missing.push(part);
  }
  return { root, folder, missing, name: parts.at(-1)! };
}

// The note's text and stat. A symlink or a second hard link is refused: the write replaces the file by a rename, which
// would turn the link into a copy.
function load(file: string, path: string) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (code(error) === 'ELOOP') throw new Error(`${path} is a symbolic link`);
    throw error;
  }
  try {
    const before = fstatSync(fd, { bigint: true });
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

// Each addition is one line that the note's structure keeps where it lands: a top-level `- ` list line with a source and
// no block id that opens no code block, or for a meeting a heading below the `## Meetings` level. An ordered marker
// such as `2.` cannot interrupt a paragraph, so the line would join the user's text above it.
function validate({ kind, text }: Addition) {
  if (!Object.hasOwn(kinds, kind)) throw new Error(`unknown kind: ${kind}`);
  if (/[\r\n]/.test(text)) throw new Error(`a ${kind} line holds a line break: ${JSON.stringify(text)}`);
  // A lone surrogate would reach the note as U+FFFD, unlike the text append returns.
  if (!text.isWellFormed()) throw new Error(`a ${kind} line holds a lone surrogate: ${JSON.stringify(text)}`);
  if (kind === 'meeting') {
    if (!/^#{3,6} [^\r\n]*[^\s#]$/.test(text) || / \^[A-Za-z0-9-]+$/.test(text)) {
      throw new Error(`a meeting line is a ### heading without a block id: ${text}`);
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
  try {
    const fd = openSync(mine, 'wx', 0o600);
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

// The vault's real path, after a check that the config folder, which holds the lock, the audit log and the tokens,
// lies outside it.
export function outsideVault(home: string, vault: string) {
  const root = realpathSync(vault);
  const config = realpathSync(home);
  if (config === root || config.startsWith(root + sep)) throw new Error(`the config folder ${home} lies inside the vault`);
  return root;
}

// The block ids of a note's text.
const noteIds = (text: string) => new Set(Array.from(text.matchAll(/ \^([A-Za-z0-9-]+)[ \t]*\r?$/gm), (match) => match[1]));
// A new block id of the prefix that `ids` does not hold, added to `ids`.
function newId(prefix: string, ids: Set<string>) {
  let id;
  do {
    id = prefix + Array.from({ length: ID_LENGTH }, () => randomInt(36).toString(36)).join('');
  } while (ids.has(id));
  ids.add(id);
  return id;
}

// The note's text with the additions under their headings, and each added line with its id and line number.
function insert(text: string, path: string, additions: Addition[]) {
  let lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n';
  const ids = noteIds(text);
  const added: { id: string; at: number; text: string }[] = [];
  for (const { kind, text: body } of additions) {
    const { prefix, heading } = kinds[kind];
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
    const index = sections.findIndex((section) => section.level === 2 && section.title === heading);
    let pos;
    let block;
    if (index === -1) {
      pos = lines.length;
      block = [...(pos > 0 && !blank(lines[pos - 1]) ? [eol] : []), `## ${heading}${eol}`, eol, line + eol];
    } else {
      const section = sections[index];
      // A list line goes after the section's own lines, before its subsections; a meeting after its subsections.
      let end = section.start + 1 + section.lines.length;
      if (kind === 'meeting') end = sections.find((s) => s.start > section.start && s.level <= 2)?.start ?? lines.length;
      pos = end;
      while (pos > section.start + 1 && blank(lines[pos - 1])) pos--;
      // Under a heading with only blank lines, after its first blank line.
      if (pos === section.start + 1 && pos < end) pos++;
      block = [...(kind === 'meeting' && pos > section.start + 1 && !blank(lines[pos - 1]) ? [eol] : []), line + eol];
    }
    // A code block that never closes runs past every heading, so a line after the last heading would be code.
    if (note.fence && sections.every((section) => section.start < pos)) {
      throw new Error(`${path} ends inside a code block that never closes: close it first`);
    }
    // A last line without a line ending gets one before a line follows it.
    if (pos === lines.length && pos > 0 && !lines[pos - 1].endsWith('\n')) lines[pos - 1] += eol;
    lines = [...lines.slice(0, pos), ...block, ...lines.slice(pos)];
    for (const entry of added) if (entry.at >= pos) entry.at += block.length;
    added.push({ id, at: pos + block.length - 1, text: line });
  }
  return { text: lines.join(''), added: added.map(({ id, at, text }): Added => ({ id, line: at + 1, text })) };
}

// Replaces the note by a temporary file of its metadata and a rename, after a last check that it is still the note read.
// Known limit: a save by an editor or a sync client between that check and the rename is lost, as no editor honors
// the lock.
// shortcut: Linux has no syscall to set birth time on a new inode, so a replace there loses it; extended attributes
// and ACLs stay on macOS (`/bin/cp -Pp`) and on Linux with GNU `cp --preserve=all` where the volume supports them.
function replace(file: string, path: string, text: string, read: Stat) {
  const temp = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  const changed = () => {
    const now = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    return !now || !same(stat(now), read);
  };
  const conflict = () => new ConflictError(`${path} changed while it was written; read it again`);
  try {
    // Exclusive create at mode 0600, kept open so the write uses this exact inode after metadata is copied onto it.
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      const cp = process.platform === 'darwin'
        ? ['/bin/cp', ['-Pp', '--', file, temp]] as const
        : process.platform === 'linux'
          ? ['cp', ['-P', '--preserve=all', '--', file, temp]] as const
          : undefined;
      if (cp) {
        const copied = spawnSync(cp[0], cp[1], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
        if (copied.error || copied.status !== 0) {
          if (changed()) throw conflict();
          throw copied.error ?? new Error(`cp failed for ${path}: ${copied.stderr.trim()}`);
        }
      }
      // Check before truncating or writing so a widened or replaced source never receives private plaintext in `temp`.
      const opened = fstatSync(fd, { bigint: true });
      if (changed()) throw conflict();
      if (!opened.isFile() || opened.nlink !== 1n || (cp && (opened.mode & 0o777n) !== (read.mode & 0o777n))) {
        throw new Error(`${temp} is not a regular file with one link and the mode of ${path}`);
      }
      ftruncateSync(fd, 0);
      if (!cp) fchmodSync(fd, Number(read.mode & 0o7777n));
      // On macOS, setting mtime earlier than birth time lowers birth time to match; the write then moves mtime to now.
      if (process.platform === 'darwin' && read.birthtimeNs > 0n) {
        const birth = Number(read.birthtimeNs) / 1e9;
        futimesSync(fd, birth, birth);
        writeFileSync(fd, text);
        if (text.length === 0) {
          const now = Math.max(Date.now() / 1000, birth);
          futimesSync(fd, now, now);
        }
      } else {
        writeFileSync(fd, text);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (changed()) throw conflict();
    renameSync(temp, file);
  } finally {
    // Gone after the rename; left by a failed write.
    rmSync(temp, { force: true });
  }
}

// Opens `audit.jsonl` in the config folder for one line, readable only by the user, also when an earlier version made
// it readable by others. Opened before the note is written, so a log that cannot take the batch's line refuses it. A
// second hard link is refused: it could be a vault note, which would take the mode and the line. Nonblocking, so a
// FIFO there is refused at once instead of holding the lock until a reader comes.
function openAudit(home: string) {
  const file = join(home, 'audit.jsonl');
  // Read and write: the last byte tells whether a crash left a torn line.
  const flags = constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(file, flags, 0o600);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n) throw new Error(`${file} is not a regular file with one link`);
    fchmodSync(fd, 0o600);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return fd;
}

// Appends the record as one whole line and syncs it to disk. On a failure the log is cut back to its size before, so
// no torn line stays for the next line to join. A torn line that a crash left stays as it is, and the record starts
// on a line of its own.
function appendAudit(fd: number, record: AuditRecord | BlockedRecord) {
  const size = fstatSync(fd).size;
  const last = Buffer.alloc(1);
  const torn = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
  writeAudit(fd, size, `${torn ? '\n' : ''}${JSON.stringify(record)}\n`);
}

// Appends the text to the log of this size and syncs it. On a failure the log is cut back to that size.
function writeAudit(fd: number, size: number, text: string) {
  const bytes = Buffer.from(text);
  try {
    for (let done = 0; done < bytes.length;) {
      const written = writeSync(fd, bytes, done);
      if (written === 0) throw new Error('the audit log took no bytes');
      done += written;
    }
    fsyncSync(fd);
  } catch (error) {
    ftruncateSync(fd, size);
    throw error;
  }
}

// The audit record of a batch: its client, op, the ids of an append, a tick, a supersede (the old line's, then the new
// one's), an ids batch or a batch of several notes, for a move the hash of both its paths, for a forget the id of its
// daily line and the counts of the notes and mentions it changed, and its commit, never a note's text or path, as a path
// can name a person.
type Batch = { at: string; client: string } & (
  | { op: 'append' | 'tick' | 'supersede' | 'ids'; ids: string[] }
  | { op: 'create' | 'fill' | 'view' | 'front' }
  | { op: Multi; ids: string[] }
  | { op: 'move'; moved: string }
  | { op: 'forget'; ids: string[]; notes: number; mentions: number }
);
// The ops whose batch is found by its block ids and holds no hash of its write.
const withIds = (op: unknown) => op === 'append' || op === 'ids';
type AuditRecord = Batch & { commit: string | null; uncommitted?: Uncommitted };
// The audit record of a batch the screen or the people policy refused: the rule it broke, and no ids, as the batch
// wrote nothing.
type BlockedRecord = { at: string; client: string; op: Op; blocked: string };
// The audit journal `audit.pending` in the config folder holds the record of the batch in flight. Pending: written
// before the note write, with the branch head the commit builds on, or why the batch gets no commit; a create or fill
// adds `written`, the SHA-256 of the note's path in the vault, a NUL and its bytes after the write: the only sign of its
// write without new block ids, bound to its path without naming it. A tick, a supersede, a view and a front matter
// change hold it too; a batch of several notes holds one per note with the block ids it adds there, a forget one per note
// it writes with its counts too, and a move the hash of its target path and a NUL. A note a forget deletes has none: its
// sign would be its absence. Complete: the whole record, written when its audit line failed.
type Written = { hash: string; ids: string[]; notes?: number; mentions?: number };
type Pending = Batch & { head: string | null; uncommitted?: Uncommitted; written?: string | Written[] };
type Journal = { pending: Pending } | { record: AuditRecord };

const journalFile = (home: string) => join(home, 'audit.pending');
// The start of the commit subject of a batch; the note's path follows it, but for a forget, whose subject names no path.
const subject = (batch: Batch) => batch.op === 'append' ? `${batch.client}: add ${batch.ids.join(' ')} to ` :
  batch.op === 'tick' ? `${batch.client}: tick ${batch.ids[0]} in ` :
  batch.op === 'supersede' ? `${batch.client}: supersede ${batch.ids[0]} by ${batch.ids[1]} in ` :
  batch.op === 'ids' ? `${batch.client}: id ${batch.ids.join(' ')} in ` :
  isMulti(batch.op) && 'ids' in batch ? `${batch.client}: ${batch.op}${batch.ids.length > 0 ? ` ${batch.ids.join(' ')}` : ''} in ` :
  batch.op === 'forget' ? `${batch.client}: forget a person in ${batch.notes} notes, ${batch.mentions} mentions, ${batch.ids.join(' ')}` :
  `${batch.client}: ${batch.op} `;
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

// Writes the journal whole: a synced temporary file renamed over it, then the config folder synced, so the journal is
// on disk before the note write that follows.
function writeJournal(home: string, journal: Journal) {
  const file = journalFile(home);
  const temp = join(home, `.audit.pending.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(journal)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  const folder = openSync(home, constants.O_RDONLY);
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

const reasons: readonly Uncommitted[] = uncommittedReasons;
const isIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === 'string' && /^[a-z][0-9a-z]{6}$/.test(id));
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const plainOps: unknown[] = ['create', 'fill', 'view', 'front'];
const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const isBatch = (value: Record<string, unknown>) =>
  typeof value.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.at) && typeof value.client === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value.client) &&
  (withIds(value.op) ? isIds(value.ids) :
    value.op === 'tick' ? isIds(value.ids) && value.ids.length === 1 && value.ids[0].startsWith('t') :
    value.op === 'supersede' ? isIds(value.ids) && value.ids.length === 2 && value.ids.every((id) => id.startsWith('d')) :
    isMulti(value.op) ? Array.isArray(value.ids) && (value.ids.length === 0 || isIds(value.ids)) :
    value.op === 'move' ? value.ids === undefined && isHash(value.moved) :
    value.op === 'forget' ? Array.isArray(value.ids) && (value.ids.length === 0 || isIds(value.ids)) && isCount(value.notes) && isCount(value.mentions) :
    plainOps.includes(value.op) && value.ids === undefined) &&
  (value.op === 'move' || value.moved === undefined) &&
  (value.uncommitted === undefined || reasons.includes(value.uncommitted as Uncommitted));
// The known fields of a batch, so nothing else reaches the log.
const batchOf = (value: Record<string, unknown>): Batch => {
  const { at, client } = value as { at: string; client: string };
  if (withIds(value.op) || value.op === 'tick' || value.op === 'supersede') {
    return { at, client, op: value.op as 'append' | 'tick' | 'supersede' | 'ids', ids: value.ids as string[] };
  }
  if (isMulti(value.op)) return { at, client, op: value.op, ids: value.ids as string[] };
  if (value.op === 'move') return { at, client, op: 'move', moved: value.moved as string };
  if (value.op === 'forget') {
    return { at, client, op: 'forget', ids: value.ids as string[], notes: value.notes as number, mentions: value.mentions as number };
  }
  return { at, client, op: value.op as 'create' | 'fill' | 'view' | 'front' };
};
// A pending create, fill, tick, supersede, view, front or move holds the hash of its write, a batch of several
// notes one per note; an append or ids batch holds none.
const isWritten = (value: Record<string, unknown>) =>
  withIds(value.op) ? value.written === undefined :
  isMulti(value.op) || value.op === 'forget' ? Array.isArray(value.written) && value.written.length > 0 &&
    value.written.every((entry) => isHash(entry?.hash) && Array.isArray(entry.ids) && (entry.ids.length === 0 || isIds(entry.ids)) &&
      (value.op === 'forget' ? isCount(entry.notes) && isCount(entry.mentions) : entry.notes === undefined && entry.mentions === undefined)) :
  isHash(value.written);
// The known fields of a pending write sign.
const pendingWritten = (written: unknown) => Array.isArray(written) ?
  written.map(({ hash, ids, notes, mentions }: Written): Written => ({ hash, ids: [...ids], ...(notes !== undefined && { notes, mentions }) })) :
  written as string | undefined;
const isSha = (value: unknown): value is string => typeof value === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

// The journal a batch left behind, or undefined when there is none. A journal that is not a regular file or not of
// either form is an error that names it.
function readJournal(home: string): Journal | undefined {
  const file = journalFile(home);
  let text;
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      // A second hard link could be a vault note.
      if (!opened.isFile() || opened.nlink !== 1) throw new Error('not a regular file with one link');
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (code(error) === 'ENOENT') return undefined;
    throw new Error(`the audit journal ${file} cannot be read: ${(error as Error).message}; ` +
      'check it, append its record to audit.jsonl if it holds one, then remove it', { cause: error });
  }
  let journal;
  try {
    journal = JSON.parse(text);
  } catch {}
  const { pending: p, record: r } = journal ?? {};
  // Rebuilt from the known fields, so nothing else reaches the log.
  if (p && isBatch(p) && isWritten(p) && (p.head === null ? p.uncommitted !== undefined : isSha(p.head) && p.uncommitted === undefined)) {
    return { pending: { ...batchOf(p), head: p.head, ...(p.uncommitted && { uncommitted: p.uncommitted }), ...(p.written && { written: pendingWritten(p.written) }) } };
  }
  if (r && isBatch(r) && r.written === undefined && (r.commit === null ? r.uncommitted !== undefined : isSha(r.commit) && r.uncommitted === undefined)) {
    return { record: { ...batchOf(r), commit: r.commit, ...(r.uncommitted && { uncommitted: r.uncommitted }) } };
  }
  // Its content stays out of the error, which a client may pass on.
  throw new Error(`the audit journal ${file} is not a journal; ` +
    'check it, append its record to audit.jsonl if it holds one, then remove it');
}

// Where the log holds a record of the batch: 'line' on a whole line, 'unterminated' on a last line that is a whole
// record without its newline, as a crash during its append can leave it, else undefined. A torn line never counts. An
// append or ids batch is found by its ids; any other by its time, client, op and ids, as a line is ticked again after
// the user un-ticks it.
function logged(home: string, batch: Batch) {
  const key = (record: Record<string, unknown>) =>
    withIds(batch.op) ? JSON.stringify(record.ids) : JSON.stringify([record.at, record.client, record.op, record.ids]);
  const want = key(batch);
  const holds = (line: string) => {
    try {
      return key(JSON.parse(line)) === want;
    } catch {
      return false;
    }
  };
  const lines = readFileSync(join(home, 'audit.jsonl'), 'utf8').split('\n');
  if (lines.slice(0, -1).some(holds)) return 'line';
  if (holds(lines[lines.length - 1])) return 'unterminated';
}

// Completes the journal that an earlier batch left behind, before the batch that finds it: its audit line is appended,
// unless the log already holds it, and the journal goes. A record the log holds without its newline gets only that.
// A pending record takes its commit from the branch, by the batch's commit subject. Without that commit, one of its
// block ids in a note shows that the note write of an append landed; the record then says why it has no commit. Any other journal
// is reported and kept: the batch is refused, as its own journal would take the place of the one left behind.
function recover(home: string, root: string, log: number) {
  const journal = readJournal(home);
  if (!journal) return;
  const file = journalFile(home);
  const batch = 'record' in journal ? journal.record : journal.pending;
  // A crash between the synced audit line and the removal leaves a journal the log already holds.
  const found = logged(home, batch);
  if (found === 'unterminated') writeAudit(log, fstatSync(log).size, '\n');
  else if (!found) appendAudit(log, 'record' in journal ? journal.record : complete(file, root, journal.pending));
  unlinkSync(file);
}

// The record of a pending batch: with its commit, found by its subject after its head, or without a commit when a
// note holds one of its block ids or a Markdown file has the bytes of its write, or for a move when a file of inbox/ or
// archive/ is at its target. Else an error that names the journal: the batch's note write is unknown.
function complete(file: string, root: string, { head, uncommitted, written, ...batch }: Pending): AuditRecord {
  const sign = withIds(batch.op) ? 'its block ids' : batch.op === 'move' ? 'its moved file' : 'the bytes of its write';
  const fix = `check it, append its record to audit.jsonl if a note holds ${sign}, then remove it`;
  let found;
  try {
    const sha = head === null ? undefined : findCommit(root, head, subject(batch));
    if (sha) return { ...batch, commit: sha };
    const idsOf = (ids: string[]) => new RegExp(` \\^(${ids.join('|')})[ \\t]*\\r?$`, 'm');
    if (batch.op === 'move') {
      const { files, unread } = rawFiles(root);
      const target = files.find((path) => written === sha256(`${path}\0`));
      found = target !== undefined;
      if (!found && unread.length > 0) throw new Error(`its target may lie in a folder that cannot be read: ${unread.join(', ')}`);
      // A crash between the link, or the copy, and the removal of the source leaves the file at both names: the move is
      // finished once the target holds every byte of the source. A copy that differs is left for the user, both files kept.
      const source = target && files.find((path) => path !== target && batch.moved === sha256(`${path}\0${target}`));
      if (target && source) {
        const [a, b] = [source, target].map((path) => lstatSync(join(root, path), { bigint: true }));
        if (!(a.dev === b.dev && a.ino === b.ino) && !readFileSync(join(root, source)).equals(readFileSync(join(root, target)))) {
          throw new Error(`the copy at ${target} differs from its source ${source}: keep the right one`);
        }
        unlinkSync(join(root, source));
      }
    } else if (batch.op === 'append' || batch.op === 'ids') {
      found = markdown(root).some((path) => idsOf(batch.ids).test(readFileSync(join(root, path), 'utf8')));
    } else {
      const files = markdown(root).map((path) => {
        const bytes = readFileSync(join(root, path));
        return { hash: sha256(Buffer.concat([Buffer.from(`${path}\0`), bytes])), text: bytes.toString('utf8') };
      });
      if (Array.isArray(written)) {
        // Only the notes whose write landed: by the bytes of their write or, after a later edit, by a block id.
        const landed = written.filter(({ hash, ids }) => files.some((file) => file.hash === hash || (ids.length > 0 && idsOf(ids).test(file.text))));
        if (landed.length > 0 && batch.op === 'forget') {
          const sum = (key: 'notes' | 'mentions') => landed.reduce((total, entry) => total + entry[key]!, 0);
          return { ...batch, ids: landed.flatMap(({ ids }) => ids), notes: sum('notes'), mentions: sum('mentions'), commit: null, uncommitted: uncommitted ?? 'commit-failed' };
        }
        if (landed.length > 0 && 'ids' in batch) {
          return { ...batch, ids: landed.flatMap(({ ids }) => ids), commit: null, uncommitted: uncommitted ?? 'commit-failed' };
        }
        found = false;
      } else found = files.some((file) => file.hash === written);
    }
  } catch (error) {
    throw new Error(`the audit journal ${file} cannot be completed: ${(error as Error).message}; ${fix}`, { cause: error });
  }
  if (found) return { ...batch, commit: null, uncommitted: uncommitted ?? 'commit-failed' };
  throw new Error(`the audit journal ${file} holds a batch whose note write is unknown: ` +
    `${JSON.stringify({ ...batch, head, ...(uncommitted && { uncommitted }) })}. No commit after its head and no note ` +
    `holds ${sign}. If a note held them, append its record with "commit" set to the commit that holds them, or ` +
    'to null, to audit.jsonl; then remove the journal');
}

// Every Markdown file the gateway can write: the notes, and those in inbox/ and archive/.
function markdown(root: string) {
  const raw = ['inbox', 'archive'].filter((dir) => lstatSync(join(root, dir), { throwIfNoEntry: false })?.isDirectory());
  return [...notePaths(root), ...raw.flatMap((dir) => notePaths(root, dir))];
}

// Every regular file in inbox/ and archive/ and their folders, as its path in the vault: where a move can put a file;
// and the folders that cannot be read, which recovery names only when the target is not found elsewhere.
// A symbolic link is neither entered nor listed.
function rawFiles(root: string) {
  const out: string[] = [];
  const unread: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch (error) {
      if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return;
      if (code(error) === 'EACCES' || code(error) === 'EPERM') {
        unread.push(dir);
        return;
      }
      throw error;
    }
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(path);
    }
  };
  walk('inbox');
  walk('archive');
  return { files: out, unread };
}

// Records the rules that blocked a batch or some of its lines, each by an audit line under the vault lock and a
// `rule.blocked` event after them. Returns the failures of the lock, the audit lines or the events.
async function blocked(home: string, rules: string[], client: string, op: Op, wait: number, onEvent: Options['onEvent']) {
  const at = new Date().toISOString();
  const failures = [];
  try {
    const release = await lock(home, wait);
    try {
      const log = openAudit(home);
      try {
        for (const rule of rules) appendAudit(log, { at, client, op, blocked: rule });
      } finally {
        closeSync(log);
      }
    } finally {
      release();
    }
  } catch (error) {
    failures.push(`its audit line failed: ${(error as Error).message}`);
  }
  for (const rule of rules) {
    try {
      onEvent?.({ type: 'rule.blocked', rule, client, at });
    } catch (error) {
      failures.push(`an event handler failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failures;
}

// Records a batch the screen or the people policy refused (blocked) and throws its RuleError. A failure of the lock,
// the audit line or the event joins the error's message.
async function refuse(
  home: string, { rule, reason }: { rule: string; reason: string }, client: string, op: Op, wait: number,
  onEvent: Options['onEvent'],
): Promise<never> {
  const failures = await blocked(home, [rule], client, op, wait, onEvent);
  throw new RuleError(rule, failures.length === 0 ? reason : `${reason}, but ${failures.join('; ')}`);
}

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
// adds; `put`, the write itself, which runs after the journal; `keep`, why the batch gets no commit when that is known
// before git is asked; for a move `moved`, the hash of its source and target paths; and for a forget `counts`, the notes
// and mentions the step changes, and `gone` for the note it deletes, whose `text` is then empty.
type Step = {
  path: string; text: string; added: Added[]; put: () => void; keep?: Uncommitted; moved?: string;
  counts?: { notes: number; mentions: number }; gone?: true;
};

// A people folder behind a symbolic link holds people notes under another path, which the people policy does not read,
// so the vault takes no write. Its name in any case, as noteRefusal folds it.
function peopleFolder(root: string) {
  for (const name of readdirSync(root)) {
    if (name.toLowerCase() === 'people' && lstatSync(join(root, name)).isSymbolicLink()) {
      throw new Error(`the people folder ${name}/ of the vault is a symbolic link: make it a folder`);
    }
  }
}

// The record of a batch of these steps, at `at` by `client`.
function recordOf(op: Op, at: string, client: string, steps: Step[]): Batch {
  if (op === 'create' || op === 'fill' || op === 'view' || op === 'front') return { at, client, op };
  if (op === 'move') return { at, client, op, moved: steps[0].moved! };
  const ids = steps.flatMap((step) => step.added.map((entry) => entry.id));
  if (op === 'forget') {
    const sum = (key: 'notes' | 'mentions') => steps.reduce((total, step) => total + step.counts![key], 0);
    return { at, client, op, ids, notes: sum('notes'), mentions: sum('mentions') };
  }
  return { at, client, op, ids };
}
// The hash of a step's write, by its path and text: its sign on disk for a pending journal (complete).
const writtenOf = (step: Step) => sha256(`${step.path}\0${step.text}`);

// Runs a batch on the notes `steps` returns, `note` naming them in an error. `texts(root)`, given the vault's real path,
// returns the new lines the screen reads, or the refusal of a policy such as the people policy of every batch
// (people.ts); `validate` throws for a change the gateway refuses by its shape; `steps(write)` checks the notes and
// returns their changes, none when nothing changes. Inside the lock, a journal an earlier batch left behind is completed
// first (recover). The batch's record goes to the journal before the writes; the batch is committed to the vault's git
// repository, one commit for all its notes that git may hold (git.ts), one audit line records it and the journal goes. When a note write fails after earlier ones landed, the batch commits and records those and throws an
// error that names them; when the first fails, it writes nothing. After the lock, `onEvent` gets the events `eventsOf`
// gives; its error propagates, inside the error below when there is one. Throws RuleError, and writes nothing to the
// vault, when the policy refuses the batch or a line breaks a rule of the screen (refuse); ConflictError, and writes
// nothing, when a note changed after it was read or, for a create, exists; LockError when the lock stays held for `wait`
// ms; an error, and writes nothing, when the vault's people folder is a symbolic link or a journal left behind cannot be
// completed; an error that names the note when its commit or its audit line failed, after its events. A dry run runs the checks of the policy, the lines and the notes without the lock and returns the steps'
// lines. It checks no write access (lock, audit log, a read-only note) and writes no note, folder, journal, audit line,
// commit or event; a batch the policy or the screen refuses throws its RuleError without them. With `drop`, a line the
// screen finds is left out instead: `drop` takes the found texts with their rules, removes their lines and says how
// many it removed and whether any write is left; the texts are read and screened again until the screen finds none.
// Each rule that left a line out gets an audit line and a `rule.blocked` event (blocked), not in a dry run; a batch
// with no write left writes nothing else. A found text whose line `drop` cannot remove refuses the batch.
async function batch(
  home: string, vault: string, note: string, op: Op, texts: (root: string) => string[] | { rule: string; reason: string },
  { client, wait = WAIT_MS, onEvent, dryRun }: Options,
  validate: () => void, steps: (write: boolean) => Step[], eventsOf: (added: Added[], at: string) => VaultEvent[],
  drop?: (found: Map<string, string>) => { removed: number; left: boolean },
) {
  const root = outsideVault(home, vault);
  peopleFolder(root);
  // Before the validation, whose errors quote the text.
  const left = new Set<string>();
  let found;
  for (;;) {
    const screened = texts(root);
    if (!Array.isArray(screened)) found = screened;
    else {
      const all = breaking(rules(root), screened);
      found = all.values().next().value;
      if (found && drop) {
        const { removed, left: more } = drop(new Map([...all].map(([text, { rule }]) => [text, rule])));
        if (removed > 0) {
          for (const { rule } of all.values()) left.add(rule);
          if (more) continue;
          found = undefined;
          if (!dryRun) {
            const failures = await blocked(home, [...left], client, op, wait, onEvent);
            if (failures.length > 0) throw new Error(`${note} stayed as it was: ${failures.join('; ')}`);
          }
          return [];
        }
      }
    }
    break;
  }
  if (found && dryRun) throw new RuleError(found.rule, found.reason);
  if (found) return refuse(home, found, client, op, wait, onEvent);
  if (left.size > 0 && !dryRun) {
    const failures = await blocked(home, [...left], client, op, wait, onEvent);
    if (failures.length > 0) throw new Error(`${note} stayed as it was: ${failures.join('; ')}`);
  }
  validate();
  if (dryRun) return steps(false).flatMap((step) => step.added);
  const release = await lock(home, wait);
  let result;
  try {
    // Again under the lock: a link made while the batch waited for it.
    peopleFolder(root);
    const list = steps(true);
    if (list.length === 0) return [];
    // Before the write, so an error of the audit log, of its journal or of git writes nothing.
    const log = openAudit(home);
    try {
      recover(home, root, log);
      const keep = list.find((step) => step.keep)?.keep;
      const prepared = keep ? { uncommitted: keep } : prepare(root, list.map((step) => step.path), client, op);
      // A batch whose every note stays out of git has no commit, for the first note's reason.
      const kept = 'uncommitted' in prepared ? prepared : prepared.kept.length === 0 ? { uncommitted: prepared.left! } : undefined;
      const at = new Date().toISOString();
      const record = recordOf(op, at, client, list);
      const writtenBy = (steps: Step[]) => (withIds(op) ? {} :
        { written: isMulti(op) || op === 'forget' ? steps.filter((step) => !step.gone).map((step): Written =>
          ({ hash: writtenOf(step), ids: step.added.map((entry) => entry.id), ...step.counts })) : writtenOf(steps[0]) });
      const base = kept ? { head: null, uncommitted: kept.uncommitted } : { head: (prepared as Base).head };
      let done = 0;
      let stopped: unknown;
      try {
        writeJournal(home, { pending: { ...record, ...base, ...writtenBy(list) } });
        for (const step of list) {
          step.put();
          done++;
        }
      } catch (error) {
        if (done > 0) stopped = error;
        else {
          // The notes stay as they were, so the batch needs no audit line, and a journal left for it would refuse
          // every later write. The caller gets the write's error, such as a ConflictError.
          try {
            rmSync(journalFile(home), { force: true });
          } catch (journalError) {
            throw new Error(`${note} stayed as it was, but the audit journal ${journalFile(home)} of its batch could not be ` +
              `removed: ${(journalError as Error).message}; remove it`, { cause: error });
          }
          throw error;
        }
      }
      const landed = list.slice(0, done);
      const final = done === list.length ? record : recordOf(op, at, client, landed);
      let sha = null;
      let uncommitted: Uncommitted | undefined;
      const failures = [];
      if (stopped !== undefined) {
        // A forget names no path, as a path can name the person: of the error that stopped it, only its code.
        if (op === 'forget') {
          const code = (stopped as NodeJS.ErrnoException).code ?? (stopped instanceof ConflictError ? 'a note changed after it was read' : 'the write failed');
          failures.push({ error: new Error(code, { cause: stopped }), what: `${list.length - done} of its notes stayed as they were` });
        } else failures.push({ error: stopped as Error, what: `${list.slice(done).map((step) => step.path).join(', ')} stayed as they were` });
        // The journal names only what landed, so a recovery looks for the commit and audit line this batch makes.
        try {
          writeJournal(home, { pending: { ...final, ...base, ...writtenBy(landed) } });
        } catch (error) {
          failures.push({ error: error as Error, what: `the audit journal ${journalFile(home)} still names the whole batch` });
        }
      }
      if (kept) {
        uncommitted = kept.uncommitted;
      } else {
        try {
          // Only the notes git may hold, in the commit and in its subject: a note kept out of git stays out of both.
          const prep = prepared as Base;
          const paths = new Set(landed.map((step) => step.path));
          const committed = prep.kept.filter((path) => paths.has(path));
          if (committed.length === 0) uncommitted = prep.left;
          else sha = commit({ ...prep, kept: committed }, op === 'forget' ? subject(final) : `${subject(final)}${committed.join(', ')}`);
        } catch (error) {
          uncommitted = 'commit-failed';
          failures.push({ error: error as Error, what: 'not committed' });
        }
      }
      const audit: AuditRecord = { ...final, commit: sha, ...(uncommitted && { uncommitted }) };
      let logged = false;
      try {
        appendAudit(log, audit);
        logged = true;
      } catch (error) {
        // The next write appends the record from the journal.
        const missing = `without its audit line ${JSON.stringify(audit)}`;
        try {
          writeJournal(home, { record: audit });
          failures.push({ error: error as Error, what: `${missing}, which ${journalFile(home)} keeps for the next write` });
        } catch (journalError) {
          failures.push({ error: error as Error, what: missing });
          failures.push({ error: journalError as Error, what: `${journalFile(home)} keeps it only as pending` });
        }
      }
      if (logged) {
        try {
          unlinkSync(journalFile(home));
        } catch (error) {
          failures.push({ error: error as Error, what: `the audit journal ${journalFile(home)} stayed` });
        }
      }
      const added = landed.flatMap((step) => step.added);
      result = { added, landed, events: eventsOf(added, at), failures };
    } finally {
      closeSync(log);
    }
  } finally {
    release();
  }
  const { added, landed, events, failures } = result;
  try {
    for (const event of events) onEvent?.(event);
  } catch (error) {
    if (failures.length === 0) throw error;
    // A listener can throw any value; the message below needs an Error.
    failures.push({
      error: error instanceof Error ? error : new Error(String(error), { cause: error }),
      what: 'an event handler failed',
    });
  }
  if (failures.length > 0) {
    // A forget names no path of its notes, as a path can name the person.
    const plain = (text: string) => (op === 'forget' ? landed.reduce((each, step) => each.replaceAll(step.path, 'a note'), text) : text);
    const what = failures.map(({ error, what }) => plain(`${what}: ${error.message}`)).join('; ');
    const done = withIds(op) ? `${added.map((entry) => entry.id).join(' ')} were written` :
      op === 'forget' ? `${landed.length} of its notes were written` :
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

// The people policy of config.json in `home` (people.ts) on the texts of a batch into the note at `paths`: its refusal,
// or the texts as written, which roles mode rewrites (`eol` is rewrite's), and the `consent` date a people note gets.
function governed(home: string, root: string, paths: string[], texts: string[], eol?: string) {
  const people = policy(home);
  const refused = noteRefusal(paths, people);
  if (refused) return refused;
  const written = people.roles ? rewrite(root, texts, eol) : texts;
  if (!Array.isArray(written)) return written;
  return { written, consent: personNote(paths) ? people.consent! : undefined };
}

// Appends the lines to the note of the snapshot, each under its kind's heading with a new block id, and returns them.
// `home` is the config folder ($SECOND_BRAIN_HOME), which holds the vault lock, the audit log and its journal. One
// `item.added` event per line follows the batch. `home` also holds config.json, whose people policy the batch follows:
// a people note takes lines only with the crm consent and gets its date as `consent`, and in roles mode the lines name
// group labels for the people of people/ notes (people.ts). Throws RuleError, and writes nothing to the vault, when the
// policy refuses the note or a line, or a line, as given or as rewritten, breaks a rule of the screen; an error, and
// writes nothing, for a note the lines or the date cannot go into. The rest is the batch's (batch).
export async function append(home: string, snapshot: Snapshot, additions: Addition[], options: Options) {
  checkClient(options.client);
  // Copies: a later change to the caller's objects, such as by a listener, changes neither the lines nor the events.
  const given = additions.map(({ kind, text }): Addition => ({ kind, text }));
  const note = snapshot.path;
  if (given.length === 0) return [];
  const file = locate(snapshot.vault, note);
  // The lines as the policy rewrites them, and the `consent` date a people note gets.
  let items = given;
  let consent: string | undefined;
  return batch(home, snapshot.vault, note, 'append',
    (root) => {
      const texts = given.map((item) => item.text);
      const ruled = governed(home, root, policyPaths(root, note, file, realpathSync.native(file)), texts);
      if ('rule' in ruled) return ruled;
      const { written } = ruled;
      items = given.map(({ kind }, i): Addition => ({ kind, text: written[i] }));
      consent = ruled.consent;
      // The text as given too, so a rule on a name holds in roles mode.
      return written === texts ? texts : [...texts, ...written];
    },
    options,
    () => items.forEach(validate),
    (write) => {
      const now = current(file, snapshot, write);
      const consented = consent === undefined ? now.text : withConsent(now.text, note, consent);
      const { text, added } = insert(consented, note, items);
      const path = relative(realpathSync(snapshot.vault), file).split(sep).join('/');
      return [{ path, text, added, put: () => replace(file, note, text, now.stat) }];
    },
    (added, at) => added.map(({ id }, i): VaultEvent => ({ type: 'item.added', id, kind: items[i].kind, note, client: options.client, at })));
}

// The note's text with a new block id on each agent line of its records that has none, and those lines: a list line
// of a record (records.ts) that ends in a source, a tick of the Tasks plugin after it included. The id goes before
// the line's trailing blanks and line ending, with the prefix of the record's kind; every other byte stays. A line
// that would read back otherwise with the id keeps its bytes and gets none.
function withBlockIds(text: string, path: string) {
  const lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const ids = noteIds(text);
  const added: Added[] = [];
  for (const { kind, line, parts } of records(parse(text), path)) {
    if (parts?.source === undefined || parts.id !== undefined) continue;
    const before = lines[line - 1];
    const raw = parseLine(before);
    if (raw === undefined) continue;
    const id = newId(kinds[kind].prefix, ids);
    const after = serializeLine({ ...raw, id });
    const back = parseLine(after);
    if (back?.id !== id || serializeLine({ ...back, id: undefined }) !== before) {
      ids.delete(id);
      continue;
    }
    lines[line - 1] = after;
    added.push({ id, line, text: after.slice(0, after.length - raw.end.length) });
  }
  return { text: lines.join(''), added };
}

// Gives each agent line of the snapshot's note that has no block id one, in place (withBlockIds), for `sb migrate vault`,
// and returns those lines; [] without a batch when no line needs one. The people policy of config.json in `home`
// holds: a note it refuses throws RuleError and gets no id. The batch adds no text, so the policy rewrites no line, a
// people note gets no `consent` key and the screen reads nothing. The batch, op `ids`, emits no event; the rest is
// the batch's (batch), its commit holding the note alone.
export async function addIds(home: string, snapshot: Snapshot, options: Options) {
  checkClient(options.client);
  const note = snapshot.path;
  const file = locate(snapshot.vault, note);
  if (withBlockIds(snapshot.text, note).added.length === 0) return [];
  return batch(home, snapshot.vault, note, 'ids',
    (root) => noteRefusal(policyPaths(root, note, file, realpathSync.native(file)), policy(home)) ?? [],
    options, () => {},
    (write) => {
      const now = current(file, snapshot, write);
      const { text, added } = withBlockIds(now.text, note);
      const path = relative(realpathSync(snapshot.vault), file).split(sep).join('/');
      return [{ path, text, added, put: () => replace(file, note, text, now.stat) }];
    },
    () => []);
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

// Creates the note `path` of the vault with `text`, where no file is: the folders of its path that do not exist are
// made, each inside the vault, and the file appears by an exclusive create, so no file is ever replaced. Its mode is
// 0600 when `private`, else 0644. A private note gets no commit (`uncommitted: private`): git stores its objects
// readable by others whatever the file's mode. The note follows the people policy as an append's lines do: the policy
// refuses it or rewrites its text line by line, and a people note gets the `consent` key (people.ts); one whose text holds another
// consent date is an error. The screen reads its lines as given and as rewritten. The rest is the batch's (batch); a create emits no event.
export async function create(home: string, vault: string, path: string, text: string, options: Options & { private?: boolean }) {
  checkClient(options.client);
  locateNew(vault, path);
  const mode = options.private ? 0o600 : 0o644;
  // The text as the policy rewrites it, and the `consent` date a people note gets.
  let written = text;
  let consent: string | undefined;
  await batch(home, vault, path, 'create', (root) => {
    const { folder, missing, name } = locateNew(vault, path);
    const file = join(folder, ...missing, name);
    const paths = policyPaths(root, path, file, join(realpathSync.native(folder), ...missing, name));
    const ruled = governed(home, root, paths, noteLines(text), '');
    if ('rule' in ruled) return ruled;
    written = ruled.written.join('');
    consent = ruled.consent;
    return written === text ? textLines(text) : [...textLines(text), ...textLines(written)];
  }, options, () => wellFormed(path, text), () => {
    const { root, folder, missing, name } = locateNew(vault, path);
    const file = join(folder, ...missing, name);
    if (lstatSync(file, { throwIfNoEntry: false }) !== undefined) throw new ConflictError(`${path} exists`);
    const bytes = consent === undefined ? written : withConsent(written, path, consent);
    // A new people note records the consent of config.json, never a date its text brings.
    const front = consent === undefined ? undefined : parse(bytes).front;
    if (front && 'data' in front && front.data.consent !== consent) {
      throw new Error(`${path}: its consent key is not the crm consent date ${consent}: leave the key out`);
    }
    const put = () => putNew(folder, missing, file, bytes, mode, path);
    return [{
      path: relative(root, file).split(sep).join('/'), text: bytes, added: [], put,
      ...(options.private && { keep: 'private' as const }),
    }];
  }, () => []);
}

// A line a filled section may hold: no heading of level 1 or 2, which would end the section; no fence, which could
// run past it; no setext underline or thematic break, which would turn the line above into a heading or end a list.
export const breaksSection = (line: string) =>
  /^ {0,3}#{1,2}(?:[ \t]|$)/.test(line) || /^ {0,3}(`{3,}|~{3,})/.test(line) || /^ {0,3}([-=*_])(?:[ \t]*\1)*[ \t]*$/.test(line);

// The note's text with the lines under its level-2 heading `## <heading>`, after the heading's first blank line, or with
// the heading and the lines at its end when it has no such heading; and the 1-based line number of the first line.
// Throws ConflictError when a section of that heading holds a line that is not blank or a subsection.
function filled(text: string, path: string, heading: string, block: string[]) {
  const lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n';
  const note = parse(text);
  if (note.front && 'error' in note.front) throw new Error(`${path}: its front matter is broken: ${note.front.error}`);
  let at = (note.front?.lines.length ?? 0) + note.lines.length;
  const sections = note.sections.map((section) => {
    const start = at;
    at += 1 + section.lines.length;
    return { ...section, start };
  });
  const own = sections.flatMap((section, i) => (section.level === 2 && section.title === heading ? [i] : []));
  if (own.some((i) => sections[i].lines.some((line) => !blank(line)) || (sections[i + 1]?.level ?? 0) > 2)) {
    throw new ConflictError(`${path}: ## ${heading} already holds lines`);
  }
  let pos;
  let chunk;
  const body = block.map((line) => line + eol);
  if (own.length === 0) {
    pos = lines.length;
    chunk = [...(pos > 0 && !blank(lines[pos - 1]) ? [eol] : []), `## ${heading}${eol}`, eol, ...body];
  } else {
    const section = sections[own[0]];
    pos = section.start + 1;
    // After the heading's first blank line, or a blank line of its own.
    const gap = section.lines.length > 0 ? (pos++, []) : [eol];
    chunk = [...gap, ...body, ...(pos < lines.length && !blank(lines[pos]) ? [eol] : [])];
  }
  // A code block that never closes runs past every heading, so a line after the last heading would be code.
  if (note.fence && sections.every((section) => section.start < pos)) {
    throw new Error(`${path} ends inside a code block that never closes: close it first`);
  }
  // A last line without a line ending gets one before a line follows it.
  if (pos === lines.length && pos > 0 && !lines[pos - 1].endsWith('\n')) lines[pos - 1] += eol;
  const first = pos + chunk.indexOf(body[0]) + 1;
  return { text: [...lines.slice(0, pos), ...chunk, ...lines.slice(pos)].join(''), line: first };
}

// Fills the empty section `## <heading>` of the snapshot's note with the lines, which may hold headings of level 3 to 6
// and blank lines, and returns the line number of the first. A note without the heading gets it at its end. Every other
// line of the note stays byte for byte. Throws ConflictError, and writes nothing, when the section holds a line. The
// rest is the batch's (batch); a fill emits no event. The heading and lines follow the people policy as an append's
// lines do: the policy refuses the note or rewrites them, and a people note gets the `consent` key (people.ts). The
// screen reads the lines as given and as rewritten.
export async function fill(home: string, snapshot: Snapshot, given: string, lines: string[], options: Options) {
  checkClient(options.client);
  const note = snapshot.path;
  const file = locate(snapshot.vault, note);
  let line = 0;
  // The heading and lines as the policy rewrites them, and the `consent` date a people note gets.
  let heading = given;
  let block = lines;
  let consent: string | undefined;
  const texts = (root: string) => {
    const all = [given, ...lines];
    // Joined by a line ending: the lines of the section are adjacent, the heading a blank line above them.
    const ruled = governed(home, root, policyPaths(root, note, file, realpathSync.native(file)), all, '\n');
    if ('rule' in ruled) return ruled;
    [heading, ...block] = ruled.written;
    consent = ruled.consent;
    return ruled.written === all ? lines : [...lines, ...block];
  };
  await batch(home, snapshot.vault, note, 'fill', texts, options, () => {
    if (!/^[^\s#](?:[^\r\n#]*[^\s#])?$/u.test(heading)) throw new Error(`not a heading: ${JSON.stringify(heading)}`);
    wellFormed(`the heading of ${note}`, heading);
    if (block.length === 0 || blank(block[0]) || blank(block.at(-1)!)) {
      throw new Error('a filled section starts and ends with a line that is not blank');
    }
    for (const text of block) {
      if (/[\r\n]/.test(text)) throw new Error(`a line of ## ${heading} holds a line break: ${JSON.stringify(text)}`);
      wellFormed(`a line of ## ${heading}`, text);
      if (breaksSection(text)) throw new Error(`a line of ## ${heading} would end or break the section: ${text}`);
    }
  }, (write) => {
    const now = current(file, snapshot, write);
    const result = filled(consent === undefined ? now.text : withConsent(now.text, note, consent), note, heading, block);
    line = result.line;
    const path = relative(realpathSync(snapshot.vault), file).split(sep).join('/');
    return [{ path, text: result.text, added: [], put: () => replace(file, note, result.text, now.stat) }];
  }, () => []);
  return { line };
}

// A tick of one line: its block id, 1-based line number and text before and after, each with its line ending, and its
// state before (`open` or `doing`). `check` throws for a token that no longer allows it; `redeem` uses the token up.
export type Tick = {
  id: string; line: number; before: string; after: string; from: string; check: () => void; redeem: () => void;
};

// Replaces the line `line` of the snapshot's note, which must be `before` and hold ` ^<id>`, by `after`: every other
// byte of the note stays. Under the lock, `check` runs before the journal and `redeem` right before the note write,
// so a token ticks at most once; a write that fails after it leaves the note as it was and the token used. One
// `item.state_changed` event from `from` to `done` follows the batch. The note follows the people policy's refusal of a
// note (people.ts), without a rewrite or a `consent` key: the tick changes its line only. The screen reads the line
// after the tick. The rest is the batch's (batch); a dry run runs `check` and writes nothing.
export async function tick(home: string, snapshot: Snapshot, change: Tick, options: Options) {
  checkClient(options.client);
  const note = snapshot.path;
  const file = locate(snapshot.vault, note);
  const { id, line, before, after, from, check, redeem } = change;
  const text = after.replace(/\r?\n$/, '');
  const [added] = await batch(home, snapshot.vault, note, 'tick',
    (root) => noteRefusal(policyPaths(root, note, file, realpathSync.native(file)), policy(home)) ?? [text],
    options,
    () => {
      if (!/^t[0-9a-z]{6}$/.test(id)) throw new Error(`a tick takes a task's block id, such as t1a2b3c: ${id}`);
      if (!before.endsWith(` ^${id}${before.slice(before.trimEnd().length)}`) || /[\r\n]/.test(text) || !text.isWellFormed()) {
        throw new Error(`a tick changes one line that holds ^${id}`);
      }
    },
    (write) => {
      const now = current(file, snapshot, write);
      const lines: string[] = now.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
      if (lines[line - 1] !== before) throw new ConflictError(`${note}:${line} is not the line to tick; read it again`);
      check();
      const changed = [...lines.slice(0, line - 1), after, ...lines.slice(line)].join('');
      const path = relative(realpathSync(snapshot.vault), file).split(sep).join('/');
      return [{
        path, text: changed, added: [{ id, line, text }],
        put: () => {
          redeem();
          replace(file, note, changed, now.stat);
        },
      }];
    },
    (_, at) => [{ type: 'item.state_changed', id, from, to: 'done', note, client: options.client, at }]);
  return added;
}

// A supersede of one decision line: its block id, 1-based line number and text before and after, each with its line
// ending; the new decision line as given and as the people policy writes it, which its preview showed. `check` throws
// for a token that no longer allows it; `redeem` uses the token up.
export type Supersede = {
  id: string; line: number; before: string; after: string; text: string; written: string; check: () => void;
  redeem: () => void;
};

// Replaces the line `line` of the snapshot's note, which must be `before` and hold ` ^<id>`, by `after`, and adds the
// new decision line under the note's first `## Decisions` with a new block id: every other byte of the note stays,
// apart from the `consent` key a people note gets. It returns the old line, then the new one, each with its line
// number after the write. Under the lock, `check` runs before the journal and `redeem` right before the note write, so
// a token supersedes at most once; a write that fails after it leaves the note as it was and the token used. One
// `decision.superseded` event follows the batch. The new line follows the people policy as an append's does, and the
// screen reads the old line after the edit and the new line as given and as written. Throws ConflictError, and writes
// nothing, when the policy writes the new line otherwise than `written`. The rest is the batch's (batch); a dry run runs
// `check` and writes nothing.
export async function supersede(home: string, snapshot: Snapshot, change: Supersede, options: Options) {
  checkClient(options.client);
  const note = snapshot.path;
  const file = locate(snapshot.vault, note);
  const { id, line, before, after, text, written, check, redeem } = change;
  const edited = after.replace(/\r?\n$/, '');
  let item: Addition = { kind: 'decision', text };
  let consent: string | undefined;
  const added = await batch(home, snapshot.vault, note, 'supersede',
    (root) => {
      const ruled = governed(home, root, policyPaths(root, note, file, realpathSync.native(file)), [text]);
      if ('rule' in ruled) return ruled;
      item = { kind: 'decision', text: ruled.written[0] };
      consent = ruled.consent;
      // The new line as given too, so a rule on a name holds in roles mode.
      return [edited, text, ...(ruled.written[0] === text ? [] : [ruled.written[0]])];
    },
    options,
    () => {
      if (!/^d[0-9a-z]{6}$/.test(id)) throw new Error(`a supersede takes a decision's block id, such as d1a2b3c: ${id}`);
      const ends = (row: string) => row.endsWith(` ^${id}${row.slice(row.trimEnd().length)}`);
      if (!ends(before) || !ends(after.replace(/\r?\n$/, '')) || /[\r\n]/.test(edited) || !edited.isWellFormed()) {
        throw new Error(`a supersede changes one line that holds ^${id}`);
      }
      if (item.text !== written) throw new ConflictError('the people notes changed after the preview; preview it again');
      validate(item);
    },
    (write) => {
      const now = current(file, snapshot, write);
      const lines: string[] = now.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
      if (lines[line - 1] !== before) throw new ConflictError(`${note}:${line} is not the line to supersede; read it again`);
      check();
      const changed = [...lines.slice(0, line - 1), after, ...lines.slice(line)].join('');
      const consented = consent === undefined ? changed : withConsent(changed, note, consent);
      const count = (t: string) => (t.match(/[^\n]*\n|[^\n]+$/g) ?? []).length;
      const { text: final, added: [next] } = insert(consented, note, [item]);
      // The old line's number after the consent key and the new line above it, when insert put it there.
      const moved = line + count(consented) - count(changed);
      const old = { id, line: next.line <= moved ? moved + 1 : moved, text: edited };
      const path = relative(realpathSync(snapshot.vault), file).split(sep).join('/');
      return [{
        path, text: final, added: [old, next],
        put: () => {
          redeem();
          replace(file, note, final, now.stat);
        },
      }];
    },
    (pair, at) => [{ type: 'decision.superseded', id, by: pair[1].id, note, client: options.client, at }]);
  return added;
}

// Removes the note, after a last check that it is still the note read, as `replace` checks.
function remove(file: string, path: string, read: Stat) {
  if (!same(stat(lstatSync(file, { bigint: true })), read)) throw new ConflictError(`${path} changed while it was written; read it again`);
  unlinkSync(file);
}

// One note of a forget (forget.ts): its snapshot, none for a daily note to create, and its text after the forget, null
// for the person note it deletes; for the daily note `line`, the line added under `## Log` with a new block id; and the
// notes and mentions it counts.
export type ForgetNote = { note: string; snapshot?: Snapshot; text: string | null; line?: string; notes: number; mentions: number };
// A forget: its notes in the order they are written, the person note last; the new texts the screen reads; and its
// token's guard, which checks the forget as previewed again.
export type Forget = { notes: ForgetNote[]; texts: string[]; guard?: Guard };

// Forgets a person: each note of the change as given, in one batch and one commit whose subject, audit line and
// `person.forgotten` event hold the counts and no name or path. A note that changed after its snapshot refuses the
// forget (ConflictError); a missing daily note is created, one that appeared meanwhile refuses it. The guard runs under
// the lock and the token goes with the first write. The rest is the batch's (batch).
export async function forget(home: string, vault: string, change: Forget, options: Options) {
  checkClient(options.client);
  const { notes, texts, guard } = change;
  const mentions = notes.reduce((total, entry) => total + entry.mentions, 0);
  return batch(home, vault, 'the forget', 'forget', () => texts, options,
    () => {
      for (const entry of notes) {
        if (entry.line !== undefined && entry.text === null) throw new Error(`a forget adds no line to a note it deletes: ${entry.note}`);
        if (entry.line !== undefined) validate({ kind: 'log', text: entry.line });
      }
    },
    (write) => {
      guard?.check();
      const root = realpathSync(vault);
      const list = notes.map((entry): Step => {
        const counts = { notes: entry.notes, mentions: entry.mentions };
        if (entry.snapshot) {
          const file = locate(vault, entry.note);
          const now = current(file, entry.snapshot, write);
          const path = relative(root, file).split(sep).join('/');
          if (entry.text === null) return { path, text: '', added: [], counts, gone: true, put: () => remove(file, entry.note, now.stat) };
          const { text, added } = entry.line === undefined ? { text: entry.text, added: [] } : insert(entry.text, entry.note, [{ kind: 'log', text: entry.line }]);
          return { path, text, added, counts, put: () => replace(file, entry.note, text, now.stat) };
        }
        if (entry.text === null || entry.line === undefined) throw new Error(`a forget creates only its daily note: ${entry.note}`);
        const where = locateNew(vault, entry.note);
        const file = join(where.folder, ...where.missing, where.name);
        if (where.missing.length === 0 && lstatSync(file, { throwIfNoEntry: false })) throw new ConflictError(`${entry.note} appeared after it was read; read it again`);
        const { text, added } = insert(entry.text, entry.note, [{ kind: 'log', text: entry.line }]);
        const path = relative(where.root, file).split(sep).join('/');
        return { path, text, added, counts, put: () => putNew(where.folder, where.missing, file, text, 0o644, entry.note) };
      });
      if (guard && list[0]) {
        const put = list[0].put;
        list[0].put = () => {
          guard.redeem();
          put();
        };
      }
      return list;
    },
    (_, at) => [{ type: 'person.forgotten', count: mentions, at }]);
}

// One write of a batch of several notes (writeNotes). `fresh` is the text a missing note starts as.
// - append: record lines, each under its kind's heading with a new block id; a line the section holds is skipped.
// - meeting: a `### HH:MM title` meeting of a daily note with a new block id, unless the note has it, and its outcome
//   lines under it, each with its source and without an id; a line the meeting holds is skipped.
// - create: a new note of the text; a note that starts with the text stays as it is, one with other text is refused.
// - view: lines of a view of kinds.ts (`views`), without block ids (viewText), under its `### <under>` subsection when
//   given, one of `viewParts`. `screen`, when given, names the lines of
//   the view the screen reads, such as the daily review's lines from the plan, and leaves out those it copies from
//   notes the screen passed or names from rules.md; each must be one of its lines.
// - front: one change of the note's front matter (front.ts).
// - home: the Tasks embed of a project in Home.md (sections.ts); a missing Home.md stays missing, and one that cannot
//   take it stays as it is, and the batch reports why.
export type NoteWrite = { note: string; fresh?: string } & (
  | { kind: 'append'; additions: Addition[] }
  | { kind: 'meeting'; heading: string; lines: string[] }
  | { kind: 'create'; text: string }
  | { kind: 'view'; view: View; lines: string[]; screen?: string[]; under?: string }
  | { kind: 'front'; change: FrontChange }
  | { kind: 'home'; project: string }
);
// A confirmation token of a batch: `check` throws for a token that no longer allows it, `redeem` uses it up.
export type Guard = { check: () => void; redeem: () => void };

// The most lines of the weekly status, the five-minute limit of templates/core.md for the whole section.
const WEEKLY_MAX = 20;
const viewLine = /^- (?!\[.\]).*\(source: .+\)$/;
// The lines a view takes: a review's block of `###` headings, list lines and the health record; the Health block's list
// lines and record; and list lines that name their source for the weekly status and `Working with`.
const viewLines: Record<View, RegExp> = {
  Review: /^(|### [^\s#].*|- .*|<!-- health \{.*\} -->)$/,
  Health: /^(- .*|<!-- health \{.*\} -->)$/,
  'Weekly status': viewLine,
  'Working with': viewLine,
  // A line of text, never a heading, which would start a rule of the screen (screen.ts), nor a line of a rule's terms;
  // no code fence and no comment anywhere in it, which would hide the lines after it, and no block id, which only the
  // core gives.
  'Employer rules': /^(?! {0,3}#)(?!\s*(?:skip(?: line)?|lines)\s*:)(?!\s*(?:`{3,}|~{3,}))(?!.*(?:<!--|%%))(?=.*\S)(?!.* \^[A-Za-z0-9-]+\s*$).*$/i,
  'Review criteria': /^(?! {0,3}#)(?!\s*(?:`{3,}|~{3,}))(?!.*(?:<!--|%%))(?=.*\S)(?!.* \^[A-Za-z0-9-]+\s*$).*$/,
};

// Whether sections.ts finds the note's headings where note.ts and a Markdown reader do: the same heading rows, the
// view's own heading written as `## <view>`, and no setext heading (a `===` or `---` row under a paragraph row below
// the front matter), which neither parser reads as one.
function plainHeadings(text: string, view: View) {
  const note = parse(text);
  const rows = rowsOf(text.replace(/^\uFEFF/, ''));
  const level = levels(rows);
  const front = note.front?.lines.length ?? 0;
  const setext = rows.some((r, k) => k > front && level[k] === 0 && /^ {0,3}(=+|-+)[ \t]*$/.test(r) && level[k - 1] === 0 && rows[k - 1].trim() !== '');
  const heading = (row: string) => row.replace(/^\uFEFF/, '').replace(/\r?\n$|\r$/, '');
  const ours = rows.filter((_, k) => level[k]).map(heading).join('\n');
  const odd = note.sections.some((s) => s.level === 2 && s.title === view && heading(s.heading).trimEnd() !== `## ${view}`);
  return !setext && !odd && ours === note.sections.map((s) => heading(s.heading)).join('\n');
}

// The note's text with the view's lines. The review goes at the note's end, after a blank line, as `## Review` with its
// block; the Health lines under `### Health` of the first `## Review`; the weekly status and `Working with` lines under
// their heading, once each, the weekly status within WEEKLY_MAX lines unless the user grew it, and "- None" only to
// start it. The employer rules and review criteria go under their heading, or its `### <under>`, each line once, as
// written. A rules.md without `## Employer rules` gets it just above `## Your rules`, where a new vault has it, so the
// user's rules stay below it, or at its end without either; one with `## Your rules` above `## Employer rules` is
// refused. A note whose headings sections.ts reads otherwise than the user sees them is refused.
function viewText(note: string, text: string, view: View, lines: string[], under?: string) {
  if (view === 'Employer rules' || view === 'Review criteria') {
    if (!plainHeadings(text, view)) {
      throw new Error(`${note} has a heading that is indented, empty, underlined, closed with # or inside an indented code fence: write each heading as # at the line's start, and ## ${view} as just that, and run again`);
    }
    // A byte order mark would hide a heading on the first row from sections.ts: it stays in front of the result.
    const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
    let body = text.slice(bom.length);
    if (view === 'Employer rules') {
      const rows = rowsOf(body);
      const level = levels(rows);
      const at = (heading: string) => rows.findIndex((r, k) => level[k] === 2 && bare(r) === heading);
      const yours = at('## Your rules');
      if (at('## Employer rules') < 0 && yours >= 0) {
        rows.splice(yours, 0, ...(yours > 0 && rows[yours - 1].trim() !== '' ? [''] : []), '## Employer rules');
        body = `${rows.join('\n')}\n`;
      } else if (yours >= 0 && yours < at('## Employer rules')) {
        throw new Error(`${note} has ## Your rules above ## Employer rules: move ## Employer rules above it and run again`);
      }
    }
    const same = (row: string, line: string) => row.trimEnd() === line.trimEnd();
    return bom + addLines(note, body, [`## ${view}`, ...(under === undefined ? [] : [`### ${under}`])], unheld([], lines, same), same);
  }
  if (view === 'Review') {
    if (fenced(rowsOf(text))) throw new Error(`${note} ends inside a code fence that never closes; close it and run again`);
    return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}\n## Review\n\n${lines.join('\n')}\n`;
  }
  if (view === 'Health') return addLines(note, text, ['## Review', '### Health'], lines);
  if (view === 'Working with') return addLines(note, text, ['## Working with'], lines);
  const held = sectionRows(text, ['## Weekly status']);
  if (held === undefined) return addLines(note, text, ['## Weekly status'], lines.length > 0 ? lines : ['- None']);
  const items = held.filter((row) => row.startsWith('- '));
  const count = items.length + unheld(items, lines).length;
  if (count > WEEKLY_MAX && count > items.length) {
    throw new Error(`${note} would hold ${count} weekly status lines: at most ${WEEKLY_MAX}, so it reads in five minutes`);
  }
  return lines.length > 0 ? addLines(note, text, ['## Weekly status'], lines) : text;
}

// The new lines of a write that the screen reads.
function textsOf(write: NoteWrite) {
  switch (write.kind) {
    case 'append': return write.additions.map((item) => item.text);
    case 'meeting': return [write.heading, ...write.lines];
    case 'create': return noteLines(write.text);
    case 'view': return write.lines;
    case 'front': return 'add' in write.change ? [write.change.add] : 'to' in write.change ? write.change.to.split('\n') : [];
    case 'home': return [];
  }
}

// The write with its new lines as the people policy rewrote them.
function withTexts(write: NoteWrite, texts: string[]): NoteWrite {
  switch (write.kind) {
    case 'append': return { ...write, additions: write.additions.map((item, i) => ({ kind: item.kind, text: texts[i] })) };
    case 'meeting': return { ...write, heading: texts[0], lines: texts.slice(1) };
    case 'create': return { ...write, text: texts.join('') };
    case 'view': return { ...write, lines: texts };
    default: return write;
  }
}

// Checks a write by its shape, before the lock.
function checkWrite(write: NoteWrite) {
  const { note } = write;
  if (write.fresh !== undefined) wellFormed(`the new text of ${note}`, write.fresh);
  const daily = /^daily\/(\d{4}-\d{2}-\d{2})\.md$/.exec(note);
  switch (write.kind) {
    case 'append':
      for (const item of write.additions) {
        if (item.kind === 'meeting') throw new Error('a meeting goes in as a meeting write');
        validate(item);
      }
      return;
    case 'meeting':
      if (!daily || !isDate(daily[1])) throw new Error(`a meeting goes into a daily note, daily/<YYYY-MM-DD>.md: ${note}`);
      if (!/^### \d\d:\d\d \S/.test(write.heading)) throw new Error(`a meeting heading is ### HH:MM title: ${write.heading}`);
      validate({ kind: 'meeting', text: write.heading });
      for (const line of write.lines) {
        const parts = parseLine(line);
        if (/[\r\n]/.test(line) || !line.isWellFormed() || breaksSection(line) || !parts || parts.indent !== '' ||
          parts.marker !== '-' || parts.end !== '' || parts.id !== undefined || parts.author !== 'agent') {
          throw new Error(`a meeting line is a top-level - list line with a (source: ...) and without a block id: ${line}`);
        }
      }
      return;
    case 'create':
      wellFormed(note, write.text);
      return;
    case 'view': {
      if (!Object.hasOwn(views, write.view)) throw new Error(`no view under the heading ${write.view}`);
      const target = views[write.view];
      const where = target === 'daily' ? daily !== null && isDate(daily[1]) :
        target === 'people' ? /^people\/(?:[^/]+\/)?[^/]+\.md$/.test(note) : note === target;
      if (!where) {
        throw new Error(`the view ${write.view} goes into ${target === 'daily' ? 'a daily note, daily/<YYYY-MM-DD>.md' : target === 'people' ? 'a people note' : target}: ${note}`);
      }
      if (write.under !== undefined && !viewParts[write.view]?.includes(write.under)) {
        throw new Error(`the view ${write.view} has no subsection ${JSON.stringify(write.under)}`);
      }
      for (const line of write.lines) {
        if (/[\r\n]/.test(line) || !line.isWellFormed() || breaksSection(line) || !viewLines[write.view].test(line)) {
          throw new Error(`a line of the view ${write.view} is not of its form: ${JSON.stringify(line)}`);
        }
      }
      for (const line of write.screen ?? []) {
        if (!write.lines.includes(line)) throw new Error(`a line the screen reads is no line of the view ${write.view}: ${JSON.stringify(line)}`);
      }
      return;
    }
    case 'front': {
      // A Health answer or undo names its note by a Done line, which anyone can edit: raw material and hidden files stay out.
      const parts = note.split('/');
      if (parts[0] === 'inbox' || parts[0] === 'archive' || !parts.every((part) => isName(part) && !part.startsWith('.'))) {
        throw new Error(`a front matter change goes into a note outside inbox/, archive/ and hidden folders: ${note}`);
      }
      const rows = Object.values(write.change).join('\n');
      if (/\r/.test(rows) || !rows.isWellFormed()) throw new Error(`a front matter change of ${note} holds a carriage return or a lone surrogate`);
      return;
    }
    case 'home':
      if (note !== 'Home.md' || !/^[^/]+(\/[^/]+)?$/.test(write.project)) throw new Error(`a Home.md entry names a project note: ${write.project}`);
  }
}

// Writes the notes of `writes` in one batch of op `op`: one lock, one journal, one commit, one audit line (batch). The
// writes of one note apply in their order to the note as read under the lock; a note that ends as it was gets no write.
// A view or front batch writes one note. Each note follows the people policy of config.json in `home` (people.ts): a
// note it refuses refuses the batch; record, meeting, view and new note lines go in as the policy rewrites them, and a
// people note they reach gets the `consent` key; a front matter change gets neither, as a tick. The screen reads each
// write's new lines, as given and as rewritten. With `drop`, the daily run's batches leave out a line the screen finds
// instead of refusing (drop below). `guard` checks a token under the lock before the journal and uses it up right before
// the first note write. Returns the added lines with their notes, the notes it changed, and why a Home.md entry or a
// line stayed out.
// The rest is the batch's.
export async function writeNotes(
  home: string, vault: string, op: 'view' | 'front' | Multi, given: NoteWrite[], options: Options & { guard?: Guard; drop?: boolean },
) {
  checkClient(options.client);
  // Copies: a later change to the caller's objects changes nothing of the batch. `base` holds the writes as given, less
  // the lines a drop left out; `writes` the same as the policy rewrote them.
  const base: NoteWrite[] = structuredClone(given);
  let writes: NoteWrite[] = structuredClone(base);
  let notes = [...new Set(writes.map((write) => write.note))];
  if (notes.length === 0) return { added: [], changed: [], skipped: [] };
  if (!isMulti(op) && (notes.length > 1 || writes.some((write) => write.kind !== op))) throw new Error(`a ${op} batch makes ${op} writes to one note`);
  for (const note of notes) noteParts(vault, note);
  const dropped: string[] = [];
  const consent = new Map<string, string>();
  const kindOf = new Map<string, Kind>();
  const skipped: string[] = [];
  const changed: string[] = [];
  const out: (Added & { note: string })[] = [];
  // The note's file and, where it exists, its real path by the volume, for the people policy.
  const place = (note: string) => {
    const { folder, missing, name } = locateNew(vault, note);
    const file = join(folder, ...missing, name);
    return { file, exists: missing.length === 0 && lstatSync(file, { throwIfNoEntry: false }) !== undefined, stored: join(realpathSync.native(folder), ...missing, name) };
  };
  const texts = (root: string) => {
    writes = structuredClone(base);
    notes = [...new Set(writes.map((write) => write.note))];
    consent.clear();
    const screened: string[] = [];
    const people = policy(home);
    for (const note of notes) {
      const { file, stored, exists } = place(note);
      const paths = policyPaths(root, note, file, stored);
      const refused = noteRefusal(paths, people);
      if (refused) return refused;
      // A note this batch creates takes its first line from the caller, such as `# <name>`: the screen reads it, and in
      // roles mode a name the policy would rewrite is refused, as the note's file name holds the same text.
      const fresh = writes.find((write) => write.note === note && write.fresh !== undefined)?.fresh?.replace(/\n$/, '');
      if (fresh !== undefined && !exists) {
        const named = governed(home, root, paths, [fresh]);
        if ('rule' in named) return named;
        if (named.written[0] !== fresh) return refusals.name;
        screened.push(fresh);
      }
      for (const [i, write] of writes.entries()) {
        if (write.note !== note) continue;
        const own = textsOf(write);
        if (write.kind === 'front' || write.kind === 'home' || own.length === 0) {
          screened.push(...own, ...(write.kind === 'home' ? [write.project] : []));
          continue;
        }
        // A view's screen names the lines the agent supplied: only they go in as the policy rewrites them and are
        // screened; the others, copies of vault lines and lines the core builds such as undo data, go in as given.
        if (write.kind === 'view' && write.screen !== undefined) {
          const agent = write.screen;
          const named = agent.length === 0 ? { written: [] as string[], consent: undefined } : governed(home, root, paths, agent);
          if ('rule' in named) return named;
          writes[i] = { ...write, lines: write.lines.map((line) => (agent.includes(line) ? named.written[agent.indexOf(line)] : line)), screen: named.written };
          if (named.consent !== undefined) consent.set(note, named.consent);
          screened.push(...agent, ...named.written);
          continue;
        }
        const ruled = governed(home, root, paths, own, write.kind === 'create' ? '' : undefined);
        if ('rule' in ruled) return ruled;
        writes[i] = withTexts(write, ruled.written);
        if (ruled.consent !== undefined) consent.set(note, ruled.consent);
        screened.push(...(ruled.written === own ? own : [...own, ...ruled.written]));
      }
    }
    return screened;
  };
  const steps = (write: boolean) => {
    const root = realpathSync(vault);
    const list: Step[] = [];
    out.length = 0;
    skipped.length = 0;
    changed.length = 0;
    for (const note of notes) {
      const mine = writes.filter((entry) => entry.note === note);
      // Home.md is a view of the project notes: one that cannot be read or written leaves out its entries, and the
      // batch goes on; a missing one stays missing.
      const homeOnly = mine.every((entry) => entry.kind === 'home');
      const { file, exists } = place(note);
      let now;
      try {
        now = exists ? load(locate(vault, note), note) : undefined;
        if (now && write) {
          try {
            accessSync(file, constants.W_OK);
          } catch {
            throw new Error(`${note} is read-only`);
          }
        }
      } catch (error) {
        if (!homeOnly) throw error;
        skipped.push(...mine.map((entry) => `no Tasks embed of projects/${entry.kind === 'home' ? entry.project : ''}.md in ${note}: ${(error as Error).message}`));
        continue;
      }
      if (!now && homeOnly) continue;
      const first = mine[0];
      let text = now?.text ?? (first.kind === 'create' ? first.text : mine.find((entry) => entry.fresh !== undefined)?.fresh);
      if (text === undefined) throw new Error(`${note} is missing`);
      const date = consent.get(note);
      if (date !== undefined) text = withConsent(text, note, date);
      const ids: string[] = [];
      for (const entry of mine) {
        if (entry.kind === 'create') {
          if (now && !now.text.startsWith(entry.text)) throw new ConflictError(`${note} exists with other text`);
        } else if (entry.kind === 'append') {
          for (const item of entry.additions) {
            if (unheld(sectionRows(text, [`## ${kinds[item.kind].heading}`]) ?? [], [item.text]).length === 0) continue;
            const result = insert(text, note, [item]);
            text = result.text;
            ids.push(result.added[0].id);
            kindOf.set(result.added[0].id, item.kind);
          }
        } else if (entry.kind === 'meeting') {
          if (sectionRows(text, ['## Meetings', entry.heading]) === undefined) {
            const result = insert(text, note, [{ kind: 'meeting', text: entry.heading }]);
            text = result.text;
            ids.push(result.added[0].id);
            kindOf.set(result.added[0].id, 'meeting');
          }
          text = addLines(note, text, ['## Meetings', entry.heading], entry.lines);
        } else if (entry.kind === 'view') {
          text = viewText(note, text, entry.view, entry.lines, entry.under);
        } else if (entry.kind === 'front') {
          text = editFront(text, note, entry.change);
        } else {
          try {
            text = homeEntry(text, entry.project);
          } catch (error) {
            skipped.push(`no Tasks embed of projects/${entry.project}.md in ${note}: ${(error as Error).message}`);
          }
        }
      }
      if (text === now?.text) continue;
      changed.push(note);
      const rows = rowsOf(text);
      const added = ids.map((id): Added => {
        const at = rows.findIndex((row) => row.endsWith(` ^${id}`));
        return { id, line: at + 1, text: rows[at] };
      });
      out.push(...added.map((entry) => ({ ...entry, note })));
      const bytes = text;
      if (now) {
        list.push({ path: relative(root, file).split(sep).join('/'), text: bytes, added, put: () => replace(file, note, bytes, now.stat) });
      } else {
        const where = locateNew(vault, note);
        const path = relative(where.root, file).split(sep).join('/');
        list.push({ path, text: bytes, added, put: () => putNew(where.folder, where.missing, file, bytes, 0o644, note) });
      }
    }
    if (options.guard) {
      options.guard.check();
      const firstStep = list[0];
      const { redeem } = options.guard;
      if (firstStep) {
        const put = firstStep.put;
        firstStep.put = () => {
          redeem();
          put();
        };
      }
    }
    return list;
  };
  // Leaves out each line of `base` whose text, as given or as the policy rewrote it in `writes`, the screen found.
  const drop = (found: Map<string, string>) => {
    let removed = 0;
    const hit = (...texts: (string | undefined)[]) => texts.map((text) => (text === undefined ? undefined : found.get(text))).find(Boolean);
    const gone = new Set<number>();
    for (const note of new Set(base.map((write) => write.note))) {
      // A new note whose first line, or Home.md entry, goes takes all its writes and its entry along, and its one message
      // names no note: its path may hold the term.
      const fresh = base.find((write) => write.note === note && write.fresh !== undefined)?.fresh?.replace(/\n$/, '');
      const entry = (write: NoteWrite) => write.kind === 'home' && `projects/${write.project}.md` === note;
      const rule = place(note).exists ? undefined : hit(fresh, ...base.filter(entry).map((write) => write.kind === 'home' ? write.project : undefined));
      if (rule) {
        base.forEach((write, i) => (write.note === note || entry(write)) && gone.add(i));
        dropped.push(`a new note was left out by the rule ${JSON.stringify(rule)}`);
        removed++;
      }
    }
    base.forEach((write, i) => {
      if (gone.has(i)) return;
      const now = writes[i];
      const left = (rule: string | undefined) => {
        if (!rule) return false;
        dropped.push(`a line for ${write.note} was left out by the rule ${JSON.stringify(rule)}`);
        removed++;
        return true;
      };
      switch (write.kind) {
        case 'append': {
          const kept = write.additions.filter((item, j) => !left(hit(item.text, now.kind === 'append' ? now.additions[j]?.text : undefined)));
          if (kept.length === 0) gone.add(i);
          write.additions = kept;
          return;
        }
        case 'meeting': {
          const rewritten = now.kind === 'meeting' ? now : undefined;
          if (left(hit(write.heading, rewritten?.heading))) gone.add(i);
          else write.lines = write.lines.filter((line, j) => !left(hit(line, rewritten?.lines[j])));
          return;
        }
        case 'view': {
          const rewritten = now.kind === 'view' ? now : undefined;
          if (write.screen !== undefined) {
            // The agent's lines only, as the policy wrote them in the same order.
            const out = new Set(write.screen.filter((line, j) => left(hit(line, rewritten?.screen?.[j]))));
            if (out.size === 0) return;
            write.screen = write.screen.filter((line) => !out.has(line));
            write.lines = write.lines.filter((line) => !out.has(line));
          } else {
            const kept = write.lines.filter((line, j) => !left(hit(line, rewritten?.lines[j])));
            if (kept.length === write.lines.length) return;
            if (kept.length === 0) gone.add(i);
            write.lines = kept;
          }
          return;
        }
        case 'create':
          // Whole: a fix note without its heading would block a rerun of the plan.
          if (left(hit(...noteLines(write.text), ...(now.kind === 'create' ? noteLines(now.text) : [])))) gone.add(i);
          return;
        case 'front':
          if (left(hit(...textsOf(write)))) gone.add(i);
          return;
        case 'home':
          if (left(hit(write.project))) gone.add(i);
      }
    });
    // A Home.md entry of a project note the batch no longer creates goes too, without a message.
    const kept = base.filter((_, i) => !gone.has(i));
    for (const [i, write] of base.entries()) {
      if (write.kind === 'home' && !gone.has(i) && !kept.some((other) => other.note === `projects/${write.project}.md`) &&
        !place(`projects/${write.project}.md`).exists) gone.add(i);
    }
    const rest = base.filter((_, i) => !gone.has(i));
    base.length = 0;
    base.push(...rest);
    return { removed, left: base.length > 0 };
  };
  await batch(home, vault, notes.length === 1 ? notes[0] : `the ${op}`, op, texts, options, () => writes.forEach(checkWrite), steps,
    (added, at) => added.map(({ id }): VaultEvent => ({
      type: 'item.added', id, kind: kindOf.get(id)!, note: out.find((entry) => entry.id === id)!.note, client: options.client, at,
    })), options.drop ? drop : undefined);
  return { added: [...out], changed: [...changed], skipped: [...skipped, ...dropped] };
}

// A name in one folder: no separator, not . or ..
const isName = (s: string) => s !== '.' && s !== '..' && /^[^/\\\0-\x1f\x7f]+$/.test(s);
// The folder of a path in inbox/ that the daily run reads: null at the top, the folder one level down, undefined for any
// other path (deeper, skipped/, a dot folder, a separator in a name).
export function inboxFolder(path: string) {
  const [top, ...rest] = path.split('/');
  if (top !== 'inbox' || rest.length === 0 || rest.length > 2 || !rest.every(isName)) return undefined;
  if (rest.length === 1) return null;
  return rest[0].startsWith('.') || rest[0].toLowerCase() === 'skipped' ? undefined : rest[0];
}

// Whether `archived` is where a move put the inbox file `from`: archive/<date>/[<folder>[-<n>]/]<name>, its name the
// file's own or that name with the -<n> a taken one gets.
function archivedFrom(archived: string, from: string) {
  const folder = inboxFolder(from);
  const [dir, day, ...rest] = archived.split('/');
  const sub = folder === null ? rest.length === 1 : folder !== undefined && rest.length === 2 &&
    (rest[0] === folder || (rest[0].startsWith(`${folder}-`) && /^\d+$/.test(rest[0].slice(folder.length + 1))));
  const ext = extname(from);
  const stem = basename(from, ext);
  const last = rest.at(-1) ?? '';
  const same = last === basename(from) ||
    (last.startsWith(`${stem}-`) && last.endsWith(ext) && /^\d+$/.test(last.slice(stem.length + 1, last.length - ext.length)));
  return folder !== undefined && dir === 'archive' && isDate(day) && sub && same && rest.every(isName);
}

// A file move of moveFile: the inbox file `from` to archive/<date>/ (a file of inbox/<folder>/ to
// archive/<date>/<folder>/, or <folder>-<n>/ while a file holds that name), or with `back` the archived file `from` back
// to its inbox path `back`.
export type Move = { from: string; date: string } | { from: string; back: string };

// Moves one file of inbox/ to the archive, or an archived inbox file back, and returns its new path in the vault. The
// file never replaces another: a taken name gets -1, -2 and so on, chosen under the vault lock and taken by a hard link,
// or where the volume has none by an exclusive copy, before the source goes. Each folder of the target path must have
// its real path inside the vault; a missing one is made. The batch, op `move`, has an audit line with the hash of both
// paths, and no commit (`uncommitted: raw`): raw material stays out of git. It reads no text, so neither the people
// policy nor the screen applies, and it emits no event. `guard` checks a token under the lock and uses it up right
// before the move. The rest is the batch's.
export async function moveFile(home: string, vault: string, move: Move, options: Options & { guard?: Guard }) {
  checkClient(options.client);
  const { from } = move;
  const back = 'back' in move ? move.back : undefined;
  let dest = '';
  await batch(home, vault, from, 'move', () => [], options, () => {
    if (back === undefined) {
      if (inboxFolder(from) === undefined) throw new Error(`${from} is not a file in inbox/ or one of its folders`);
      if (!isDate((move as { date: string }).date)) throw new Error(`an archive date is YYYY-MM-DD: ${(move as { date: string }).date}`);
    } else if (inboxFolder(back) === undefined || !archivedFrom(from, back)) throw new Error(`${from} is no archived inbox file of ${back}`);
  }, () => {
    const root = realpathSync(vault);
    const top = realpathSync(join(root, from.split('/')[0]));
    const folder = realpathSync(join(root, dirname(from)));
    if (top !== join(root, from.split('/')[0]) || (folder !== top && !folder.startsWith(top + sep))) {
      throw new Error(`${from} lies outside the vault's ${from.split('/')[0]}/ folder`);
    }
    const src = join(folder, basename(from));
    if (!lstatSync(src).isFile()) throw new Error(`${from} is not a file`);
    let parts: string[];
    let name: string;
    if (back === undefined) {
      const date = (move as { date: string }).date;
      const sub = inboxFolder(from);
      let dir = sub ?? '';
      for (let n = 1; sub && lstatSync(join(root, 'archive', date, dir), { throwIfNoEntry: false })?.isDirectory() === false; n++) dir = `${sub}-${n}`;
      parts = ['archive', date, ...(sub ? [dir] : [])];
      name = basename(from);
    } else {
      parts = dirname(back).split('/');
      name = basename(back);
    }
    // The folder of the target path as far as it exists, and the folders below it to make. A link on the way is refused,
    // so the file lands in archive/ or inbox/ itself and recovery finds it there by name.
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
    const redeem = options.guard?.redeem;
    const guarded = () => {
      redeem?.();
      put();
    };
    return [{ path: dest, text: '', added: [], put: guarded, keep: 'raw', moved: sha256(`${from}\0${dest}`) }];
  }, () => []);
  return dest;
}

// Starts the git repository of the vault, which must have none, under the vault lock, with a first commit that holds
// the notes of the snapshots and nothing else (git.ts first). `sb init` runs it on a vault without a repository, and
// `sb migrate vault` after the user's yes, so each later commit of an agent can be reverted. A note that group or
// others cannot read stays out, as git stores its objects readable by others; with no note left, the first commit holds
// none. Throws ConflictError, and starts nothing, when a note changed after it was read. It writes no note, so it has
// no audit line, journal or event. Returns the commit.
export async function startRepository(
  home: string, vault: string, snapshots: Snapshot[], { client, wait = WAIT_MS }: Pick<Options, 'client' | 'wait'>,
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
    return first(root, files, (count) => `${client}: start the repository with ${count} notes`);
  } finally {
    release();
  }
}

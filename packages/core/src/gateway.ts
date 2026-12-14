// The write gateway: appends agent lines to a vault note under the vault lock, refuses a note that changed after the
// caller read it, and gives each new line a block id. Every other line of the note stays byte for byte; a people note
// also gets the `consent` key in its front matter when it has none (people.ts). It also creates a note at a path no
// file holds (create), fills an empty section of a note (fill), ticks one task line in place (tick), and gives the
// agent lines of a note's records that have none a block id in place, for `sb migrate vault` (addIds). Each batch
// commits to the vault's git repository and appends one audit line in the config folder; an append emits one event
// per line, a tick one. A batch whose new text breaks a rule of the screen (screen.ts), or that the people policy
// (people.ts) refuses, writes nothing to the vault: its
// refusal gets an audit line and a `rule.blocked` event that name the rule, never the text or the note.
// startRepository starts the vault's git repository under the vault lock.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  accessSync, type BigIntStats, closeSync, constants, fchmodSync, fstatSync, fsyncSync, ftruncateSync, linkSync, lstatSync,
  mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync,
  writeFileSync, writeSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { commit, findCommit, first, IndexError, prepare, type Uncommitted } from './git.ts';
import { type Kind, kinds } from './kinds.ts';
import { parseLine, serializeLine } from './line.ts';
import { parse } from './note.ts';
import { notePaths } from './paths.ts';
import { noteLines, noteRefusal, personNote, policy, rewrite, withConsent } from './people.ts';
import { records } from './records.ts';
import { rules, screen } from './screen.ts';

// A new line without its block id: a list line with its `(source: ...)`, or for a meeting its `### HH:MM title` line.
export type Addition = { kind: Kind; text: string };
// A line as written: its block id without the caret, its 1-based line number in the note and its text with the id.
export type Added = { id: string; line: number; text: string };
// The events of data-model.md §9: one for each line a batch adds, emitted after the batch's commit and audit line, or one
// for a batch the screen refuses, after its audit line.
export type VaultEvent =
  | { type: 'item.added'; id: string; kind: Kind; note: string; client: string; at: string }
  | { type: 'item.state_changed'; id: string; from: string; to: string; note: string; client: string; at: string }
  | { type: 'rule.blocked'; rule: string; client: string; at: string };
// The writer of a batch, such as `cli`, `mcp` or `hermes-home`: named in the commit, the audit line and the events.
// `dryRun` runs every check of the batch and returns its lines without writing anything (append, addIds).
export type Options = { client: string; wait?: number; onEvent?: (event: VaultEvent) => void; dryRun?: boolean };
// The kinds of batch: lines added under their headings, a new note, an empty section filled, a task line ticked, or
// block ids added to lines in place.
type Op = 'append' | 'create' | 'fill' | 'tick' | 'ids';
// What a later write compares: any change of the file, its replacement included, changes one of these.
type Stat = { dev: bigint; ino: bigint; mode: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint };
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
  ({ dev: s.dev, ino: s.ino, mode: s.mode, size: s.size, mtimeNs: s.mtimeNs, ctimeNs: s.ctimeNs });
const same = (a: Stat, b: Stat) =>
  a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.size === b.size && a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs;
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

// Replaces the note by a temporary file of its mode and a rename, after a last check that it is still the note read.
// Known limit: a save by an editor or a sync client between that check and the rename is lost, as no editor honors
// the lock.
function replace(file: string, path: string, text: string, read: Stat) {
  const temp = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      fchmodSync(fd, Number(read.mode & 0o7777n));
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (!same(stat(lstatSync(file, { bigint: true })), read)) {
      throw new ConflictError(`${path} changed while it was written; read it again`);
    }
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

// The audit record of a batch: its client, op, the ids of an append, a tick or an ids batch and its commit, never a
// note's text or path, as a path can name a person.
type Batch = { at: string; client: string } & ({ op: 'append' | 'tick' | 'ids'; ids: string[] } | { op: 'create' | 'fill' });
// The ops whose batch is found by its block ids and holds no hash of its write.
const withIds = (op: unknown) => op === 'append' || op === 'ids';
type AuditRecord = Batch & { commit: string | null; uncommitted?: Uncommitted };
// The audit record of a batch the screen or the people policy refused: the rule it broke, and no ids, as the batch
// wrote nothing.
type BlockedRecord = { at: string; client: string; op: Op; blocked: string };
// The audit journal `audit.pending` in the config folder holds the record of the batch in flight. Pending: written
// before the note write, with the branch head the commit builds on, or why the batch gets no commit; a create or fill
// adds `written`, the SHA-256 of the note's path in the vault, a NUL and its bytes after the write: the only sign of its
// write without new block ids, bound to its path without naming it. A tick holds it too: its line had its id before.
// Complete: the whole record, written when its audit line failed.
type Pending = Batch & { head: string | null; uncommitted?: Uncommitted; written?: string };
type Journal = { pending: Pending } | { record: AuditRecord };

const journalFile = (home: string) => join(home, 'audit.pending');
// The start of the commit subject of a batch; the note's path follows it.
const subject = (batch: Batch) => batch.op === 'append' ? `${batch.client}: add ${batch.ids.join(' ')} to ` :
  batch.op === 'tick' ? `${batch.client}: tick ${batch.ids[0]} in ` :
  batch.op === 'ids' ? `${batch.client}: id ${batch.ids.join(' ')} in ` : `${batch.client}: ${batch.op} `;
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

const reasons: readonly Uncommitted[] = ['no-repository', 'detached-head', 'note-not-clean', 'commit-failed', 'private'];
const isIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === 'string' && /^[a-z][0-9a-z]{6}$/.test(id));
const isBatch = (value: Record<string, unknown>) =>
  typeof value.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.at) && typeof value.client === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value.client) &&
  (withIds(value.op) ? isIds(value.ids) :
    value.op === 'tick' ? isIds(value.ids) && value.ids.length === 1 && value.ids[0].startsWith('t') :
    (value.op === 'create' || value.op === 'fill') && value.ids === undefined) &&
  (value.uncommitted === undefined || reasons.includes(value.uncommitted as Uncommitted));
// The known fields of a batch, so nothing else reaches the log.
const batchOf = (value: Record<string, unknown>): Batch => {
  const { at, client } = value as { at: string; client: string };
  return withIds(value.op) || value.op === 'tick' ? { at, client, op: value.op as 'append' | 'tick' | 'ids', ids: value.ids as string[] } :
    { at, client, op: value.op as 'create' | 'fill' };
};
// A pending create, fill or tick holds the hash of its write; an append or ids batch holds none.
const isWritten = (value: Record<string, unknown>) =>
  withIds(value.op) ? value.written === undefined : typeof value.written === 'string' && /^[0-9a-f]{64}$/.test(value.written);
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
    return { pending: { ...batchOf(p), head: p.head, ...(p.uncommitted && { uncommitted: p.uncommitted }), ...(p.written && { written: p.written }) } };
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
// append or ids batch is found by its ids; a create, fill or tick by its time, client, op and ids, as a line is ticked
// again after the user un-ticks it.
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
// note holds one of its block ids or, for a create, fill or tick, a Markdown file has the bytes of its write. Else an error
// that names the journal: the batch's note write is unknown.
function complete(file: string, root: string, { head, uncommitted, written, ...batch }: Pending): AuditRecord {
  const sign = withIds(batch.op) ? 'its block ids' : 'the bytes of its write';
  const fix = `check it, append its record to audit.jsonl if a note holds ${sign}, then remove it`;
  let found;
  try {
    const sha = head === null ? undefined : findCommit(root, head, subject(batch));
    if (sha) return { ...batch, commit: sha };
    if (batch.op === 'append' || batch.op === 'ids') {
      const ids = new RegExp(` \\^(${batch.ids.join('|')})[ \\t]*\\r?$`, 'm');
      found = markdown(root).some((path) => ids.test(readFileSync(join(root, path), 'utf8')));
    } else found = markdown(root).some((path) => sha256(Buffer.concat([Buffer.from(`${path}\0`), readFileSync(join(root, path))])) === written);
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

// Records a batch the screen or the people policy refused, by an audit line under the vault lock and a `rule.blocked`
// event after it, and throws its RuleError. A failure of the lock, the audit line or the event joins the error's message.
async function refuse(
  home: string, { rule, reason }: { rule: string; reason: string }, client: string, op: Op, wait: number,
  onEvent: Options['onEvent'],
): Promise<never> {
  const at = new Date().toISOString();
  const failures = [];
  try {
    const release = await lock(home, wait);
    try {
      const log = openAudit(home);
      try {
        appendAudit(log, { at, client, op, blocked: rule });
      } finally {
        closeSync(log);
      }
    } finally {
      release();
    }
  } catch (error) {
    failures.push(`its audit line failed: ${(error as Error).message}`);
  }
  try {
    onEvent?.({ type: 'rule.blocked', rule, client, at });
  } catch (error) {
    failures.push(`an event handler failed: ${error instanceof Error ? error.message : String(error)}`);
  }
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

// The change of a batch, checked against the note as it is: the note's path in the repository, through the real
// folders as git does not follow a symbolic link; its text before, undefined for a new note, and after; the lines it
// adds; `put`, the write itself, which runs after the journal; and `keep`, why the batch gets no commit when that is
// known before git is asked.
type Step = { path: string; before: string | undefined; text: string; added: Added[]; put: () => void; keep?: Uncommitted };

// A people folder behind a symbolic link holds people notes under another path, which the people policy does not read,
// so the vault takes no write. Its name in any case, as noteRefusal folds it.
function peopleFolder(root: string) {
  for (const name of readdirSync(root)) {
    if (name.toLowerCase() === 'people' && lstatSync(join(root, name)).isSymbolicLink()) {
      throw new Error(`the people folder ${name}/ of the vault is a symbolic link: make it a folder`);
    }
  }
}

// Runs a batch on the note `note` of the vault. `texts(root)`, given the vault's real path, returns the new lines the
// screen reads, or the refusal of a policy such as the people policy of every batch (people.ts); `validate` throws for a change
// the gateway refuses by its shape; `step(write)` checks the note and returns the change. Inside the lock, a
// journal an earlier batch left behind is completed first (recover). The batch's record goes to the journal before the
// write; the batch is committed to the vault's git repository when the note was clean there (git.ts), one audit line
// records it and the journal goes. After the lock, `onEvent` gets the events `eventsOf` gives; its error propagates,
// inside the error below when there is one. Throws RuleError, and writes nothing to the vault, when the policy refuses
// the batch or a line breaks a rule of the screen (refuse); ConflictError, and writes nothing, when the note changed
// after it was read or, for a create, exists; LockError when the lock stays held for `wait` ms; an error, and writes
// nothing, when the vault's people folder is a symbolic link or a journal left behind cannot be completed; an error that names the note when its commit, its git index
// entry or its audit line failed, after its events. A dry run runs the checks of the policy, the lines and the note
// without the lock and returns the step's lines. It checks no write access (lock, audit log, a read-only note) and
// writes no note, folder, journal, audit line, commit or event; a batch the policy or the screen refuses throws its
// RuleError without them.
async function batch(
  home: string, vault: string, note: string, op: Op, texts: (root: string) => string[] | { rule: string; reason: string },
  { client, wait = WAIT_MS, onEvent, dryRun }: Options,
  validate: () => void, step: (write: boolean) => Step, eventsOf: (added: Added[], at: string) => VaultEvent[],
) {
  const root = outsideVault(home, vault);
  peopleFolder(root);
  // Before the validation, whose errors quote the text.
  const screened = texts(root);
  const blocked = Array.isArray(screened) ? screen(rules(root), screened) : screened;
  if (blocked && dryRun) throw new RuleError(blocked.rule, blocked.reason);
  if (blocked) return refuse(home, blocked, client, op, wait, onEvent);
  validate();
  if (dryRun) return step(false).added;
  const release = await lock(home, wait);
  let result;
  try {
    // Again under the lock: a link made while the batch waited for it.
    peopleFolder(root);
    const { path, before, text, added, put, keep } = step(true);
    // Before the write, so an error of the audit log, of its journal or of git writes nothing.
    const log = openAudit(home);
    try {
      recover(home, root, log);
      const base = keep ? { uncommitted: keep } : prepare(root, path, before);
      const at = new Date().toISOString();
      const record: Batch = op === 'create' || op === 'fill' ? { at, client, op } : { at, client, op, ids: added.map((entry) => entry.id) };
      const written = withIds(op) ? {} : { written: sha256(`${path}\0${text}`) };
      try {
        writeJournal(home, { pending: { ...record, ...('uncommitted' in base ? { head: null, uncommitted: base.uncommitted } : { head: base.head }), ...written } });
        put();
      } catch (error) {
        // The note stays as it was, so its batch needs no audit line, and a journal left for it would refuse every
        // later write. The caller gets the write's error, such as a ConflictError.
        try {
          rmSync(journalFile(home), { force: true });
        } catch (journalError) {
          throw new Error(`${note} stayed as it was, but the audit journal ${journalFile(home)} of its batch could not be ` +
            `removed: ${(journalError as Error).message}; remove it`, { cause: error });
        }
        throw error;
      }
      let sha = null;
      let uncommitted: Uncommitted | undefined;
      const failures = [];
      if ('uncommitted' in base) {
        uncommitted = base.uncommitted;
      } else {
        try {
          sha = commit(base, text, `${subject(record)}${path}`);
        } catch (error) {
          if (error instanceof IndexError) {
            sha = error.sha;
            failures.push({ error, what: 'not staged' });
          } else {
            uncommitted = 'commit-failed';
            failures.push({ error: error as Error, what: 'not committed' });
          }
        }
      }
      const audit: AuditRecord = { ...record, commit: sha, ...(uncommitted && { uncommitted }) };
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
      result = { added, events: eventsOf(added, at), failures };
    } finally {
      closeSync(log);
    }
  } finally {
    release();
  }
  const { added, events, failures } = result;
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
    const what = failures.map(({ error, what }) => `${what}: ${error.message}`).join('; ');
    const done = withIds(op) ? `${added.map((entry) => entry.id).join(' ')} were written` : `the ${op} was written`;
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
      return { path, before: now.text, text, added, put: () => replace(file, note, text, now.stat) };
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
      return { path, before: now.text, text, added, put: () => replace(file, note, text, now.stat) };
    },
    () => []);
}

// The lines of a text that the screen reads, and its check: one line of well-formed text each.
const textLines = (text: string) => text.split(/\r?\n/);
function wellFormed(what: string, text: string) {
  // A lone surrogate would reach the note as U+FFFD, unlike the text written.
  if (!text.isWellFormed()) throw new Error(`${what} holds a lone surrogate`);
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
    const put = () => {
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
        // Only what this write made: its file and its folders.
        if (fd !== undefined) rmSync(file, { force: true });
        for (const dir of made.reverse()) {
          try {
            rmdirSync(dir);
          } catch {}
        }
        if (code(error) === 'EEXIST') throw new ConflictError(`${path} or a folder of its path appeared while it was written`);
        throw error;
      }
    };
    return {
      path: relative(root, file).split(sep).join('/'), before: undefined, text: bytes, added: [], put,
      ...(options.private && { keep: 'private' as const }),
    };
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
    if (!/^[^\s#](?:[^\r\n#]*[^\s#])?$/.test(heading)) throw new Error(`not a heading: ${JSON.stringify(heading)}`);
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
    return { path, before: now.text, text: result.text, added: [], put: () => replace(file, note, result.text, now.stat) };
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
      return {
        path, before: now.text, text: changed, added: [{ id, line, text }],
        put: () => {
          redeem();
          replace(file, note, changed, now.stat);
        },
      };
    },
    (_, at) => [{ type: 'item.state_changed', id, from, to: 'done', note, client: options.client, at }]);
  return added;
}

// Starts the git repository of the vault, which must have none, under the vault lock, with a first commit that holds
// the notes of the snapshots as read and nothing else (git.ts first). `sb migrate vault` runs it after the user's yes,
// with the notes it is about to give block ids, so each later commit of theirs can be reverted. A note that group or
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
      const { text, stat: now } = current(file, snapshot, false);
      if ((now.mode & 0o044n) !== 0o044n) return [];
      return [{ path: relative(root, file).split(sep).join('/'), text, mode: (now.mode & 0o100n) === 0n ? '100644' : '100755' }];
    });
    return first(root, files, (count) => `${client}: start the repository with ${count} notes`);
  } finally {
    release();
  }
}

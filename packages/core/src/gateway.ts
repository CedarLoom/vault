// The write gateway: appends agent lines to a vault note under the vault lock, refuses a note that changed after the
// caller read it, and gives each new line a block id. Every other line of the note stays byte for byte. Each batch
// commits to the vault's git repository, appends one audit line in the config folder and emits one event per line. A
// batch whose new text breaks a rule of the screen (screen.ts) writes nothing to the vault: its refusal gets an audit
// line and a `rule.blocked` event that name the rule, never the text.
import { randomBytes, randomInt } from 'node:crypto';
import {
  accessSync, type BigIntStats, closeSync, constants, fchmodSync, fstatSync, fsyncSync, ftruncateSync, linkSync, lstatSync,
  openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { commit, findCommit, IndexError, prepare, type Uncommitted } from './git.ts';
import { parseLine } from './line.ts';
import { parse } from './note.ts';
import { notePaths } from './paths.ts';
import { rules, screen } from './screen.ts';

// The line records by data-model.md §2: the block id prefix of each and the level-2 heading its lines go under.
export const kinds = {
  task: { prefix: 't', heading: 'Tasks' },
  commitment: { prefix: 'c', heading: 'Commitments' },
  decision: { prefix: 'd', heading: 'Decisions' },
  log: { prefix: 'l', heading: 'Log' },
  achievement: { prefix: 'a', heading: 'Wins' },
  claim: { prefix: 'k', heading: 'Claims' },
  meeting: { prefix: 'm', heading: 'Meetings' },
} as const;
export type Kind = keyof typeof kinds;

// A new line without its block id: a list line with its `(source: ...)`, or for a meeting its `### HH:MM title` line.
export type Addition = { kind: Kind; text: string };
// A line as written: its block id without the caret, its 1-based line number in the note and its text with the id.
export type Added = { id: string; line: number; text: string };
// The events of data-model.md §9: one for each line a batch adds, emitted after the batch's commit and audit line, or one
// for a batch the screen refuses, after its audit line.
export type VaultEvent =
  | { type: 'item.added'; id: string; kind: Kind; note: string; client: string; at: string }
  | { type: 'rule.blocked'; rule: string; client: string; at: string };
// The writer of a batch, such as `cli`, `mcp` or `hermes-home`: named in the commit, the audit line and the events.
// `dryRun` runs every check of the batch and returns its lines without writing anything (append).
export type Options = { client: string; wait?: number; onEvent?: (event: VaultEvent) => void; dryRun?: boolean };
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
// A batch the screen refused. `rule` is the rule's heading in `rules.md`, or `secret: <kind>`; the message names it
// and, when they failed, the refusal's audit line or event, never the text.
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

// The absolute path of a note: a relative `.md` path without a hidden, empty, `.` or `..` part, in a folder whose real
// path lies inside the vault's.
function locate(vault: string, path: string) {
  if (!isAbsolute(vault)) throw new Error(`the vault must be an absolute path: ${vault}`);
  const parts = path.split('/');
  if (!path.endsWith('.md') || /[\\\0]/.test(path) || parts.some((part) => part === '' || part.startsWith('.'))) {
    throw new Error(`not a note path inside the vault: ${path}`);
  }
  const root = realpathSync(vault);
  const folder = realpathSync(join(root, dirname(path)));
  if (folder !== root && !folder.startsWith(root + sep)) throw new Error(`${path} lies outside the vault`);
  return join(folder, basename(path));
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

// The note's text with the additions under their headings, and each added line with its id and line number.
function insert(text: string, path: string, additions: Addition[]) {
  let lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n';
  const ids = new Set(Array.from(text.matchAll(/ \^([A-Za-z0-9-]+)[ \t]*\r?$/gm), (match) => match[1]));
  const added: { id: string; at: number; text: string }[] = [];
  for (const { kind, text: body } of additions) {
    const { prefix, heading } = kinds[kind];
    let id;
    do {
      id = prefix + Array.from({ length: ID_LENGTH }, () => randomInt(36).toString(36)).join('');
    } while (ids.has(id));
    ids.add(id);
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

// The audit record of a batch: its client, ids and commit, never a note's text or path, as a path can name a person.
type AuditRecord = { at: string; client: string; op: 'append'; ids: string[]; commit: string | null; uncommitted?: Uncommitted };
// The audit record of a batch the screen refused: the rule it broke, and no ids, as the batch wrote nothing.
type BlockedRecord = { at: string; client: string; op: 'append'; blocked: string };
// The audit journal `audit.pending` in the config folder holds the record of the batch in flight, with no more than
// the record holds. Pending: written before the note write, with the branch head the commit builds on, or why the
// batch gets no commit. Complete: the whole record, written when its audit line failed.
type Pending = Omit<AuditRecord, 'commit' | 'uncommitted'> & { head: string | null; uncommitted?: Uncommitted };
type Journal = { pending: Pending } | { record: AuditRecord };

const journalFile = (home: string) => join(home, 'audit.pending');
// The start of the commit subject of a batch; the note's path follows it.
const subject = (client: string, ids: string[]) => `${client}: add ${ids.join(' ')} to `;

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

const reasons: readonly Uncommitted[] = ['no-repository', 'detached-head', 'note-not-clean', 'commit-failed'];
const isIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === 'string' && /^[a-z][0-9a-z]{6}$/.test(id));
const isBatch = (value: Record<string, unknown>) =>
  typeof value.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.at) && typeof value.client === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value.client) &&
  value.op === 'append' && isIds(value.ids) &&
  (value.uncommitted === undefined || reasons.includes(value.uncommitted as Uncommitted));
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
  if (p && isBatch(p) && (p.head === null ? p.uncommitted !== undefined : isSha(p.head) && p.uncommitted === undefined)) {
    return { pending: { at: p.at, client: p.client, op: 'append', ids: p.ids, head: p.head, ...(p.uncommitted && { uncommitted: p.uncommitted }) } };
  }
  if (r && isBatch(r) && (r.commit === null ? r.uncommitted !== undefined : isSha(r.commit) && r.uncommitted === undefined)) {
    return { record: { at: r.at, client: r.client, op: 'append', ids: r.ids, commit: r.commit, ...(r.uncommitted && { uncommitted: r.uncommitted }) } };
  }
  // Its content stays out of the error, which a client may pass on.
  throw new Error(`the audit journal ${file} is not a journal; ` +
    'check it, append its record to audit.jsonl if it holds one, then remove it');
}

// Where the log holds a record of these ids: 'line' on a whole line, 'unterminated' on a last line that is a whole
// record without its newline, as a crash during its append can leave it, else undefined. A torn line never counts.
function logged(home: string, ids: string[]) {
  const key = JSON.stringify(ids);
  const holds = (line: string) => {
    try {
      return JSON.stringify(JSON.parse(line).ids) === key;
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
// block ids in a note shows that the note write landed; the record then says why it has no commit. Any other journal
// is reported and kept: the batch is refused, as its own journal would take the place of the one left behind.
function recover(home: string, root: string, log: number) {
  const journal = readJournal(home);
  if (!journal) return;
  const file = journalFile(home);
  const batch = 'record' in journal ? journal.record : journal.pending;
  // A crash between the synced audit line and the removal leaves a journal the log already holds.
  const found = logged(home, batch.ids);
  if (found === 'unterminated') writeAudit(log, fstatSync(log).size, '\n');
  else if (!found) appendAudit(log, 'record' in journal ? journal.record : complete(file, root, journal.pending));
  unlinkSync(file);
}

// The record of a pending batch: with its commit, found by its subject after its head, or without a commit when a
// note holds one of its block ids. Else an error that names the journal: the batch's note write is unknown.
function complete(file: string, root: string, { head, uncommitted, ...batch }: Pending): AuditRecord {
  const fix = 'check it, append its record to audit.jsonl if a note holds its block ids, then remove it';
  let found;
  try {
    const sha = head === null ? undefined : findCommit(root, head, subject(batch.client, batch.ids));
    if (sha) return { ...batch, commit: sha };
    const ids = new RegExp(` \\^(${batch.ids.join('|')})[ \\t]*\\r?$`, 'm');
    found = markdown(root).some((path) => ids.test(readFileSync(join(root, path), 'utf8')));
  } catch (error) {
    throw new Error(`the audit journal ${file} cannot be completed: ${(error as Error).message}; ${fix}`, { cause: error });
  }
  if (found) return { ...batch, commit: null, uncommitted: uncommitted ?? 'commit-failed' };
  throw new Error(`the audit journal ${file} holds a batch whose note write is unknown: ` +
    `${JSON.stringify({ ...batch, head, ...(uncommitted && { uncommitted }) })}. No commit after its head and no note ` +
    'holds its block ids. If a note held them, append its record with "commit" set to the commit that holds them, or ' +
    'to null, to audit.jsonl; then remove the journal');
}

// Every Markdown file the gateway can write: the notes, and those in inbox/ and archive/.
function markdown(root: string) {
  const raw = ['inbox', 'archive'].filter((dir) => lstatSync(join(root, dir), { throwIfNoEntry: false })?.isDirectory());
  return [...notePaths(root), ...raw.flatMap((dir) => notePaths(root, dir))];
}

// Records a batch the screen refused, by an audit line under the vault lock and a `rule.blocked` event after it, and
// throws its RuleError. A failure of the lock, the audit line or the event joins the error's message.
async function refuse(
  home: string, { rule, reason }: { rule: string; reason: string }, client: string, wait: number,
  onEvent: Options['onEvent'],
): Promise<never> {
  const at = new Date().toISOString();
  const failures = [];
  try {
    const release = await lock(home, wait);
    try {
      const log = openAudit(home);
      try {
        appendAudit(log, { at, client, op: 'append', blocked: rule });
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

// The note as read now, which must still be the snapshot, with the additions inserted. Throws ConflictError when the
// note changed after the snapshot was read, and an error for a note the lines cannot go into or, for a write, a
// read-only one.
function inserted(file: string, snapshot: Snapshot, items: Addition[], write: boolean) {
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
  return { now, ...insert(now.text, note, items) };
}

// Appends the lines to the note of the snapshot, each under its kind's heading with a new block id, and returns them.
// `home` is the config folder ($SECOND_BRAIN_HOME), which holds the vault lock, the audit log and its journal. Inside
// the lock, a journal an earlier batch left behind is completed first (recover). The batch's record goes to the
// journal before the note write; the batch is committed to the vault's git repository when the note was clean there
// (git.ts), one audit line records it and the journal goes. After the lock, `onEvent` gets one `item.added` per line;
// its error propagates, inside the error below when there is one. Throws RuleError, and writes nothing to the vault,
// when a line breaks a rule of the screen (refuse); ConflictError, and writes nothing, when the note changed after the
// snapshot was read; LockError when the lock stays held for `wait` ms; an error, and writes nothing, when a journal
// left behind cannot be completed; an error that names the written ids when their commit, their git index entry or
// their audit line failed, after their events. A dry run runs the checks of the lines and the note without the lock and
// returns the lines with block ids they would get. It checks no write access (lock, audit log, a read-only note) and
// writes no note, journal, audit line, commit or event; a line the screen refuses throws its RuleError without them.
export async function append(
  home: string, snapshot: Snapshot, additions: Addition[], { client, wait = WAIT_MS, onEvent, dryRun }: Options,
) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(client)) {
    throw new Error(`a client is a name of lowercase letters, digits and dashes: ${JSON.stringify(client)}`);
  }
  // Copies: a later change to the caller's objects, such as by a listener, changes neither the lines nor the events.
  const items = additions.map(({ kind, text }): Addition => ({ kind, text }));
  const note = snapshot.path;
  if (items.length === 0) return [];
  const file = locate(snapshot.vault, note);
  const root = realpathSync(snapshot.vault);
  const config = realpathSync(home);
  if (config === root || config.startsWith(root + sep)) throw new Error(`the config folder ${home} lies inside the vault`);
  // Before the validation, whose errors quote the text.
  const blocked = screen(rules(root), items.map((item) => item.text));
  if (blocked && dryRun) throw new RuleError(blocked.rule, blocked.reason);
  if (blocked) return refuse(home, blocked, client, wait, onEvent);
  for (const item of items) validate(item);
  if (dryRun) return inserted(file, snapshot, items, false).added;
  const release = await lock(home, wait);
  let result;
  try {
    const { now, text, added } = inserted(file, snapshot, items, true);
    // The note's path in the repository: through the real folders, as git does not follow a symbolic link.
    const path = relative(root, file).split(sep).join('/');
    // Before the write, so an error of the audit log, of its journal or of git writes nothing.
    const log = openAudit(home);
    try {
      recover(home, root, log);
      const base = prepare(root, path, now.text);
      const ids = added.map((entry) => entry.id);
      const at = new Date().toISOString();
      const batch = { at, client, op: 'append' as const, ids };
      try {
        writeJournal(home, { pending: { ...batch, ...('uncommitted' in base ? { head: null, uncommitted: base.uncommitted } : { head: base.head }) } });
        replace(file, note, text, now.stat);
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
          sha = commit(base, text, `${subject(client, ids)}${path}`);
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
      const record: AuditRecord = { ...batch, commit: sha, ...(uncommitted && { uncommitted }) };
      let logged = false;
      try {
        appendAudit(log, record);
        logged = true;
      } catch (error) {
        // The next write appends the record from the journal.
        const missing = `without its audit line ${JSON.stringify(record)}`;
        try {
          writeJournal(home, { record });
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
      const events = added.map(({ id }, i): VaultEvent => ({ type: 'item.added', id, kind: items[i].kind, note, client, at }));
      result = { added, ids, events, failures };
    } finally {
      closeSync(log);
    }
  } finally {
    release();
  }
  const { added, ids, events, failures } = result;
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
    throw new Error(`${note}: ${ids.join(' ')} were written but ${what}`, { cause: failures[0].error });
  }
  return added;
}

// The write gateway: appends agent lines to a vault note under the vault lock, refuses a note that changed after the
// caller read it, and gives each new line a block id. Every other line of the note stays byte for byte. Each batch
// commits to the vault's git repository, appends one audit line in the config folder and emits one event per line. A
// batch whose new text breaks a rule of the screen (screen.ts) writes nothing to the vault: its refusal gets an audit
// line and a `rule.blocked` event that name the rule, never the text.
import { randomBytes, randomInt } from 'node:crypto';
import {
  accessSync, type BigIntStats, closeSync, constants, fchmodSync, fstatSync, fsyncSync, ftruncateSync, linkSync, lstatSync,
  openSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { commit, IndexError, prepare, type Uncommitted } from './git.ts';
import { parseLine } from './line.ts';
import { parse } from './note.ts';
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
export type Options = { client: string; wait?: number; onEvent?: (event: VaultEvent) => void };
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
// FIFO there fails at once instead of holding the lock until a reader comes.
function openAudit(home: string) {
  const file = join(home, 'audit.jsonl');
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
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

// Appends the record as one whole line. On a failure the log is cut back to its size before, so no torn line stays
// for the next line to join.
function appendAudit(fd: number, record: object) {
  const bytes = Buffer.from(`${JSON.stringify(record)}\n`);
  const size = fstatSync(fd).size;
  try {
    for (let done = 0; done < bytes.length;) {
      const written = writeSync(fd, bytes, done);
      if (written === 0) throw new Error('the audit log took no bytes');
      done += written;
    }
  } catch (error) {
    ftruncateSync(fd, size);
    throw error;
  }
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

// Appends the lines to the note of the snapshot, each under its kind's heading with a new block id, and returns them.
// `home` is the config folder ($SECOND_BRAIN_HOME), which holds the vault lock and the audit log. Inside the lock, the
// batch is committed to the vault's git repository when the note was clean there (git.ts), and one audit line records
// it. After the lock, `onEvent` gets one `item.added` per line; its error propagates, inside the error below when there
// is one. Throws RuleError, and writes nothing to the vault, when a line breaks a rule of the screen (refuse);
// ConflictError, and writes nothing, when the note changed after the snapshot was read; LockError when the lock stays
// held for `wait` ms; an error that names the written ids when their commit, their git index entry or their audit line
// failed, after their events.
export async function append(
  home: string, snapshot: Snapshot, additions: Addition[], { client, wait = WAIT_MS, onEvent }: Options,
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
  if (blocked) return refuse(home, blocked, client, wait, onEvent);
  for (const item of items) validate(item);
  const release = await lock(home, wait);
  let result;
  try {
    const now = load(file, note);
    if (!same(now.stat, snapshot.stat) || now.text !== snapshot.text) {
      throw new ConflictError(`${note} changed after it was read; read it again`);
    }
    // The rename needs no write access to the note, so a note the user made read-only is refused here.
    try {
      accessSync(file, constants.W_OK);
    } catch {
      throw new Error(`${note} is read-only`);
    }
    const { text, added } = insert(now.text, note, items);
    // The note's path in the repository: through the real folders, as git does not follow a symbolic link.
    const path = relative(root, file).split(sep).join('/');
    // Before the write, so an error of the audit log or of git writes nothing.
    const log = openAudit(home);
    try {
      const base = prepare(root, path, now.text);
      replace(file, note, text, now.stat);
      const ids = added.map((entry) => entry.id);
      let sha = null;
      let uncommitted: Uncommitted | undefined;
      const failures = [];
      if ('uncommitted' in base) {
        uncommitted = base.uncommitted;
      } else {
        try {
          sha = commit(base, text, `${client}: add ${ids.join(' ')} to ${path}`);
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
      const at = new Date().toISOString();
      // The batch's client, ids and commit, never a note's text or path: a path can name a person.
      const record = { at, client, op: 'append', ids, commit: sha, ...(uncommitted && { uncommitted }) };
      try {
        appendAudit(log, record);
      } catch (error) {
        failures.push({ error: error as Error, what: `without its audit line ${JSON.stringify(record)}` });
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

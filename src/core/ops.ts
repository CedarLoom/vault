// The record operations of the write gateway: an achievement is one line in its kind's shape of the vault's schema
// under its heading, through append, skipped when the note holds its twin. A decision is superseded through
// supersede, after its preview and checked again under the vault lock.
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { IsoDate } from '../schema/index.ts';
import {
  type Added, append, ConflictError, locateNew, namedViewIssue, type NoteWrite, type Options, outsideVault, read, rewrite, type Snapshot, supersede, textsOf, writeNotes,
} from './gateway.ts';
import { emptyValue, frontMatterIssues } from './health.ts';
import { parseLine, serializeLine } from './line.ts';
import { parse, serialize } from './note.ts';
import { notePaths } from './paths.ts';
import { article, type Item, normalized, recordIssues, records, unfenced } from './records.ts';
import { keepsNoPersonalData, loadSchema, noteKindOf, type Schema } from './schema.ts';
import { rules, screen } from './screen.ts';

// A new decision, accepted on `date`.
export type DecisionInput = { date: string; text: string; source: string; ref?: string; owner?: string };
// A new win of `date`: one `[seen:: …]` per person who saw it, one `[criterion:: …]` per review criterion it evidences;
// `goal` is a goal id of goals.md without caret, such as g-cust, or a goal's name, the text before the first colon of
// its goal line.
export type AchievementInput = {
  date: string; text: string; source: string; kind: string; effect?: string; part?: string; seen?: string[];
  scope?: string; evidence?: string; criteria?: string[]; goal?: string; project?: string;
};
// The line as written, or for a skipped line its twin: the twin's block id when it has one, its line and text; or for a
// dry run (Options) the line it would write, without its block id, and its line number.
export type Result = (Added & { note: string; skipped?: undefined; dryRun?: undefined }) |
  { note: string; skipped: 'duplicate'; id?: string; line: number; text: string } |
  { note: string; skipped?: undefined; dryRun: true; line: number; text: string };

// A record the operation refuses by its own input: a line that breaks its kind's shape or schema, or a note it may not
// go into. It writes nothing.
export class ShapeError extends Error {
  override name = 'ShapeError';
}

type Fields = [string, string | string[] | undefined][];

// The kinds the operations write or edit.
type ListKind = 'decision' | 'achievement';
// A block id or goal id, which the line writes with its caret and reads back without.
const blockRef = (key: string, value: string) => key === 'supersedes' || (key === 'goal' && /^g-[0-9a-z-]+$/.test(value));

// Throws when the record as read back breaks its kind in the vault's schema. The error can quote the name of a field
// the text holds, so it comes after the screen.
function check(schema: Schema, item: Item) {
  const issues = recordIssues(schema, item);
  if (issues.length > 0) throw new ShapeError(`${article(item.kind)} line breaks its kind: ${issues.join('; ')}`);
}

// The kind's spec in the vault's schema, which may lack it.
function specOf(schema: Schema, kind: ListKind) {
  const spec = Object.hasOwn(schema.kinds, kind) ? schema.kinds[kind] : undefined;
  if (spec === undefined) throw new ShapeError(`the vault's schema.json has no kind ${kind}`);
  return spec;
}

function unchanged(kind: ListKind, lost: string[]) {
  if (lost.length > 0) {
    throw new ShapeError(`${article(kind)} line would not read back as given: its ${lost.join(', ')} would change, such as by a ` +
      'line break, a field in the text or a parenthesis in the source');
  }
}

// A line to add, and its check after the screen: it throws when the line breaks its kind's shape, else returns the test
// for the line's twin.
type Draft = { line: string; verify: () => (item: Item) => boolean };

// The line of a dated record, an achievement or decision, with its fields in the order given and one field per value of
// a list. Its twin is a line of its kind with the same normalized text.
function shape(schema: Schema, kind: ListKind, date: string, text: string, source: string, fields: Fields): Draft {
  const given: [string, string][] = fields.flatMap(([key, value]) =>
    value === undefined ? [] : [value].flat().map((one): [string, string] => [key, one]),
  );
  const body = `${text}${given.map(([key, value]) => ` [${key}:: ${blockRef(key, value) ? '^' : ''}${value}]`).join('')}`;
  const line = `- ${date} ${body} (source: ${source})`;
  const { heading } = specOf(schema, kind);
  const read = (text: string) => records(schema, parse(`## ${heading}\n${text}\n`), 'note.md');
  const verify = () => {
    const items = read(line);
    const only = items.length === 1 ? items[0] : undefined;
    if (only !== undefined) check(schema, only);
    const back = only?.record;
    const readBack = Object.entries(back?.fields ?? {}).flatMap(([key, value]) => [value].flat().map((one) => [key, one]));
    unchanged(kind, [
      ...(back?.date === date ? [] : ['date']), ...(back?.text === body ? [] : ['text']),
      ...(back?.source === source ? [] : ['source']),
      ...(JSON.stringify(readBack) === JSON.stringify(given) ? [] : ['fields']),
    ]);
    const same = items[0]?.parts && normalized(items[0].parts);
    return (item: Item) => item.kind === kind && same !== undefined && item.parts !== undefined && normalized(item.parts) === same;
  };
  return { line, verify };
}

// Writes the line under its kind's heading of the snapshot's note, or skips it when the note holds the twin of the
// line. A skip writes nothing: no lock, commit or event. A line the screen refuses goes to append before its shape is
// checked, whose errors can quote the text: append's refusal names the rule, never the text, by an event.
// The raw folder, `inbox` or `archive`, a note lies in by the real folders, as the gateway writes through them, in any
// case: a symbolic link into inbox/ is inbox/. Undefined for any other note.
function rawFolder(root: string, note: string) {
  const top = (relative(root, realpathSync(join(root, dirname(note)))).split(sep)[0] ?? '').toLowerCase();
  return top === 'inbox' || top === 'archive' ? top : undefined;
}

async function add(schema: Schema, home: string, snapshot: Snapshot, kind: ListKind, { line, verify }: Draft, options: Options): Promise<Result> {
  const note = snapshot.path;
  const root = realpathSync(snapshot.vault);
  const top = rawFolder(root, note);
  if (top) throw new ShapeError(`${article(kind)} goes into a note, not into ${top}/: ${note}`);
  const addition = [{ kind, text: line }];
  if (screen(rules(root), [line], keepsNoPersonalData(schema) !== undefined)) {
    const [refused] = await append(schema, home, snapshot, addition, options);
    if (refused === undefined) throw new Error(`${note}: append returned no line`);
    return { note, ...refused };
  }
  const found = records(schema, parse(snapshot.text), note).find(verify());
  if (found) {
    // The twin as the note holds it now: append refuses a changed note the same way.
    const now = read(snapshot.vault, note);
    const stat = Object.keys(now.stat) as (keyof Snapshot['stat'])[];
    if (now.text !== snapshot.text || stat.some((key) => now.stat[key] !== snapshot.stat[key])) {
      throw new ConflictError(`${note} changed after it was read; read it again`);
    }
    return {
      note, skipped: 'duplicate', ...(found.record.id !== undefined && { id: found.record.id }), line: found.line,
      text: snapshot.text.split(/\r?\n/)[found.line - 1] ?? '',
    };
  }
  const [added] = await append(schema, home, snapshot, addition, options);
  if (added === undefined) throw new Error(`${note}: append returned no line`);
  // The line as append would write it, without its block id.
  const text = added.text.slice(0, -` ^${added.id}`.length);
  return options.dryRun ? { note, dryRun: true, line: added.line, text } : { note, ...added };
}

// `add achievement`: `- <date> <text> [kind:: …] [effect:: …] [part:: …] [seen:: …] [scope:: …] [evidence:: …]
// [criterion:: …] [goal:: …] [project:: …] (source: …) ^a…` under `## Wins`. A goal holding a bracket or colon is
// refused: no goal's name does.
export async function addAchievement(home: string, snapshot: Snapshot, input: AchievementInput, options: Options) {
  const { date, text, source, kind, effect, part, seen, scope, evidence, criteria, goal, project } = input;
  if (goal !== undefined && /[[\]:]/.test(goal)) throw new ShapeError(`an achievement's goal is a goal id or name without [, ] or a colon: ${goal}`);
  const fields: Fields = [
    ['kind', kind], ['effect', effect], ['part', part], ['seen', seen], ['scope', scope], ['evidence', evidence],
    ['criterion', criteria], ['goal', goal], ['project', project],
  ];
  const schema = loadSchema(snapshot.vault);
  return add(schema, home, snapshot, 'achievement', shape(schema, 'achievement', date, text, source, fields), options);
}

// `note add`: creates the note at `path`, a vault-relative `.md` path of a note kind of the vault's schema, by its path
// as it lands through the folders on disk, with `text` as given, in one batch named `note` (writeNotes). A dry run of
// the batch runs first, so the screen and the path checks refuse before an error here can quote the text. Its front
// matter needs a non-empty `source` and passes the kind's required properties, values and the property types; each of
// its records keeps its kind, holds its `(source: ...)` and carries no block id, and so does each outcome line of a
// meeting. The batch gives each record a new block id. Returns the note's path, its kind and the ids given. Throws
// ShapeError, and writes nothing, for a path of no note kind or a text that breaks these; the rest is the note batch's, which refuses a path that exists or
// goes through a symbolic link, and a text the screen refuses.
export async function addNote(home: string, vault: string, path: string, text: string, options: Options) {
  const root = outsideVault(home, vault);
  const schema = loadSchema(vault);
  const { folder, missing, name } = locateNew(root, path);
  const landed = relative(root, join(folder, ...missing, name)).split(sep).join('/');
  const kind = noteKindOf(schema, landed);
  if (kind === undefined) throw new ShapeError(`${path} matches no note kind of the vault's schema.json: ${Object.keys(schema.notes).join(', ')}`);
  const write = [{ note: path, kind: 'create' as const, text }];
  await writeNotes(schema, home, vault, 'note', write, { ...options, dryRun: true });
  const note = parse(text);
  const front = note.front;
  if (front === undefined || !('data' in front)) {
    throw new ShapeError(`${article(kind.name)} note starts with front matter that holds its source${front ? `: ${front.error}` : ''}`);
  }
  const issues = frontMatterIssues(schema, kind, front);
  if ((!Object.hasOwn(front.data, 'source') || emptyValue(front.data.source)) && !issues.some((issue) => issue.detail === 'source')) {
    issues.unshift({ check: 'front-matter-missing', detail: 'source' });
  }
  if (issues.length > 0) {
    throw new ShapeError(`the front matter of ${article(kind.name)} note breaks its kind: ${issues.map(({ check, detail }) =>
      `${check === 'front-matter-missing' ? 'missing' : 'wrong value'} ${detail}`).join('; ')}`);
  }
  // A heading or list line inside a code fence is an example: unfenced leaves it out.
  const rows = unfenced(text.split(/\r?\n/));
  for (const item of records(schema, note, path)) {
    const why = item.error !== undefined ? [item.error] : recordIssues(schema, item);
    if (item.record.id !== undefined) why.push('it holds a block id, which the core gives a record it writes');
    if (item.parts !== undefined && item.parts.author !== 'agent') why.push('it holds no (source: ...)');
    if (why.length > 0) throw new ShapeError(`line ${item.line} of the note breaks its kind ${item.kind}: ${why.join('; ')}`);
    // A meeting's outcome lines, up to the next heading, as a meeting write takes them: each with its source, no id.
    if (item.parts !== undefined) continue;
    for (let at = item.line; at < rows.length && !/^#{1,6}(\s|$)/.test(rows[at] ?? ''); at++) {
      const parts = (rows[at] ?? '').startsWith('- ') ? parseLine(rows[at] ?? '') : undefined;
      if (parts && (parts.author !== 'agent' || parts.id !== undefined)) {
        throw new ShapeError(`line ${at + 1} of the note, an outcome of a ${item.kind}, needs its (source: ...) and no block id`);
      }
    }
  }
  if (options.dryRun) return { note: path, kind: kind.name, ids: [], dryRun: true as const };
  const { added } = await writeNotes(schema, home, vault, 'note', write, options);
  return { note: path, kind: kind.name, ids: added.map((entry) => entry.id) };
}

// The most characters of one string of a plan, as for a daily plan, and the most lines of a plan: one batch is one
// commit under the lock, so a larger plan goes in parts.
const PLAN_MAX = 4000;
const PLAN_LINES = 1000;

// The name of the existing file `name` in `folder` as the folder lists it: the same name when listed, else the entry
// that is the same file, as another case or Unicode form on a file system that ignores them. A file removed during the
// scan is no match; when it is the note itself, the name stays as given and the write reports the missing note.
export function onDisk(folder: string, name: string) {
  const entries = readdirSync(folder);
  if (entries.includes(name)) return name;
  const self = lstatSync(join(folder, name), { throwIfNoEntry: false });
  if (self === undefined) return name;
  return entries.find((entry) => {
    const other = lstatSync(join(folder, entry), { throwIfNoEntry: false });
    return other?.dev === self.dev && other.ino === self.ino;
  }) ?? name;
}

// `note append`: adds the lines of `plan`, { "writes": [{ "note": ..., "heading": ..., "lines": [...] }] }, in one batch named `lines` (writeNotes), one commit. A write goes into a note
// by its vault-relative path as it lands through the folders on disk:
// - a note a view of the schema placed `at: heading` matches, such as a wiki's index.md or log.md: its lines go under
//   `## <heading>`, added at the note's end when missing; the heading's text has the view's heading form `title`, each
//   line its line form, neither a block id, and a line a row of the section holds, without the row's trailing blanks
//   and block id, is skipped; the note must exist, as a starter seeds it;
// - else an existing note of a note kind: `heading` is the heading of a record kind, and each line is one record of a
//   kind under it, with its `(source: ...)`, without a block id; the batch gives each a new block id.
// A line the section holds is skipped, so a rerun adds nothing. A dry run of the batch runs first, so the screen and the
// path checks refuse before an error here can quote a line. Returns the records added with their notes and the notes
// changed. Throws ShapeError, and writes nothing, for a plan of another shape or of more than PLAN_LINES lines, a note of no kind and no such view, a
// missing note of a kind, a heading of no record kind, or a line that breaks its kind.
export async function appendLines(home: string, vault: string, plan: unknown, options: Options) {
  const root = outsideVault(home, vault);
  const schema = loadSchema(vault);
  const oneLine = (value: unknown, at: string) => {
    if (typeof value !== 'string' || value.trim() === '' || /[\r\n]/.test(value) || value.length > PLAN_MAX || !value.isWellFormed()) {
      throw new ShapeError(`${at} must be one non-empty line of at most ${PLAN_MAX} characters`);
    }
    return value;
  };
  const given = plan as Record<string, unknown> | null;
  if (given === null || typeof given !== 'object' || Array.isArray(given) || Object.keys(given).some((key) => key !== 'writes') ||
    !Array.isArray(given.writes) || given.writes.length === 0) {
    throw new ShapeError('a plan is { "writes": [{ "note": ..., "heading": ..., "lines": [...] }] } with at least one write');
  }
  let count = 0;
  const checks: (() => void)[] = [];
  const writes = given.writes.map((raw: unknown, i): NoteWrite => {
    const at = `writes[${i}]`;
    const w = raw as Record<string, unknown> | null;
    if (w === null || typeof w !== 'object' || Array.isArray(w) || Object.keys(w).some((key) => !['note', 'heading', 'lines'].includes(key)) ||
      !Array.isArray(w.lines) || w.lines.length === 0) {
      throw new ShapeError(`${at} is { "note": ..., "heading": ..., "lines": [...] } with at least one line`);
    }
    count += w.lines.length;
    if (count > PLAN_LINES) throw new ShapeError(`a plan holds more than ${PLAN_LINES} lines: split it into several plans`);
    oneLine(w.note, `${at}.note`);
    const heading = oneLine(w.heading, `${at}.heading`);
    const lines = w.lines.map((line: unknown, j) => oneLine(line, `${at}.lines[${j}]`));
    const { folder, missing, name: given } = locateNew(root, w.note as string);
    // The path as it lands on disk, its file name too as the folder lists it: two spellings of one note, such as two
    // cases on a file system that ignores case, are one note of the batch.
    const exists = missing.length === 0 && existsSync(join(folder, given));
    const name = exists ? onDisk(folder, given) : given;
    const note = relative(root, join(folder, ...missing, name)).split(sep).join('/');
    const landed = note;
    const views = Object.entries(schema.views).filter(([, spec]) => spec.notes.path.test(landed));
    const named = views.find(([, spec]) => 'at' in spec.place && spec.place.at === 'heading');
    if (named !== undefined) {
      const [view] = named;
      const issue = namedViewIssue(schema, view, `## ${heading}`, lines);
      if (issue !== undefined) throw new ShapeError(`${at}.${issue}`);
      if (!exists) throw new ShapeError(`${at}.note is missing: a starter or the user creates it: ${note}`);
      return { note, kind: 'view', view, heading: `## ${heading}`, lines };
    }
    const kind = noteKindOf(schema, landed);
    if (kind === undefined) {
      throw new ShapeError(views.length > 0 ? `${at}.note: the core writes the view ${views[0]?.[0]} of ${note} itself` :
        `${at}.note matches no note kind and no view placed at a heading of the vault's schema.json: ${note}`);
    }
    if (!exists) throw new ShapeError(`${at}.note is missing: create it with cvault note add first: ${note}`);
    const kinds = Object.entries(schema.kinds).filter(([, spec]) => spec.heading === heading && spec.meeting === undefined);
    if (kinds.length === 0) {
      const headings = [...new Set(Object.values(schema.kinds).filter((spec) => spec.meeting === undefined).map((spec) => spec.heading))];
      throw new ShapeError(`${at}.heading of ${article(kind.name)} note is the heading of a record kind: ${headings.join(', ')}`);
    }
    const additions = lines.map((line, j) => {
      const items = records(schema, parse(`## ${heading}\n${line}\n`), note);
      const item = items.length === 1 ? items[0] : undefined;
      checks.push(() => {
        const why = item === undefined ? ['it is no record line'] : item.error !== undefined ? [item.error] : recordIssues(schema, item);
        if (item?.record.id !== undefined) why.push('it holds a block id, which the core gives a record it writes');
        if (item?.parts !== undefined && item.parts.author !== 'agent') why.push('it holds no (source: ...)');
        if (why.length > 0) throw new ShapeError(`${at}.lines[${j}] breaks its kind${item ? ` ${item.kind}` : ''}: ${why.join('; ')}`);
      });
      return { kind: item?.kind ?? kinds[0]?.[0] ?? '', text: line };
    });
    return { note, kind: 'append', additions };
  });
  // The screen first, as for an achievement: a line it finds goes to the gateway, which refuses it before a record check
  // here can quote a field of it.
  if (screen(rules(root), writes.flatMap(textsOf), keepsNoPersonalData(schema) !== undefined)) {
    await writeNotes(schema, home, vault, 'lines', writes, { ...options, dryRun: true });
  }
  for (const check of checks) check();
  const tried = await writeNotes(schema, home, vault, 'lines', writes, { ...options, dryRun: true });
  if (options.dryRun) return { added: tried.added, changed: tried.changed, dryRun: true as const };
  const { added, changed } = await writeNotes(schema, home, vault, 'lines', writes, options);
  return { added, changed };
}

// A line record found by its block id: the note as read, the record and the line as the note holds it.
export type Found = { snapshot: Snapshot; item: Item; text: string };

// The line records of the vault's notes (notePaths) by the schema that hold the block id `id`, without caret, in path order, and
// the notes it could not read, such as one that is not valid UTF-8, with the reason. A note that changed while it was
// read, or a file system error, is thrown.
export function findItem(schema: Schema, vault: string, id: string) {
  const found: Found[] = [];
  const skipped: { note: string; reason: string }[] = [];
  for (const note of notePaths(vault)) {
    let snapshot;
    try {
      snapshot = read(vault, note);
    } catch (error) {
      if (error instanceof ConflictError || (error as NodeJS.ErrnoException).code !== undefined) throw error;
      skipped.push({ note, reason: (error as Error).message });
      continue;
    }
    const lines = snapshot.text.split(/\r?\n/);
    for (const item of records(schema, parse(snapshot.text), note)) {
      if (item.record.id === id) found.push({ snapshot, item, text: lines[item.line - 1] ?? '' });
    }
  }
  return { found, skipped };
}

// The one line of the vault's notes that holds `^<id>`, for an in-place edit `op` of a line of `kind`, which no
// unreadable note may hide: a top-level line of that kind, ending with the id, in a note outside inbox/ and archive/,
// that the agent wrote, with its `(source: ...)`. Throws ShapeError for any other. Its snapshot, record, line with its
// line ending, parsed parts, `<note>:<line>` and the vault's real path.
function editable(schema: Schema, vault: string, id: string, op: string, kind: 'decision') {
  const { prefix } = specOf(schema, kind);
  if (!new RegExp(`^${prefix}[0-9a-z]{6}$`).test(id)) {
    throw new ShapeError(`a ${op} takes the block id of ${article(kind)} the core wrote, such as ${prefix}1a2b3c: ${id}`);
  }
  const { found, skipped } = findItem(schema, vault, id);
  if (skipped.length > 0) {
    throw new ShapeError(`no ${op} while a note cannot be read, as it could hold ^${id}: ` +
      skipped.map(({ note, reason }) => `${note}: ${reason}`).join('; '));
  }
  const [only] = found;
  if (only === undefined) throw new ShapeError(`no line holds ^${id}`);
  if (found.length > 1) {
    throw new ShapeError(`^${id} stands on more than one line: ${found.map(({ snapshot, item }) => `${snapshot.path}:${item.line}`).join(', ')}`);
  }
  const { snapshot, item } = only;
  const where = `${snapshot.path}:${item.line}`;
  const root = realpathSync(vault);
  if (rawFolder(root, snapshot.path)) throw new ShapeError(`${where} lies in raw material, not in a note`);
  if (item.kind !== kind) throw new ShapeError(`${where} is ${article(item.kind)}, not ${article(kind)}`);
  const before = (snapshot.text.match(/[^\n]*\n|[^\n]+$/g) ?? [])[item.line - 1] ?? '';
  const parts = parseLine(before);
  if (parts?.id !== id || parts.indent !== '') throw new ShapeError(`${where} is no ${kind} line that ends with ^${id}`);
  if (parts.source === undefined) throw new ShapeError(`${where} is the user's line, without a (source: ...) at its end`);
  return { snapshot, item, before, parts, where, root };
}

// A line without its line ending, as a preview shows it.
const bare = (text: string) => text.replace(/\r?\n$/, '');

// The supersede of the decision line `^<id>` by a new decision of `input`, by the checks of a supersede: the one line of
// the vault's notes that holds the id, which no unreadable note may hide, is an accepted decision under `## Decisions`
// of a note outside inbox/ and archive/ that the agent wrote, with its `(source: ...)`, and the new decision's date is
// not before the old one's, which a decision without a date does not check. The line after it holds
// `[status:: superseded]` in place of its one `[status:: accepted]`; no other byte changes. The new line is the
// decision line of `input` with `[supersedes:: ^<id>]` after its status. Throws ShapeError, as nothing may be
// superseded. `change` joins by NUL the note path, line number, the line before and after, the new line and the note's
// text.
// The new line's shape check, whose errors can quote the text, is `draft.verify`, which runs after the screen.
function supersedeOf(schema: Schema, vault: string, id: string, input: DecisionInput) {
  const { snapshot, item, before, parts, where } = editable(schema, vault, id, 'supersede', 'decision');
  if (!IsoDate.safeParse(input.date).success) throw new ShapeError(`a decision's date is a date YYYY-MM-DD: ${input.date}`);
  // The status value is free text, which can name a person: the error does not quote it.
  if (JSON.stringify(parts.fields.status) !== '["accepted"]' || parts.text.split('[status:: accepted]').length !== 2) {
    throw new ShapeError(`${where} is no accepted decision the core can supersede: its status is not accepted once`);
  }
  const old = item.record.date;
  if (old !== undefined && input.date < old) throw new ShapeError(`the new decision's date ${input.date} is before ${old}, the date of ^${id}`);
  const after = serializeLine({ ...parts, text: parts.text.replace('[status:: accepted]', '[status:: superseded]') });
  const back = parseLine(after);
  if (back === undefined || back.source !== parts.source || back.id !== id || JSON.stringify(back.fields.status) !== '["superseded"]') {
    throw new ShapeError(`${where} would not read back superseded`);
  }
  const draft = shape(schema, 'decision', input.date, input.text, input.source, [['status', 'accepted'], ['supersedes', id], ['ref', input.ref], ['owner', input.owner]]);
  // The whole note, so the new line lands where the computation before the lock put it.
  const change = [snapshot.path, String(item.line), before, after, draft.line, snapshot.text].join('\0');
  return { snapshot, line: item.line, before, after, draft, change };
}

// A supersede as its preview shows it: the old line's number in the note now, the old line before and after, and the
// new line as written with its line number in the note after the write, each without line ending and block id.
export type SupersedePreview = {
  id: string; note: string; line: number; before: string; after: string; new: { line: number; text: string };
};
// A supersede as written: the new line, and the old line after the edit, each with its line number in the note after
// the write; for a dry run the new line without its block id.
export type SupersedeResult =
  | (Added & { note: string; dryRun?: undefined; supersedes: Added })
  | { note: string; dryRun: true; line: number; text: string; supersedes: Added };

const withoutId = (text: string) => text.replace(/ \^[0-9a-z]{7}$/, '');

// `decision supersede <id>` without `--yes`: the preview of the supersede of the decision line `^<id>` by a new
// decision of `input` (supersedeOf). It runs the supersede's checks as a dry run, the screen and the new line's shape
// included; a refusal throws RuleError without an event. It writes nothing.
export async function previewSupersede(
  home: string, vault: string, id: string, input: DecisionInput, options: Options,
): Promise<SupersedePreview> {
  outsideVault(home, vault);
  const schema = loadSchema(vault);
  const { snapshot, line, before, after, draft, change } = supersedeOf(schema, vault, id, input);
  const [, next] = await supersede(schema, home, snapshot, {
    kind: 'decision', id, line, before, after, text: draft.line,
    check: () => {
      if (supersedeOf(schema, vault, id, input).change !== change) {
        throw new ConflictError(`${snapshot.path}:${line} changed while it was read; preview it again`);
      }
      draft.verify();
    },
  }, { ...options, dryRun: true });
  return { id, note: snapshot.path, line, before: bare(before), after: bare(after), new: { line: next.line, text: withoutId(next.text) } };
}

// `decision supersede <id> --yes`: supersedes the decision line `^<id>` by a new decision of `input` as the vault is
// when it runs, through supersede. Throws ShapeError when the line cannot be superseded (supersedeOf) or the new line
// breaks its shape.
// Under the lock, after the screen, the checks of supersedeOf run again over the whole vault, so a note that came to
// hold the id while the supersede waited refuses it, and a supersede other than the one computed before the lock
// throws ConflictError; either writes nothing. The rest is supersede's.
export async function supersedeDecision(
  home: string, vault: string, id: string, input: DecisionInput, options: Options,
): Promise<SupersedeResult> {
  outsideVault(home, vault);
  const schema = loadSchema(vault);
  const { snapshot, line, before, after, draft, change } = supersedeOf(schema, vault, id, input);
  const [old, next] = await supersede(schema, home, snapshot, {
    kind: 'decision', id, line, before, after, text: draft.line,
    check: () => {
      if (supersedeOf(schema, vault, id, input).change !== change) {
        throw new ConflictError(`${snapshot.path}:${line} or its new line changed after it was read; run it again`);
      }
      draft.verify();
    },
  }, options);
  const supersedes = { id: old.id, line: old.line, text: old.text };
  return options.dryRun ?
    { note: snapshot.path, dryRun: true, line: next.line, text: withoutId(next.text), supersedes } :
    { note: snapshot.path, ...next, supersedes };
}

// One write of a rewrite plan: the lines of a note's `## ` section, or the value of one front matter property.
export type RewriteWrite = { note: string } & (
  { heading: string; lines: string[] } | { heading: string; remove: true; keptIn: string } | { property: string; value: unknown });
// What one write changes: the section's lines or the property's lines before and after, and for a removed section the
// note that keeps it.
export type RewriteChange = { note: string; heading?: string; property?: string; keptIn?: string; before: string[]; after: string[] };

const lineEnd = (row: string) => /\r?\n$/.exec(row)?.[0] ?? '';
const untrail = (row: string) => row.replace(/\r?\n$/, '');
const BLOCK_ID = /(?:^|[ \t])\^[A-Za-z0-9-]+\s*$/;
// A setext underline: under a line of text it makes that line a heading of level 1 or 2.
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;

// The parsed `text` of `note` and its one `## <heading>` section, from `start` to `end` of its sections, with its own
// section and rows: its lines and its `###` sections'. Throws ShapeError for a heading of a record kind, a heading the
// note holds no or several times, and a block id in the section, which links reach.
function sectionOf(schema: Schema, note: string, text: string, heading: string) {
  if (Object.values(schema.kinds).some((spec) => spec.heading === heading)) {
    throw new ShapeError(`${note}: ## ${heading} is the section of a record kind, which takes appends and supersedes only`);
  }
  const parsed = parse(text);
  const at = parsed.sections.flatMap((section, i) => (section.level === 2 && section.title === heading ? [i] : []));
  const start = at[0];
  if (start === undefined) throw new ShapeError(`${note} has no ## ${heading} section to rewrite`);
  if (at.length > 1) throw new ShapeError(`${note} has ${at.length} ## ${heading} sections: rewrite one after the user merges them`);
  let end = start + 1;
  while (end < parsed.sections.length && (parsed.sections[end]?.level ?? 0) > 2) end++;
  const own = parsed.sections[start]!;
  const rows = [...own.lines, ...parsed.sections.slice(start + 1, end).flatMap((section) => [section.heading, ...section.lines])];
  if (rows.some((row) => BLOCK_ID.test(row))) throw new ShapeError(`${note}: ## ${heading} holds a line with a block id, which a rewrite never changes`);
  return { parsed, start, end, own, rows };
}

// The text of `note` without its one `## <heading>` section, the heading and every line to the next heading of level 1
// or 2, once the note `keptIn`, whose text is `kept`, holds `## <heading>` sections with each of its non-blank lines, in
// order and as often. A note without the section, whose heading keptIn holds, had it removed: it stays as it is, so a
// rerun changes nothing. Throws ShapeError as sectionOf does, and when `keptIn` lacks the heading or a line.
function removeSection(schema: Schema, note: string, text: string, heading: string, keptIn: string, kept: string): { text: string; change: RewriteChange } {
  const there = parse(kept).sections;
  const mine = (section: { level: number; title: string }) => section.level === 2 && section.title === heading;
  const done = { text, change: { note, heading, keptIn, before: [], after: [] } };
  if (there.some(mine) && !parse(text).sections.some(mine)) return done;
  const { parsed, start, end, own, rows } = sectionOf(schema, note, text, heading);
  const filled = (row: string) => row.trim() !== '';
  const held = there.flatMap((section, i) => {
    if (!mine(section)) return [];
    let to = i + 1;
    while (to < there.length && (there[to]?.level ?? 0) > 2) to++;
    return [...section.lines, ...there.slice(i + 1, to).flatMap((one) => [one.heading, ...one.lines])].map(untrail).filter(filled);
  });
  let at = 0;
  const missing = !there.some(mine) ? `## ${heading}` : rows.map(untrail).filter(filled).find((row) => {
    while (at < held.length && held[at] !== row) at++;
    return at++ >= held.length;
  });
  if (missing !== undefined) {
    throw new ShapeError(`${note}: ${keptIn} holds no ## ${heading} section with each of its lines in order, so the remove would lose the line ${missing}`);
  }
  parsed.sections.splice(start, end - start);
  return { text: serialize(parsed), change: { note, heading, keptIn, before: [own.heading, ...rows].map(untrail), after: [] } };
}

// The text of `note` with the lines of its one `## <heading>` section, from the heading to the next heading of level 1
// or 2, replaced by `lines`: its leading and trailing blank lines, the heading and every other byte stay. Throws
// ShapeError for a heading of a record kind, a heading the note holds no or several times, a block id in the section or
// a line, and lines that hold a heading of level 1 or 2 or a code fence that never closes, which would end the section.
function rewriteSection(schema: Schema, note: string, text: string, heading: string, lines: string[]): { text: string; change: RewriteChange } {
  const { parsed, start, end, own, rows } = sectionOf(schema, note, text, heading);
  if (lines.some((line) => BLOCK_ID.test(line))) throw new ShapeError(`${note}: a new line of ## ${heading} holds a block id`);
  const probe = parse(`## ${heading}\n${lines.join('\n')}\n`);
  let fenced = false;
  const underlined = lines.some((line, i) => {
    if (/^ {0,3}(?:`{3,}|~{3,})/.test(line)) fenced = !fenced;
    return !fenced && i > 0 && UNDERLINE.test(line) && lines[i - 1]!.trim() !== '';
  });
  if (underlined || probe.fence !== undefined || probe.sections.slice(1).some((section) => section.level <= 2)) {
    throw new ShapeError(`${note}: the new lines of ## ${heading} hold a heading of level 1 or 2 or an open code fence, which would end the section`);
  }
  const blank = (row: string) => untrail(row).trim() === '';
  let lead = 0;
  while (lead < rows.length && blank(rows[lead]!)) lead++;
  let trail = rows.length;
  while (trail > lead && blank(rows[trail - 1]!)) trail--;
  const eol = lineEnd(own.heading) || lineEnd(rows[0] ?? '') || '\n';
  const last = rows.at(-1);
  const added = lines.map((line) => `${line}${eol}`);
  // A section of blank lines keeps them before the new lines, and one after when a section follows.
  const after = lead === rows.length && end < parsed.sections.length ? [eol] : rows.slice(trail);
  // A kept blank line at the note's end gets its line end, so the first new line starts a line of its own.
  const before = rows.slice(0, lead).map((row) => (lineEnd(row) === '' ? `${row}${eol}` : row));
  // A note that ends in the section without a final newline keeps ending without one.
  if (trail === rows.length && (last === undefined ? lineEnd(own.heading) === '' : lineEnd(last) === '')) {
    added[added.length - 1] = untrail(added.at(-1) ?? '');
  }
  const heads = lineEnd(own.heading) === '' ? `${own.heading}${eol}` : own.heading;
  parsed.sections.splice(start, end - start, { ...own, heading: heads, lines: [...before, ...added, ...after] });
  return { text: serialize(parsed), change: { note, heading, before: rows.slice(lead, trail).map(untrail), after: lines } };
}

// The text of `note` with the front matter property `property`, which it holds as a plain `key:` line, set to `value`:
// its key line and the indented or list lines below it are replaced by the value as YAML writes it, every other line
// stays. Throws ShapeError for a note without valid front matter, a property it lacks, a key that is no plain line, and
// a value the property's type or the note's kind refuses.
function rewriteProperty(schema: Schema, note: string, text: string, property: string, value: unknown): { text: string; change: RewriteChange } {
  const parsed = parse(text);
  const front = parsed.front;
  if (front === undefined || !('data' in front)) throw new ShapeError(`${note} has no valid front matter to set ${property} in`);
  if (!Object.hasOwn(front.data, property)) throw new ShapeError(`${note} has no property ${property}: a rewrite sets an existing one`);
  const escaped = property.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  const from = front.lines.findIndex((row, i) => i > 0 && i < front.lines.length - 1 && new RegExp(`^${escaped}:(?:[ \\t]|$)`).test(untrail(row)));
  if (from === -1) throw new ShapeError(`${note}: the property ${property} is no plain \`${property}:\` line of its front matter`);
  let to = from + 1;
  // A block scalar (| or >) takes every indented line. Elsewhere an indented comment ends the value's lines, so it
  // stays; a value that goes on after it fails the check below.
  const block = new RegExp(`^${escaped}:[ \\t]*[|>]`).test(untrail(front.lines[from]!));
  const more = block ? /^[ \t]/ : /^(?:[ \t](?![ \t]*#)|-(?:[ \t]|$))/;
  while (to < front.lines.length - 1 && more.test(untrail(front.lines[to]!))) to++;
  const eol = lineEnd(front.lines[from]!) || '\n';
  const written = stringify({ [property]: value }, { lineWidth: 0 }).replace(/\n$/, '').split('\n').map((row) => `${row}${eol}`);
  const lines = [...front.lines.slice(0, from), ...written, ...front.lines.slice(to)];
  const next = parse([...lines, ...parsed.lines, ...parsed.sections.flatMap((s) => [s.heading, ...s.lines])].join(''));
  const set = next.front;
  if (set === undefined || !('data' in set) || !isDeepStrictEqual(set.data, { ...front.data, [property]: value })) {
    throw new ShapeError(`${note}: setting ${property} would change other front matter; edit it by hand`);
  }
  const kind = noteKindOf(schema, note);
  const issues = frontMatterIssues(schema, kind, set).filter(({ detail }) => detail === property || detail.startsWith(`${property}:`));
  if (issues.length > 0) throw new ShapeError(`${note}: ${property} takes no such value${kind ? ` in ${article(kind.name)} note` : ''}`);
  return {
    text: serialize(next),
    change: { note, property, before: front.lines.slice(from, to).map(untrail), after: written.map(untrail) },
  };
}

// `note rewrite`: rewrites existing notes of a team vault on its review branch in place by `plan`, { "writes": [
// { "note", "heading", "lines" } | { "note", "heading", "remove": true, "keptIn" } | { "note", "property", "value" } ] },
// in one batch `rewrite`, one commit with each keptIn note, pushed (gateway.ts rewrite). Each write applies, in order,
// to its note as read under the lock (rewriteSection, removeSection, rewriteProperty); a note goes by its path as it
// lands on disk. A dry run is the preview: it runs every check and writes nothing. Returns each write's change, its
// lines before and after, as the notes were when it ran. Throws ShapeError, and writes nothing, for a plan of another
// shape or of more than PLAN_LINES lines, a missing note, a keptIn note the plan edits, and a write its note refuses.
export async function rewriteNotes(home: string, vault: string, plan: unknown, options: Options) {
  const root = outsideVault(home, vault);
  const schema = loadSchema(vault);
  const oneLine = (value: unknown, at: string, empty = false) => {
    if (typeof value !== 'string' || (!empty && value.trim() === '') || /[\r\n]/.test(value) || value.length > PLAN_MAX || !value.isWellFormed()) {
      throw new ShapeError(`${at} must be one ${empty ? '' : 'non-empty '}line of at most ${PLAN_MAX} characters`);
    }
    return value;
  };
  const given = plan as Record<string, unknown> | null;
  const form = 'a plan is { "writes": [{ "note", "heading", "lines": [...] }, { "note", "heading", "remove": true, "keptIn" } or { "note", "property", "value" }] } with at least one write';
  // A note of the plan as its path lands on disk; it exists and is of a note kind or view, never rules.md, which
  // screens every later batch, nor a raw inbox or archive file.
  const existing = (value: unknown, at: string) => {
    oneLine(value, at);
    const { folder, missing, name: wanted } = locateNew(root, value as string);
    if (missing.length > 0 || !existsSync(join(folder, wanted))) throw new ShapeError(`${at} is missing: a rewrite edits an existing note: ${value as string}`);
    const note = relative(root, join(folder, onDisk(folder, wanted))).split(sep).join('/');
    const views = Object.values(schema.views).some((spec) => spec.notes.path.test(note.normalize('NFC')));
    if (noteKindOf(schema, note) === undefined && !views) {
      throw new ShapeError(`${at} matches no note kind and no view of the vault's schema.json: ${note}`);
    }
    return note;
  };
  if (given === null || typeof given !== 'object' || Array.isArray(given) || Object.keys(given).some((key) => key !== 'writes') ||
    !Array.isArray(given.writes) || given.writes.length === 0) {
    throw new ShapeError(form);
  }
  let count = 0;
  const writes = given.writes.map((raw: unknown, i): RewriteWrite => {
    const at = `writes[${i}]`;
    const w = raw as Record<string, unknown> | null;
    const keys = w === null || typeof w !== 'object' || Array.isArray(w) ? [] : Object.keys(w).sort().join(',');
    if (keys !== 'heading,lines,note' && keys !== 'note,property,value' && keys !== 'heading,keptIn,note,remove') throw new ShapeError(`${at}: ${form}`);
    const w2 = w as Record<string, unknown>;
    const note = existing(w2.note, `${at}.note`);
    if (keys === 'heading,keptIn,note,remove') {
      if (w2.remove !== true) throw new ShapeError(`${at}.remove must be true`);
      const keptIn = existing(w2.keptIn, `${at}.keptIn`);
      if (keptIn === note) throw new ShapeError(`${at}.keptIn names another note than the one it removes from`);
      return { note, heading: oneLine(w2.heading, `${at}.heading`), remove: true, keptIn };
    }
    if (keys === 'note,property,value') {
      const property = oneLine(w2.property, `${at}.property`);
      const plain = (one: unknown) => one === null || ['string', 'number', 'boolean'].includes(typeof one);
      if (!(plain(w2.value) || (Array.isArray(w2.value) && w2.value.every((one) => one !== null && plain(one))))) {
        throw new ShapeError(`${at}.value is a string, number, boolean, null or a list of strings, numbers or booleans`);
      }
      if (typeof w2.value === 'string') oneLine(w2.value, `${at}.value`, true);
      return { note, property, value: w2.value };
    }
    // The section keeps its own blank lines at its start and end, so a rerun of the plan changes nothing.
    if (!Array.isArray(w2.lines) || w2.lines.length === 0 || [w2.lines[0], w2.lines.at(-1)].some((line) => typeof line === 'string' && line.trim() === '')) {
      throw new ShapeError(`${at}.lines holds at least one line, the first and last not blank`);
    }
    count += w2.lines.length;
    if (count > PLAN_LINES) throw new ShapeError(`a plan holds more than ${PLAN_LINES} lines: split it into several plans`);
    return { note, heading: oneLine(w2.heading, `${at}.heading`), lines: w2.lines.map((line: unknown, j) => oneLine(line, `${at}.lines[${j}]`, true)) };
  });
  // Each note's changes as its last edit, under the lock, made them.
  const latest = new Map<string, RewriteChange[]>();
  const apply = (note: string, text: string, read: (other: string) => string) => {
    const changes: RewriteChange[] = [];
    latest.set(note, changes);
    return writes.filter((write) => write.note === note).reduce((now, write) => {
      const done = 'remove' in write ? removeSection(schema, note, now, write.heading, write.keptIn, read(write.keptIn)) :
        'lines' in write ? rewriteSection(schema, note, now, write.heading, write.lines) :
          rewriteProperty(schema, note, now, write.property, write.value);
      if (done.text !== now) changes.push(done.change);
      return done.text;
    }, text);
  };
  const texts = () => writes.flatMap((write) => ('remove' in write ? [] : 'lines' in write ? [write.heading, ...write.lines] :
    [write.property, stringify(write.value)]));
  const notes = [...new Set(writes.map((write) => write.note))];
  const kept = [...new Set(writes.flatMap((write) => ('remove' in write ? [write.keptIn] : [])))];
  const both = kept.find((note) => notes.includes(note));
  if (both !== undefined) throw new ShapeError(`${both} keeps a removed section and is a note the plan edits: edit it in a plan of its own first`);
  const changed = await rewrite(schema, home, vault, notes, kept, apply, texts, options);
  const changes = changed.flatMap(({ note }) => latest.get(note) ?? []);
  return options.dryRun ? { changes, dryRun: true as const } : { changes };
}

// The record operations of the write gateway: an achievement is one line in its shape of docs/architecture/data-model.md
// §2 under its heading, through append, skipped when the note holds its twin. A decision is superseded through
// supersede, after its preview and checked again under the vault lock.
import { realpathSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { Achievement, Decision, IsoDate } from '@second-brain/schema';
import {
  type Added, append, ConflictError, type Options, outsideVault, read, type Snapshot, supersede,
} from './gateway.ts';
import { type Kind, kinds } from './kinds.ts';
import { parseLine, serializeLine } from './line.ts';
import { parse } from './note.ts';
import { notePaths } from './paths.ts';
import { type Item, normalized, records } from './records.ts';
import { rules, screen } from './screen.ts';

// A new decision, accepted on `date`.
export type DecisionInput = { date: string; text: string; source: string; ref?: string };
// A new win of `date`: one `[seen:: …]` per person who saw it, one `[criterion:: …]` per review criterion it evidences;
// `goal` is a goal id of goals.md, without caret.
export type AchievementInput = {
  date: string; text: string; source: string; kind: string; effect?: string; part?: string; seen?: string[];
  criteria?: string[]; goal?: string; project?: string;
};
// The line as written, or for a skipped line its twin: the twin's block id when it has one, its line and text; or for a
// dry run (Options) the line it would write, without its block id, and its line number.
export type Result = (Added & { note: string; skipped?: undefined; dryRun?: undefined }) |
  { note: string; skipped: 'duplicate'; id?: string; line: number; text: string } |
  { note: string; skipped?: undefined; dryRun: true; line: number; text: string };

// A record the operation refuses by its own input: a line that breaks its kind's shape or schema, or a note it may not
// go into. It writes nothing.
export class ShapeError extends Error {
  name = 'ShapeError';
}

type Fields = [string, string | string[] | undefined][];

// The kinds the operations write or edit, by their schemas.
const schemas = { decision: Decision, achievement: Achievement } as const;
type ListKind = keyof typeof schemas;
// The fields that hold a block id or goal id, which the line writes with its caret and reads back without.
const blockRefs = new Set(['supersedes', 'goal']);
const article = (kind: Kind) => `${kind === 'achievement' ? 'an' : 'a'} ${kind}`;

// Throws when the record as read back breaks its kind's schema. The error names the part that fails and can quote the
// name of a field the text holds, so it comes after the screen.
function check(kind: ListKind, record: unknown) {
  const checked = schemas[kind].safeParse(record);
  if (checked.error) {
    const issues = checked.error.issues.map((issue) => [...issue.path.map(String), issue.message].join(': '));
    throw new ShapeError(`${article(kind)} ${issues.join('; ')}`);
  }
}

function unchanged(kind: Kind, lost: string[]) {
  if (lost.length > 0) {
    throw new ShapeError(`${article(kind)} line would not read back as given: its ${lost.join(', ')} would change, such as by a ` +
      'line break, a field in the text or a parenthesis in the source');
  }
}

// A line to add, and its check after the screen: it throws when the line breaks its kind's shape, else returns the test
// for the line's twin.
type Draft = { line: string; verify: () => (item: Item) => boolean };

// The line of a dated record, an achievement or decision, with its fields in the order given and one field per value of
// a list. Its twin is a line of its kind with the same normalized text (data-model.md §4).
function shape(kind: 'achievement' | 'decision', date: string, text: string, source: string, fields: Fields): Draft {
  const given = fields.flatMap(([key, value]) => (value === undefined ? [] : [value].flat().map((one) => [key, one])));
  const body = `${text}${given.map(([key, value]) => ` [${key}:: ${blockRefs.has(key) ? '^' : ''}${value}]`).join('')}`;
  const line = `- ${date} ${body} (source: ${source})`;
  const read = (text: string) => records(parse(`## ${kinds[kind].heading}\n${text}\n`), 'note.md');
  const verify = () => {
    const items = read(line);
    if (items.length === 1) check(kind, items[0].record);
    const back = items.length === 1 ? items[0].record : undefined;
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
  const top = relative(root, realpathSync(join(root, dirname(note)))).split(sep)[0].toLowerCase();
  return top === 'inbox' || top === 'archive' ? top : undefined;
}

async function add(home: string, snapshot: Snapshot, kind: Kind, { line, verify }: Draft, options: Options): Promise<Result> {
  const note = snapshot.path;
  const root = realpathSync(snapshot.vault);
  const top = rawFolder(root, note);
  if (top) throw new ShapeError(`${article(kind)} goes into a note, not into ${top}/: ${note}`);
  const addition = [{ kind, text: line }];
  if (screen(rules(root), [line])) return { note, ...(await append(home, snapshot, addition, options))[0] };
  const found = records(parse(snapshot.text), note).find(verify());
  if (found) {
    // The twin as the note holds it now: append refuses a changed note the same way.
    const now = read(snapshot.vault, note);
    const stat = Object.keys(now.stat) as (keyof Snapshot['stat'])[];
    if (now.text !== snapshot.text || stat.some((key) => now.stat[key] !== snapshot.stat[key])) {
      throw new ConflictError(`${note} changed after it was read; read it again`);
    }
    return {
      note, skipped: 'duplicate', ...(found.record.id !== undefined && { id: found.record.id }), line: found.line,
      text: snapshot.text.split(/\r?\n/)[found.line - 1],
    };
  }
  const [added] = await append(home, snapshot, addition, options);
  // The line as append would write it, without its block id.
  const text = added.text.slice(0, -` ^${added.id}`.length);
  return options.dryRun ? { note, dryRun: true, line: added.line, text } : { note, ...added };
}

// `add achievement`: `- <date> <text> [type:: win] [kind:: …] [effect:: …] [part:: …] [seen:: …] [criterion:: …]
// [goal:: ^…] [project:: …] (source: …) ^a…` under `## Wins`.
export async function addAchievement(home: string, snapshot: Snapshot, input: AchievementInput, options: Options) {
  const { date, text, source, kind, effect, part, seen, criteria, goal, project } = input;
  const fields: Fields = [
    ['type', 'win'], ['kind', kind], ['effect', effect], ['part', part], ['seen', seen], ['criterion', criteria],
    ['goal', goal], ['project', project],
  ];
  return add(home, snapshot, 'achievement', shape('achievement', date, text, source, fields), options);
}

// A criterion's name on its line: up to its first colon or its source.
const criterionName = (text: string) => /^(.+?)(?::|\s+\(source:|$)/.exec(text)![1].trim();

// The lines of the first `## Review criteria` section of goals.md and its subsections, with their line numbers: the
// lines that are not blank, by subsection title ('' before the first).
function heldCriteria(text: string) {
  const note = parse(text);
  let at = (note.front?.lines.length ?? 0) + note.lines.length;
  const held = new Map<string, { line: number; text: string }[]>();
  let inside = false;
  for (const section of note.sections) {
    const start = at;
    at += 1 + section.lines.length;
    if (section.level <= 2) {
      if (inside) break;
      inside = section.level === 2 && section.title === 'Review criteria';
      if (!inside) continue;
    } else if (!inside) continue;
    const sub = section.level === 2 ? '' : section.title;
    const lines = held.get(sub) ?? [];
    section.lines.forEach((line, i) => {
      if (line.trim() !== '') lines.push({ line: start + 2 + i, text: line.trim() });
    });
    held.set(sub, lines);
  }
  return held;
}

// The criteria of goals.md: the name and 1-based line of each list line under `### Criteria` of its first
// `## Review criteria`, the value a `[criterion:: …]` takes.
export const criteriaNames = (text: string) =>
  (heldCriteria(text).get('Criteria') ?? []).flatMap(({ line, text: held }) => {
    const item = /^[-*] (.+)$/.exec(held)?.[1];
    return item === undefined ? [] : [{ name: criterionName(item), line }];
  });

// A line record found by its block id: the note as read, the record and the line as the note holds it.
export type Found = { snapshot: Snapshot; item: Item; text: string };

// The line records of the vault's notes (notePaths) that hold the block id `id`, without caret, in path order, and
// the notes it could not read, such as one that is not valid UTF-8, with the reason. A note that changed while it was
// read, or a file system error, is thrown.
export function findItem(vault: string, id: string) {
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
    for (const item of records(parse(snapshot.text), note)) {
      if (item.record.id === id) found.push({ snapshot, item, text: lines[item.line - 1] });
    }
  }
  return { found, skipped };
}

// The one line of the vault's notes that holds `^<id>`, for an in-place edit `op` of a line of `kind`, which no
// unreadable note may hide: a top-level line of that kind, ending with the id, in a note outside inbox/ and archive/,
// that the agent wrote, with its `(source: ...)`. Throws ShapeError for any other. Its snapshot, record, line with its
// line ending, parsed parts, `<note>:<line>` and the vault's real path.
function editable(vault: string, id: string, op: string, kind: 'decision') {
  const prefix = kinds[kind].prefix;
  if (!new RegExp(`^${prefix}[0-9a-z]{6}$`).test(id)) {
    throw new ShapeError(`a ${op} takes the block id of ${article(kind)} the core wrote, such as ${prefix}1a2b3c: ${id}`);
  }
  const { found, skipped } = findItem(vault, id);
  if (skipped.length > 0) {
    throw new ShapeError(`no ${op} while a note cannot be read, as it could hold ^${id}: ` +
      skipped.map(({ note, reason }) => `${note}: ${reason}`).join('; '));
  }
  if (found.length === 0) throw new ShapeError(`no line holds ^${id}`);
  if (found.length > 1) {
    throw new ShapeError(`^${id} stands on more than one line: ${found.map(({ snapshot, item }) => `${snapshot.path}:${item.line}`).join(', ')}`);
  }
  const [{ snapshot, item }] = found;
  const where = `${snapshot.path}:${item.line}`;
  const root = realpathSync(vault);
  if (rawFolder(root, snapshot.path)) throw new ShapeError(`${where} lies in raw material, not in a note`);
  if (item.kind !== kind) throw new ShapeError(`${where} is ${article(item.kind)}, not ${article(kind)}`);
  const before = (snapshot.text.match(/[^\n]*\n|[^\n]+$/g) ?? [])[item.line - 1];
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
function supersedeOf(vault: string, id: string, input: DecisionInput) {
  const { snapshot, item, before, parts, where } = editable(vault, id, 'supersede', 'decision');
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
  const draft = shape('decision', input.date, input.text, input.source, [['status', 'accepted'], ['supersedes', id], ['ref', input.ref]]);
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
  const { snapshot, line, before, after, draft, change } = supersedeOf(vault, id, input);
  const [, next] = await supersede(home, snapshot, {
    id, line, before, after, text: draft.line,
    check: () => {
      if (supersedeOf(vault, id, input).change !== change) {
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
  const { snapshot, line, before, after, draft, change } = supersedeOf(vault, id, input);
  const [old, next] = await supersede(home, snapshot, {
    id, line, before, after, text: draft.line,
    check: () => {
      if (supersedeOf(vault, id, input).change !== change) {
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

// The record operations of the write gateway: each writes one line in its kind's shape of docs/architecture/data-model.md
// §2 under its heading, through append, and skips a line whose twin the note holds. A derived note and the review
// criteria of goals.md go through create and fill; a task is ticked through tick, and a decision superseded through
// supersede, each with the token of its preview.
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { Achievement, Commitment, Decision, Goals, IsoDate, Log, Meeting, Task } from '@second-brain/schema';
import {
  type Added, append, breaksSection, ConflictError, create, fill, type Options, outsideVault, read, RuleError,
  type Snapshot, supersede, tick, writeNotes,
} from './gateway.ts';
import { type Kind, kinds, type View, viewParts, views } from './kinds.ts';
import { parseLine, serializeLine } from './line.ts';
import { parse } from './note.ts';
import { notePaths } from './paths.ts';
import { asWritten, noteLines } from './people.ts';
import { type Item, normalized, records } from './records.ts';
import { rules, screen } from './screen.ts';
import { bindOf, grantOf, issue, redeem, TokenError } from './token.ts';

// A new task. Each value is one line; a date is YYYY-MM-DD; `reopens` is the block id of the closed task, without caret.
export type TaskInput = { text: string; source: string; due?: string; created?: string; ref?: string; reopens?: string };
// A new commitment: what the user owes someone (`owe`) or waits for from someone (`wait`), at least one of them.
export type CommitmentInput = {
  text: string; source: string; owe?: string; wait?: string; due?: string; project?: string;
};
// A new decision, accepted on `date`.
export type DecisionInput = { date: string; text: string; source: string; ref?: string };
// A new log event that happened on `date`.
export type LogInput = { date: string; text: string; source: string; project?: string };
// A new win of `date`: one `[seen:: …]` per person who saw it, one `[criterion:: …]` per review criterion it evidences;
// `goal` is a goal id of goals.md, without caret.
export type AchievementInput = {
  date: string; text: string; source: string; kind: string; effect?: string; part?: string; seen?: string[];
  criteria?: string[]; goal?: string; project?: string;
};
// A new meeting of the daily note's date: its `HH:MM` time and its title.
export type MeetingInput = { time: string; title: string };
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

type ListKind = Exclude<Kind, 'claim' | 'meeting'>;
type Fields = [string, string | string[] | undefined][];

const schemas = {
  task: Task, commitment: Commitment, decision: Decision, log: Log, achievement: Achievement,
  // The heading alone: the source of a meeting stands on its outcome lines.
  meeting: Meeting.omit({ source: true }),
} as const;
// The states of a line that is not closed, and the kinds whose twin counts only while it is not closed.
const open = new Set(['open', 'doing']);
const closable = new Set<Kind>(['task', 'commitment']);
// The fields that hold a block id or goal id, which the line writes with its caret and reads back without.
const blockRefs = new Set(['reopens', 'supersedes', 'goal']);
const dailyNote = /^daily\/(\d{4}-\d{2}-\d{2})\.md$/;
const article = (kind: Kind) => `${kind === 'achievement' ? 'an' : 'a'} ${kind}`;

// Throws when the record as read back breaks its kind's schema. The error names the part that fails and can quote the
// name of a field the text holds, so it comes after the screen.
function check(kind: ListKind | 'meeting', record: unknown) {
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
// for the twin of `stored`, the line as append writes it, which roles mode rewrites (people.ts).
type Draft = { line: string; verify: (stored: string) => (item: Item) => boolean };

// The line of a list record, `- [ ] ` before a task or commitment and its date before a dated record, with its fields in
// the order given and one field per value of a list. Its twin is a line of its kind with the same normalized text
// (data-model.md §4), for a task or commitment only while it is open.
function shape(kind: ListKind, date: string | undefined, text: string, source: string, fields: Fields): Draft {
  const given = fields.flatMap(([key, value]) => (value === undefined ? [] : [value].flat().map((one) => [key, one])));
  const body = `${text}${given.map(([key, value]) => ` [${key}:: ${blockRefs.has(key) ? '^' : ''}${value}]`).join('')}`;
  const line = `- ${date === undefined ? '[ ]' : date} ${body} (source: ${source})`;
  const read = (text: string) => records(parse(`## ${kinds[kind].heading}\n${text}\n`), 'note.md');
  const verify = (stored: string) => {
    const items = read(line);
    if (items.length === 1) check(kind, items[0].record);
    const back = items.length === 1 ? items[0].record : undefined;
    const readBack = Object.entries(back?.fields ?? {}).flatMap(([key, value]) => [value].flat().map((one) => [key, one]));
    unchanged(kind, [
      ...(back?.date === date ? [] : ['date']), ...(back?.text === body ? [] : ['text']),
      ...(back?.source === source ? [] : ['source']),
      ...(JSON.stringify(readBack) === JSON.stringify(given) ? [] : ['fields']),
    ]);
    const twin = stored === line ? items[0] : read(stored)[0];
    const same = twin?.parts && normalized(twin.parts);
    return (item: Item) => item.kind === kind && (!closable.has(kind) || open.has(item.record.state ?? '')) &&
      same !== undefined && item.parts !== undefined && normalized(item.parts) === same;
  };
  return { line, verify };
}

// Writes the line under its kind's heading of the snapshot's note, or skips it when the note holds the twin of the line
// as append writes it, which roles mode rewrites (people.ts). A skip writes nothing: no lock, audit line, commit or
// event. A line the screen or the roles-mode rewrite refuses goes to append before its shape is checked, whose errors
// can quote the text: append's refusal names the rule, never the text, by an audit line and an event.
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
  const written = asWritten(home, root, [line]);
  if (!Array.isArray(written) || screen(rules(root), [line, ...written])) {
    return { note, ...(await append(home, snapshot, addition, options))[0] };
  }
  const found = records(parse(snapshot.text), note).find(verify(written[0]));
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

// `task add`: `- [ ] <text> [due:: …] [created:: …] [ref:: …] [reopens:: ^…] (source: …) ^t…` under `## Tasks`.
export async function addTask(home: string, snapshot: Snapshot, input: TaskInput, options: Options) {
  const { text, source, due, created, ref, reopens } = input;
  const fields: Fields = [['due', due], ['created', created], ['ref', ref], ['reopens', reopens]];
  return add(home, snapshot, 'task', shape('task', undefined, text, source, fields), options);
}

// `commitment add`: `- [ ] <text> [owe:: …] [wait:: …] [due:: …] [project:: …] (source: …) ^c…` under `## Commitments`.
export async function addCommitment(home: string, snapshot: Snapshot, input: CommitmentInput, options: Options) {
  const { text, source, owe, wait, due, project } = input;
  const fields: Fields = [['owe', owe], ['wait', wait], ['due', due], ['project', project]];
  return add(home, snapshot, 'commitment', shape('commitment', undefined, text, source, fields), options);
}

// `decision add`: `- <date> <text> [status:: accepted] [ref:: …] (source: …) ^d…` under `## Decisions`.
export async function addDecision(home: string, snapshot: Snapshot, input: DecisionInput, options: Options) {
  const { date, text, source, ref } = input;
  const fields: Fields = [['status', 'accepted'], ['ref', ref]];
  return add(home, snapshot, 'decision', shape('decision', date, text, source, fields), options);
}

// `log add`: `- <date> <text> [project:: …] (source: …) ^l…` under `## Log`.
export async function addLog(home: string, snapshot: Snapshot, input: LogInput, options: Options) {
  const { date, text, source, project } = input;
  return add(home, snapshot, 'log', shape('log', date, text, source, [['project', project]]), options);
}

// `achievement add`: `- <date> <text> [type:: win] [kind:: …] [effect:: …] [part:: …] [seen:: …] [criterion:: …]
// [goal:: ^…] [project:: …] (source: …) ^a…` under `## Wins`.
export async function addAchievement(home: string, snapshot: Snapshot, input: AchievementInput, options: Options) {
  const { date, text, source, kind, effect, part, seen, criteria, goal, project } = input;
  const fields: Fields = [
    ['type', 'win'], ['kind', kind], ['effect', effect], ['part', part], ['seen', seen], ['criterion', criteria],
    ['goal', goal], ['project', project],
  ];
  return add(home, snapshot, 'achievement', shape('achievement', date, text, source, fields), options);
}

// `meeting add`: `### <time> <title> ^m…` after the meetings under `## Meetings` of a daily note, daily/<date>.md, whose
// date the meeting takes. Its twin is a meeting there of the same time and title.
export async function addMeeting(home: string, snapshot: Snapshot, input: MeetingInput, options: Options) {
  const { time, title } = input;
  const date = dailyNote.exec(snapshot.path)?.[1];
  if (date === undefined) throw new ShapeError(`a meeting goes into a daily note, daily/<YYYY-MM-DD>.md: ${snapshot.path}`);
  const line = `### ${time} ${title}`;
  const read = (text: string) => records(parse(`## ${kinds.meeting.heading}\n${text}\n`), snapshot.path);
  const verify = (stored: string) => {
    const items = read(line);
    if (items.length === 1) check('meeting', items[0].record);
    const back = items.length === 1 ? items[0].record : undefined;
    unchanged('meeting', [
      ...(back?.time === time ? [] : ['time']), ...(back?.title === title && back.id === undefined ? [] : ['title']),
    ]);
    // The gateway takes no heading that ends in `#`, which a closing run of `#` would drop.
    if (title.endsWith('#')) throw new ShapeError('a meeting title must not end in #');
    const twin = read(stored)[0]?.record;
    return (item: Item) => item.kind === 'meeting' && twin !== undefined && item.record.time === twin.time &&
      item.record.title === twin.title;
  };
  return add(home, snapshot, 'meeting', { line, verify }, options);
}

// A derived note (data-model.md §1): a document rendered from records, never truth, at `path` under career/ or views/.
// `derivedFrom` names what it was rendered from; `private` gives it mode 0600.
export type DerivedInput = { path: string; body: string; derivedFrom: string; private?: boolean };

// The top folder of the vault that a note path lands in by the real folders, or undefined when it lands outside the
// vault: a symbolic link to career/ that points into inbox/ lands in inbox/.
function landsIn(vault: string, path: string) {
  const root = realpathSync(vault);
  let dir = dirname(path);
  while (dir !== '.' && !existsSync(join(root, dir))) dir = dirname(dir);
  const rel = relative(root, realpathSync(join(root, dir)));
  if (rel.startsWith('..') || isAbsolute(rel)) return undefined;
  return rel === '' ? path.split('/')[0] : rel.split(sep)[0];
}

// `derived add`: a new note `---\nderived_from: <derivedFrom>\n---\n<body>` (create). A note there with the bytes of that
// text as create writes it, which roles mode rewrites (people.ts), is skipped; any other file there is a ConflictError
// and stays as it is. A text the roles-mode rewrite refuses goes to create, whose refusal names the rule, never the text.
export async function addDerived(home: string, vault: string, input: DerivedInput, options: Options) {
  const { path, body, derivedFrom } = input;
  const top = /^[^/]+\/./.test(path) ? landsIn(vault, path) : undefined;
  if (top !== 'career' && top !== 'views') throw new ShapeError(`a derived note goes into career/ or views/: ${path}`);
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9 ._/-]*[A-Za-z0-9])?$/.test(derivedFrom)) {
    throw new ShapeError(`derived_from is a name of letters, digits, blanks and . _ / -: ${JSON.stringify(derivedFrom)}`);
  }
  if (/^﻿?---/.test(body)) throw new ShapeError(`${path}: its text starts with front matter of its own`);
  const text = `---\nderived_from: ${derivedFrom}\n---\n${body}`;
  let existing;
  try {
    existing = read(vault, path).text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ConflictError(`${path} exists and is no note to compare: ${(error as Error).message}`);
    }
  }
  const written = asWritten(home, realpathSync(vault), noteLines(text), '');
  if (existing !== undefined && Array.isArray(written)) {
    if (existing === written.join('')) return { note: path, skipped: 'duplicate' as const };
    throw new ConflictError(`${path} exists with other text`);
  }
  await create(home, vault, path, text, { ...options, private: input.private });
  return { note: path, ...(options.dryRun && { dryRun: true as const }) };
}

export type ReviewCriteria = Goals['reviewCriteria'];
// An item of the review criteria and where it stands: written by this call, held by goals.md with the same text, in
// conflict with the goals.md line of the same key, or absent from review criteria goals.md already holds. `line` is
// its line in goals.md: where it was written or the line it compares with.
export type CriteriaItem = { label: string; state: 'written' | 'same' | 'conflict' | 'absent'; line?: number };

// Renders the review criteria as the subsections of `## Review criteria` (skills/employer/SKILL.md): each item with
// its subsection, its key within it and its lines. An empty subsection is left out.
function criteriaItems(criteria: ReviewCriteria) {
  const { levels, scale, reviewDates, criteria: list, sources } = criteria;
  const items: { sub: string; key: string; label: string; lines: string[] }[] = [];
  if (levels.current !== undefined) items.push({ sub: 'Levels', key: 'current', label: 'level Current', lines: [`Current: ${levels.current}`] });
  if (levels.target !== undefined) items.push({ sub: 'Levels', key: 'target', label: 'level Target', lines: [`Target: ${levels.target}`] });
  if (scale.length > 0) items.push({ sub: 'Scale', key: 'scale', label: 'scale', lines: scale.map((step) => `- ${step}`) });
  for (const { date, text } of reviewDates) {
    items.push({ sub: 'Review dates', key: date, label: `review date ${date}`, lines: [text === undefined ? date : `- ${date}: ${text}`] });
  }
  for (const { name, current, target, source } of list) {
    if (breaksSection(name)) throw new ShapeError(`the criterion name ${name} would end or break the section`);
    const at = (level: string | undefined, which: string, expectation: string | undefined) => {
      if (expectation === undefined) return [];
      if (level === undefined) throw new ShapeError(`the criterion ${name} has a ${which} expectation, but Levels has no ${which} level`);
      return [`at ${level}: ${expectation}`];
    };
    const parts = [...at(levels.current, 'Current', current), ...at(levels.target, 'Target', target)];
    const line = `- ${name}${parts.length > 0 ? `: ${parts.join('; ')}` : ''}${source === undefined ? '' : ` (source: ${source})`}`;
    items.push({ sub: 'Criteria', key: name.toLowerCase(), label: `criterion ${name}`, lines: [line] });
  }
  for (const source of sources) {
    const name = sourceName(source);
    items.push({ sub: 'Sources', key: name.toLowerCase(), label: `source ${name}`, lines: [`- ${source}`] });
  }
  for (const line of items.flatMap((item) => item.lines)) {
    if (breaksSection(line)) throw new ShapeError(`the line ${line} would end or break ## Review criteria`);
  }
  return items;
}

// A criterion's name on its line: up to its first colon or its source. A source's name: up to its first colon, else the
// source without the read date the import adds.
const criterionName = (text: string) => /^(.+?)(?::|\s+\(source:|$)/.exec(text)![1].trim();
const sourceName = (text: string) => (/^([^:]+):/.exec(text)?.[1] ?? text.replace(/, read \d{4}-\d\d-\d\d$/, '')).trim();

// The key of a line under a subsection of `## Review criteria`, as criteriaItems gives it, or undefined.
function lineKey(sub: string, line: string) {
  if (sub === 'Levels') return /^(current|target)\s*:/i.exec(line)?.[1].toLowerCase();
  if (sub === 'Scale') return 'scale';
  if (sub === 'Review dates') return /^(?:[-*] )?(\d{4}-\d\d-\d\d)\b/.exec(line)?.[1];
  const item = /^[-*] (.+)$/.exec(line)?.[1];
  if (item !== undefined && sub === 'Criteria') return criterionName(item).toLowerCase();
  if (item !== undefined && sub === 'Sources') return sourceName(item).toLowerCase();
  return undefined;
}
// The steps of a scale as `Below, Meets` or as one `- Below` line per step.
const steps = (lines: string[]) => lines.flatMap((line) => line.replace(/^[-*] /, '').split(',')).map((s) => s.trim()).filter(Boolean);

// The lines of the first `## Review criteria` section of goals.md and its subsections, with their line numbers: the
// lines that are not blank, by subsection title ('' before the first).
function heldCriteria(text: string) {
  const note = parse(text);
  let at = (note.front?.lines.length ?? 0) + note.lines.length;
  const held = new Map<string, { line: number; text: string }[]>();
  let inside = false;
  let any = false;
  for (const section of note.sections) {
    const start = at;
    at += 1 + section.lines.length;
    if (section.level <= 2) {
      if (inside) break;
      inside = section.level === 2 && section.title === 'Review criteria';
      if (!inside) continue;
    } else if (!inside) continue;
    else any = true;
    const sub = section.level === 2 ? '' : section.title;
    const lines = held.get(sub) ?? [];
    section.lines.forEach((line, i) => {
      if (line.trim() !== '') lines.push({ line: start + 2 + i, text: line.trim() });
    });
    held.set(sub, lines);
  }
  return { held, filled: any || [...held.values()].some((lines) => lines.length > 0) };
}

// The criteria of goals.md: the name and 1-based line of each list line under `### Criteria` of its first
// `## Review criteria`, the value a `[criterion:: …]` takes.
export const criteriaNames = (text: string) =>
  (heldCriteria(text).held.get('Criteria') ?? []).flatMap(({ line, text: held }) => {
    const item = /^[-*] (.+)$/.exec(held)?.[1];
    return item === undefined ? [] : [{ name: criterionName(item), line }];
  });

// `criteria set`: the review criteria into `## Review criteria` of goals.md, with the subsections `### Levels`,
// `### Scale`, `### Review dates`, `### Criteria` and `### Sources`, through fill. When the section already holds lines,
// it writes nothing and returns each item as the section holds it: the same, in conflict or absent, by its key and
// lines as fill writes them, which roles mode rewrites (people.ts). Criteria are never merged into criteria goals.md
// holds.
export async function setReviewCriteria(home: string, snapshot: Snapshot, criteria: ReviewCriteria, options: Options) {
  if (snapshot.path !== 'goals.md') throw new ShapeError(`review criteria go into goals.md: ${snapshot.path}`);
  const checked = Goals.shape.reviewCriteria.safeParse(criteria);
  if (checked.error) {
    throw new ShapeError(`review criteria ${checked.error.issues.map((issue) => [...issue.path.map(String), issue.message].join(': ')).join('; ')}`);
  }
  const items = criteriaItems(checked.data);
  if (items.length === 0) return { note: snapshot.path, items: [] as CriteriaItem[] };
  const { held, filled } = heldCriteria(snapshot.text);
  if (filled) {
    const root = realpathSync(snapshot.vault);
    return {
      note: snapshot.path,
      items: items.map(({ sub, key: given, label, lines: block }): CriteriaItem => {
        // An item the rewrite refuses compares as given: fill would refuse it.
        const written = asWritten(home, root, [given, ...block], '\n');
        const [key, ...lines] = Array.isArray(written) ? written : [given, ...block];
        const own = (held.get(sub) ?? []).filter((line) => lineKey(sub, line.text) === key);
        if (own.length === 0) return { label, state: 'absent' };
        const same = sub === 'Scale' ? JSON.stringify(steps(own.map((line) => line.text))) === JSON.stringify(steps(lines)) :
          own.length === 1 && own[0].text === lines[0];
        return { label, state: same ? 'same' : 'conflict', line: own[0].line };
      }),
    };
  }
  const block: string[] = [];
  const at = new Map<(typeof items)[number], number>();
  for (const item of items) {
    if (block.length === 0 || items[items.indexOf(item) - 1].sub !== item.sub) block.push(...(block.length > 0 ? [''] : []), `### ${item.sub}`);
    at.set(item, block.length);
    block.push(...item.lines);
  }
  const { line } = await fill(home, snapshot, 'Review criteria', block, options);
  return {
    note: snapshot.path, ...(options.dryRun && { dryRun: true as const }),
    items: items.map((item): CriteriaItem => ({ label: item.label, state: 'written', line: line + at.get(item)! })),
  };
}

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

// The tick of the task line `^<id>` on `date`, by the checks of a tick: the one line of the vault's notes that holds
// the id, which no unreadable note may hide, is an open or doing task under `## Tasks` of a note outside inbox/ and
// archive/ that the agent wrote, with its `(source: ...)`, and without a completion or cancelled date. The line after
// it has `x` in its checkbox and ` [completion:: <date>]` right before its source; no other byte changes. Throws
// ShapeError, as nothing may be ticked. `bind` hashes the vault's real path, the note path, line number and the line
// before and after, so a token of one vault ticks no line of another.
// The one line of the vault's notes that holds `^<id>`, for an in-place edit `op` of a line of `kind`, which no
// unreadable note may hide: a top-level line of that kind, ending with the id, in a note outside inbox/ and archive/,
// that the agent wrote, with its `(source: ...)`. Throws ShapeError for any other. Its snapshot, record, line with its
// line ending, parsed parts, `<note>:<line>` and the vault's real path.
function editable(vault: string, id: string, op: string, kind: 'task' | 'decision') {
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

function tickOf(vault: string, id: string, date: string) {
  const { snapshot, item, before, parts, where, root } = editable(vault, id, 'tick', 'task');
  if (!IsoDate.safeParse(date).success) throw new ShapeError(`a tick's date is a date YYYY-MM-DD: ${date}`);
  const from = item.record.state;
  if (from !== 'open' && from !== 'doing') throw new ShapeError(`${where} is no open task: ${from ?? 'no checkbox'}`);
  if (parts.fields.completion !== undefined || parts.fields.cancelled !== undefined) {
    throw new ShapeError(`${where} already holds a completion or cancelled date`);
  }
  const after = serializeLine({ ...parts, checkbox: 'x', text: `${parts.text} [completion:: ${date}]` });
  const back = parseLine(after);
  if (back === undefined || back.source !== parts.source || back.id !== id || JSON.stringify(back.fields.completion) !== JSON.stringify([date])) {
    throw new ShapeError(`${where} would not read back ticked`);
  }
  return {
    snapshot, line: item.line, before, after, from, bind: bindOf([root, snapshot.path, String(item.line), before, after]),
  };
}

// Throws ShapeError when the ticked line, read back, breaks the task schema, such as by a due date that is no date: the
// record without its fields, and each value of a field the schema knows. A field it does not know, such as a Tasks
// plugin's scheduled date or the user's `[priority:: high]`, stays as the line holds it. Its error can quote the name of
// a field the line holds (check), so a tick runs it after the screen.
function checkTicked(after: string) {
  const items = records(parse(`## ${kinds.task.heading}\n${after.replace(/\r?\n$/, '')}\n`), 'note.md');
  if (items.length !== 1) throw new ShapeError('a ticked line would not read back as one task');
  const { fields = {}, ...rest } = items[0].record;
  check('task', { ...rest, fields: {} });
  const known = Task.shape.fields.shape;
  for (const [key, value] of Object.entries(fields)) {
    if (!Object.hasOwn(known, key)) continue;
    for (const one of [value].flat()) check('task', { ...rest, fields: { [key]: one } });
  }
}

// The vault's real path, after outsideVault, when the config folder's `tokens/`, where the grants lie (token.ts), is not
// the vault: else a preview would write its grant into the vault.
export function tokensOutside(home: string, vault: string) {
  const root = outsideVault(home, vault);
  const tokens = statSync(join(home, 'tokens'), { throwIfNoEntry: false });
  const top = statSync(root);
  if (tokens && tokens.dev === top.dev && tokens.ino === top.ino) {
    throw new Error(`the vault ${vault} is the tokens folder of the config folder ${home}`);
  }
  return root;
}

// A line without its line ending, as a preview shows it.
const bare = (text: string) => text.replace(/\r?\n$/, '');

// A tick as its preview shows it: the line before and after, without line ending, and the token that allows it.
export type TickPreview = { id: string; note: string; line: number; before: string; after: string; token: string };

// `task tick <id>` without a token: the preview of the tick of the task line `^<id>` on `date` (tickOf) and a token for
// it, stored in the config folder `home` (token.ts). The ticked line passes the task schema (checkTicked). It writes
// nothing to the vault.
export function previewTick(home: string, vault: string, id: string, date: string): TickPreview {
  tokensOutside(home, vault);
  const { snapshot, line, before, after, bind } = tickOf(vault, id, date);
  checkTicked(after);
  const token = issue(home, { op: 'tick', id, date, bind });
  return { id, note: snapshot.path, line, before: bare(before), after: bare(after), token };
}

// `task tick <id> --token <token>`: ticks the task line `^<id>` as the token's preview showed it, through tick, and
// uses the token up. Throws TokenError, and writes nothing, for a token that is missing, used, of another line, or
// whose line changed after the preview; ShapeError when the line can no longer be ticked (tickOf) or the ticked line
// breaks the task schema (checkTicked). Under the lock, after the screen, the checks of tickOf run again over the whole
// vault, so a note that came to hold the id while the tick waited refuses it; a refusal there keeps the token. The rest
// is tick's.
export async function tickTask(home: string, vault: string, id: string, token: string, options: Options): Promise<Result> {
  tokensOutside(home, vault);
  const grant = grantOf(home, token);
  if (grant.op !== 'tick' || grant.id !== id) throw new TokenError(`refused: the token is not for a tick of ^${id}`);
  const { snapshot, line, before, after, from, bind } = tickOf(vault, id, grant.date);
  const changed = new TokenError('refused: the line changed after its preview; preview it again');
  if (bind !== grant.bind) throw changed;
  const added = await tick(home, snapshot, {
    id, line, before, after, from,
    check: () => {
      const now = tickOf(vault, id, grant.date);
      if (now.bind !== bind || grantOf(home, token).bind !== bind) throw changed;
      checkTicked(now.after);
    },
    redeem: () => redeem(home, token),
  }, options);
  return options.dryRun ? { note: snapshot.path, dryRun: true, line, text: added.text } : { note: snapshot.path, ...added };
}

// The supersede of the decision line `^<id>` by a new decision of `input`, by the checks of a supersede: the one line of
// the vault's notes that holds the id, which no unreadable note may hide, is an accepted decision under `## Decisions`
// of a note outside inbox/ and archive/ that the agent wrote, with its `(source: ...)`, and the new decision's date is
// not before the old one's, which a decision without a date does not check. The line after it holds
// `[status:: superseded]` in place of its one `[status:: accepted]`; no other byte changes. The new line is the
// decision line of `input` with `[supersedes:: ^<id>]` after its status, and `written` that line as the people policy
// writes it (people.ts), or `refused` its refusal. Throws ShapeError, as nothing may be superseded. `bind` hashes the
// vault's real path, the note path, line number, the line before and after, the new line as given and as written, and
// the note's text.
// The new line's shape check, whose errors can quote the text, is `draft.verify`, which runs after the screen.
function supersedeOf(home: string, vault: string, id: string, input: DecisionInput) {
  const { snapshot, item, before, parts, where, root } = editable(vault, id, 'supersede', 'decision');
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
  const written = asWritten(home, root, [draft.line]);
  const base = { snapshot, line: item.line, before, after, draft };
  if (!Array.isArray(written)) return { ...base, refused: written };
  // The whole note, so the new line lands where the preview put it.
  const bind = bindOf([root, snapshot.path, String(item.line), before, after, draft.line, written[0], snapshot.text]);
  return { ...base, refused: undefined, written: written[0], bind };
}

// A supersede as its preview shows it: the old line's number in the note now, the old line before and after, and the
// new line as written with its line number in the note after the write, each without line ending and block id, and
// the token that allows it.
export type SupersedePreview = {
  id: string; note: string; line: number; before: string; after: string; new: { line: number; text: string }; token: string;
};
// A supersede as written: the new line, and the old line after the edit, each with its line number in the note after
// the write; for a dry run the new line without its block id.
export type SupersedeResult =
  | (Added & { note: string; dryRun?: undefined; supersedes: Added })
  | { note: string; dryRun: true; line: number; text: string; supersedes: Added };

const withoutId = (text: string) => text.replace(/ \^[0-9a-z]{7}$/, '');

// `decision supersede <id>` without a token: the preview of the supersede of the decision line `^<id>` by a new decision
// of `input` (supersedeOf), and a token for it, stored in the config folder `home` (token.ts). It runs the supersede's
// checks as a dry run, the people policy, the screen and the new line's shape included, so a refused preview issues no
// token; a refusal throws RuleError without an audit line. It writes nothing to the vault.
export async function previewSupersede(
  home: string, vault: string, id: string, input: DecisionInput, options: Options,
): Promise<SupersedePreview> {
  tokensOutside(home, vault);
  const of = supersedeOf(home, vault, id, input);
  if (of.refused) throw new RuleError(of.refused.rule, of.refused.reason);
  const { snapshot, line, before, after, draft, written, bind } = of;
  const [, next] = await supersede(home, snapshot, {
    id, line, before, after, text: draft.line, written,
    check: () => {
      const now = supersedeOf(home, vault, id, input);
      if (now.refused || now.bind !== bind) throw new ConflictError(`${snapshot.path}:${line} changed while it was read; preview it again`);
      draft.verify(written);
    },
    redeem: () => {
      throw new Error('a preview writes nothing');
    },
  }, { ...options, dryRun: true });
  const token = issue(home, { op: 'supersede', id, date: input.date, bind });
  return { id, note: snapshot.path, line, before: bare(before), after: bare(after), new: { line: next.line, text: withoutId(next.text) }, token };
}

// `decision supersede <id> --token <token>`: supersedes the decision line `^<id>` as the token's preview showed it,
// with the same `input`, through supersede, and uses the token up. Throws TokenError, and writes nothing, for a token
// that is missing, used, of another line, or whose line or new line changed after the preview; ShapeError when the line
// can no longer be superseded (supersedeOf) or the new line breaks its shape. A people policy refusal goes to the
// supersede, which records it by an audit line and an event and keeps the token. Under the lock, after the screen, the
// checks of supersedeOf run again over the whole vault, so a note that came to hold the id while the supersede waited
// refuses it; a refusal there keeps the token. The rest is supersede's.
export async function supersedeDecision(
  home: string, vault: string, id: string, token: string, input: DecisionInput, options: Options,
): Promise<SupersedeResult> {
  tokensOutside(home, vault);
  const grant = grantOf(home, token);
  if (grant.op !== 'supersede' || grant.id !== id) throw new TokenError(`refused: the token is not for a supersede of ^${id}`);
  const of = supersedeOf(home, vault, id, input);
  const changed = new TokenError('refused: the decision or its new line changed after the preview; preview it again');
  if (!of.refused && of.bind !== grant.bind) throw changed;
  const { snapshot, line, before, after, draft } = of;
  const written = of.refused ? draft.line : of.written;
  const [old, next] = await supersede(home, snapshot, {
    id, line, before, after, text: draft.line, written,
    check: () => {
      const now = supersedeOf(home, vault, id, input);
      if (now.refused || now.bind !== grant.bind || grantOf(home, token).bind !== grant.bind) throw changed;
      draft.verify(written);
    },
    redeem: () => redeem(home, token),
  }, options);
  const supersedes = { id: old.id, line: old.line, text: old.text };
  return options.dryRun ?
    { note: snapshot.path, dryRun: true, line: next.line, text: withoutId(next.text), supersedes } :
    { note: snapshot.path, ...next, supersedes };
}

// `section add`: plain lines under a view of its own note, `## Employer rules` of rules.md or `## Review criteria` of
// goals.md, or under one of its `###` subsections (viewParts), as the employer skill notes them, through writeNotes. A
// line the section holds is not added again. Throws ShapeError for another note, heading or subsection; the gateway
// refuses a line that is a heading or, in rules.md, a line of a rule's terms such as `Skip:`. Returns whether the note
// changed.
export async function addSection(
  home: string, vault: string, input: { note: string; heading: string; under?: string; lines: string[] }, options: Options,
) {
  const { note, heading, under, lines } = input;
  if (!Object.hasOwn(viewParts, heading) || views[heading as View] !== note) {
    throw new ShapeError(`section add writes ## Employer rules of rules.md or ## Review criteria of goals.md: ${note} ## ${heading}`);
  }
  const view = heading as View;
  if (under !== undefined && !viewParts[view]?.includes(under)) {
    throw new ShapeError(`## ${heading} takes the subsections ${viewParts[view]?.join(', ')}: ${under}`);
  }
  if (lines.length === 0) throw new ShapeError('section add takes at least one line');
  const { changed } = await writeNotes(home, vault, 'view', [{ note, kind: 'view', view, lines, ...(under !== undefined && { under }) }], options);
  return changed.length > 0;
}

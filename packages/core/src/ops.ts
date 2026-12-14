// The record operations of the write gateway: each writes one line in its kind's shape of docs/architecture/data-model.md
// §2 under its heading, through append, and skips a line whose twin the note holds. A derived note and the review
// criteria of goals.md go through create and fill.
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { Achievement, Commitment, Decision, Goals, Log, Meeting, Task } from '@second-brain/schema';
import {
  type Added, append, breaksSection, ConflictError, create, fill, type Options, read, type Snapshot,
} from './gateway.ts';
import { type Kind, kinds } from './kinds.ts';
import { parse } from './note.ts';
import { asWritten, noteLines } from './people.ts';
import { type Item, normalized, records } from './records.ts';
import { rules, screen } from './screen.ts';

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
const blockRefs = new Set(['reopens', 'goal']);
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
async function add(home: string, snapshot: Snapshot, kind: Kind, { line, verify }: Draft, options: Options): Promise<Result> {
  const note = snapshot.path;
  // By the real folders, as append writes through them: a symbolic link into inbox/ is inbox/.
  const root = realpathSync(snapshot.vault);
  const top = relative(root, realpathSync(join(root, dirname(note)))).split(sep)[0].toLowerCase();
  if (top === 'inbox' || top === 'archive') throw new ShapeError(`${article(kind)} goes into a note, not into ${top}/: ${note}`);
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

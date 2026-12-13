// The record operations of the write gateway: each writes one line in its kind's shape of docs/architecture/data-model.md
// §2 under its heading, through append, and skips a line whose twin the note holds.
import { realpathSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { Achievement, Commitment, Decision, Log, Meeting, Task } from '@second-brain/schema';
import { type Added, append, ConflictError, type Kind, kinds, type Options, read, type Snapshot } from './gateway.ts';
import { parse } from './note.ts';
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
// for its twin.
type Draft = { line: string; verify: () => (item: Item) => boolean };

// The line of a list record, `- [ ] ` before a task or commitment and its date before a dated record, with its fields in
// the order given and one field per value of a list. Its twin is a line of its kind with the same normalized text
// (data-model.md §4), for a task or commitment only while it is open.
function shape(kind: ListKind, date: string | undefined, text: string, source: string, fields: Fields): Draft {
  const given = fields.flatMap(([key, value]) => (value === undefined ? [] : [value].flat().map((one) => [key, one])));
  const body = `${text}${given.map(([key, value]) => ` [${key}:: ${blockRefs.has(key) ? '^' : ''}${value}]`).join('')}`;
  const line = `- ${date === undefined ? '[ ]' : date} ${body} (source: ${source})`;
  const verify = () => {
    const items = records(parse(`## ${kinds[kind].heading}\n${line}\n`), 'note.md');
    if (items.length === 1) check(kind, items[0].record);
    const back = items.length === 1 ? items[0].record : undefined;
    const readBack = Object.entries(back?.fields ?? {}).flatMap(([key, value]) => [value].flat().map((one) => [key, one]));
    unchanged(kind, [
      ...(back?.date === date ? [] : ['date']), ...(back?.text === body ? [] : ['text']),
      ...(back?.source === source ? [] : ['source']),
      ...(JSON.stringify(readBack) === JSON.stringify(given) ? [] : ['fields']),
    ]);
    const same = normalized(items[0].parts!);
    return (item: Item) => item.kind === kind && (!closable.has(kind) || open.has(item.record.state ?? '')) &&
      item.parts !== undefined && normalized(item.parts) === same;
  };
  return { line, verify };
}

// Writes the line under its kind's heading of the snapshot's note, or skips it when the note holds its twin. A skip
// writes nothing: no lock, audit line, commit or event. A line the screen refuses goes to append before its shape is
// checked, whose errors can quote the text: append's refusal names the rule, never the text, by an audit line and an
// event.
async function add(home: string, snapshot: Snapshot, kind: Kind, { line, verify }: Draft, options: Options): Promise<Result> {
  const note = snapshot.path;
  // By the real folders, as append writes through them: a symbolic link into inbox/ is inbox/.
  const root = realpathSync(snapshot.vault);
  const top = relative(root, realpathSync(join(root, dirname(note)))).split(sep)[0].toLowerCase();
  if (top === 'inbox' || top === 'archive') throw new ShapeError(`${article(kind)} goes into a note, not into ${top}/: ${note}`);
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
  return options.dryRun ? { note, dryRun: true, line: added.line, text: line } : { note, ...added };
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
  const verify = () => {
    const items = records(parse(`## ${kinds.meeting.heading}\n${line}\n`), snapshot.path);
    if (items.length === 1) check('meeting', items[0].record);
    const back = items.length === 1 ? items[0].record : undefined;
    unchanged('meeting', [
      ...(back?.time === time ? [] : ['time']), ...(back?.title === title && back.id === undefined ? [] : ['title']),
    ]);
    // The gateway takes no heading that ends in `#`, which a closing run of `#` would drop.
    if (title.endsWith('#')) throw new ShapeError('a meeting title must not end in #');
    return (item: Item) => item.kind === 'meeting' && item.record.time === time && item.record.title === title;
  };
  return add(home, snapshot, 'meeting', { line, verify }, options);
}

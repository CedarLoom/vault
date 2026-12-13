// The record operations of the write gateway: each writes one line in its kind's shape of docs/architecture/data-model.md
// §2 under its heading, through append, and skips a line whose open twin the note holds.
import { realpathSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { Commitment, Task } from '@second-brain/schema';
import { type Added, append, ConflictError, kinds, type Options, read, type Snapshot } from './gateway.ts';
import { parse } from './note.ts';
import { normalized, records } from './records.ts';
import { rules, screen } from './screen.ts';

// A new task. Each value is one line; a date is YYYY-MM-DD; `reopens` is the block id of the closed task, without caret.
export type TaskInput = { text: string; source: string; due?: string; created?: string; ref?: string; reopens?: string };
// A new commitment: what the user owes someone (`owe`) or waits for from someone (`wait`), at least one of them.
export type CommitmentInput = {
  text: string; source: string; owe?: string; wait?: string; due?: string; project?: string;
};
// The line as written, or for a skipped line its open twin: the twin's block id when it has one, its line and text.
export type Result = (Added & { note: string; skipped?: undefined }) |
  { note: string; skipped: 'duplicate'; id?: string; line: number; text: string };

// The states of a line that is not closed.
const open = new Set(['open', 'doing']);
// The fields that hold a block id, which the line writes with its caret and reads back without.
const blockRefs = new Set(['reopens']);

// The line of a record, its fields in the order given, and the record that line reads back as. An error names the part
// that fails, never the text: the screen has not run yet.
function shape(kind: 'task' | 'commitment', text: string, source: string, fields: [string, string | undefined][]) {
  const given = fields.filter((field): field is [string, string] => field[1] !== undefined);
  const body = `${text}${given.map(([key, value]) => ` [${key}:: ${blockRefs.has(key) ? '^' : ''}${value}]`).join('')}`;
  const line = `- [ ] ${body} (source: ${source})`;
  const items = records(parse(`## ${kinds[kind].heading}\n${line}\n`), 'note.md');
  const schema = kind === 'task' ? Task : Commitment;
  const checked = items.length === 1 ? schema.safeParse(items[0].record) : undefined;
  if (checked?.error) {
    const issues = checked.error.issues.map((issue) => [...issue.path.map(String), issue.message].join(': '));
    throw new Error(`a ${kind} ${issues.join('; ')}`);
  }
  const back = items.length === 1 ? items[0].record : undefined;
  const lost = [
    ...(back?.text === body ? [] : ['text']), ...(back?.source === source ? [] : ['source']),
    ...(JSON.stringify(Object.entries(back?.fields ?? {})) === JSON.stringify(given) ? [] : ['fields']),
  ];
  if (lost.length > 0) {
    throw new Error(`a ${kind} line would not read back as given: its ${lost.join(', ')} would change, such as by a ` +
      'line break, a field in the text or a parenthesis in the source');
  }
  return { line, parts: items[0].parts! };
}

// Writes the line under its kind's heading of the snapshot's note, or skips it when an open line of its kind there has
// the same normalized text (data-model.md §4). A skip writes nothing: no lock, audit line, commit or event. A line the
// screen refuses goes to append first, whose refusal names the rule, never the text, by an audit line and an event.
async function add(
  home: string, snapshot: Snapshot, kind: 'task' | 'commitment', { line, parts }: ReturnType<typeof shape>,
  options: Options,
): Promise<Result> {
  const note = snapshot.path;
  // By the real folders, as append writes through them: a symbolic link into inbox/ is inbox/.
  const root = realpathSync(snapshot.vault);
  const top = relative(root, realpathSync(join(root, dirname(note)))).split(sep)[0].toLowerCase();
  if (top === 'inbox' || top === 'archive') throw new Error(`a ${kind} goes into a note, not into ${top}/: ${note}`);
  const addition = [{ kind, text: line }];
  if (screen(rules(root), [line])) return { note, ...(await append(home, snapshot, addition, options))[0] };
  const text = normalized(parts);
  const twin = records(parse(snapshot.text), note).find((item) =>
    item.kind === kind && open.has(item.record.state ?? '') && item.parts !== undefined && normalized(item.parts) === text);
  if (twin) {
    // The twin as the note holds it now: append refuses a changed note the same way.
    const now = read(snapshot.vault, note);
    const stat = Object.keys(now.stat) as (keyof Snapshot['stat'])[];
    if (now.text !== snapshot.text || stat.some((key) => now.stat[key] !== snapshot.stat[key])) {
      throw new ConflictError(`${note} changed after it was read; read it again`);
    }
    return {
      note, skipped: 'duplicate', ...(twin.record.id !== undefined && { id: twin.record.id }), line: twin.line,
      text: snapshot.text.split(/\r?\n/)[twin.line - 1],
    };
  }
  return { note, ...(await append(home, snapshot, addition, options))[0] };
}

// `task add`: `- [ ] <text> [due:: …] [created:: …] [ref:: …] [reopens:: ^…] (source: …) ^t…` under `## Tasks`.
export async function addTask(home: string, snapshot: Snapshot, input: TaskInput, options: Options) {
  const { text, source, due, created, ref, reopens } = input;
  const fields: [string, string | undefined][] = [['due', due], ['created', created], ['ref', ref], ['reopens', reopens]];
  return add(home, snapshot, 'task', shape('task', text, source, fields), options);
}

// `commitment add`: `- [ ] <text> [owe:: …] [wait:: …] [due:: …] [project:: …] (source: …) ^c…` under `## Commitments`.
export async function addCommitment(home: string, snapshot: Snapshot, input: CommitmentInput, options: Options) {
  const { text, source, owe, wait, due, project } = input;
  const fields: [string, string | undefined][] = [['owe', owe], ['wait', wait], ['due', due], ['project', project]];
  return add(home, snapshot, 'commitment', shape('commitment', text, source, fields), options);
}

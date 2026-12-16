// The line records of a note: the list lines without indent under a record heading and the meeting headings of a daily
// note, each with its line number and its record. The kinds, their headings, line forms and fields come from the schema
// the caller passes, and recordIssues checks a record against its kind.
import { type Line, parseLine } from './line.ts';
import type { Note } from './note.ts';
import { checkSchema, type KindSpec, type LineForm, meetingOf, type Schema } from './schema.ts';
import { isDate } from './values.ts';

// A record as read. A key the line lacks stays out, so recordIssues names what is missing.
export type Shape = {
  kind: string; id?: string; source?: string; state?: string; date?: string; text?: string; time?: string; title?: string;
  fields?: Record<string, string | string[]>;
};
// A record of a note: its kind, the `##` heading it stands under and its 1-based line number. `parts` holds the list
// line as parseLine reads it, with the fields of a Dataview tick moved before the source; none for a meeting. `error`
// says why the line lacks its kind's form; the record is then shaped as far as it goes.
export type Item = { kind: string; heading: string; line: number; parts?: Line; record: Shape; error?: string };

const states = new Map([[' ', 'open'], ['/', 'doing'], ['x', 'done'], ['X', 'done'], ['-', 'cancelled']]);
const leadingDate = /^(\d{4}-\d{2}-\d{2})(?!\d)/;
// A code fence marker, by the rules of `parse`.
const fenceMarker = /^ {0,3}(`{3,}|~{3,})/;
// The fields a tick or cancel in the Tasks plugin's Dataview format adds to a line, with their leading blanks.
const tickField = /^[ \t]+\[(?:completion|cancelled)::[^\]]*\]$/;
const tickKey = /\[(?:completion|cancelled)::/y;
const fieldKey = /\[[\w-]+::/y;

// The text without its tick fields, each from its key to the first `]` after it. A loop, as one regex retries each
// key that no `]` closes up to the end of the text.
function withoutTicks(text: string) {
  let outside = '';
  let from = 0;
  for (let i = text.indexOf('['); i !== -1; i = text.indexOf('[', i + 1)) {
    tickKey.lastIndex = i;
    if (!tickKey.test(text)) continue;
    const end = text.indexOf(']', tickKey.lastIndex);
    if (end === -1) break;
    outside += text.slice(from, i);
    from = end + 1;
    i = end;
  }
  return outside + text.slice(from);
}

// The normalized text of a list record: its text and source without the tick fields, with runs of
// blanks as one blank. `parts` is a record's as `records` reads it, so the marker, checkbox, Tasks plugin fields and
// block id are already out. A tick in the emoji or the Dataview format keeps it.
export const normalized = ({ text, source }: Line) =>
  withoutTicks(`${text}${source === undefined ? '' : ` (source: ${source})`}`).replace(/\s+/g, ' ').trim();

// The text outside the `[key:: value]` fields, by the bracket depth parseLine reads them with.
export function outsideFields(text: string) {
  let outside = '';
  let from = 0;
  for (let i = text.indexOf('['); i !== -1; i = text.indexOf('[', i + 1)) {
    fieldKey.lastIndex = i;
    if (!fieldKey.test(text)) continue;
    let depth = 0;
    let end = i;
    for (; end < text.length; end++) {
      if (text[end] === '[') depth++;
      else if (text[end] === ']' && --depth === 0) break;
    }
    if (end === text.length) break;
    outside += text.slice(from, i);
    from = end + 1;
    i = end;
  }
  return outside + text.slice(from);
}

// The lines outside code fences, others undefined: a list line or link in a fence is an example, not a record. A fence
// never spans a heading, as `parse` reads no heading inside one.
export function unfenced(lines: string[]) {
  let fence: string | undefined;
  return lines.map((line) => {
    const text = line.replace(/\r?\n$/, '');
    const marker = fenceMarker.exec(text)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && text.trim() === marker) fence = undefined;
      return undefined;
    }
    if (marker && !(marker[0] === '`' && text.trimStart().slice(marker.length).includes('`'))) {
      fence = marker;
      return undefined;
    }
    return line;
  });
}

// Where the run of tick fields that ends `text` starts, or text.length without one. A loop, as one regex over the run
// backtracks without bound on a long line.
function ticksStart(text: string) {
  let start = text.length;
  while (text[start - 1] === ']') {
    const open = text.lastIndexOf('[', start - 1);
    let blank = open;
    while (blank > 0 && (text[blank - 1] === ' ' || text[blank - 1] === '\t')) blank--;
    if (open === -1 || !tickField.test(text.slice(blank, start))) break;
    start = blank;
  }
  return start;
}

// A tick in the Tasks plugin's Dataview format writes its field after the source, and after any emoji fields there,
// where parseLine finds no source: the line as read with the tick fields before the source, so the tick keeps the
// line's source, author and fields.
function withSource(line: Line): Line {
  const at = line.source === undefined ? ticksStart(line.text) : line.text.length;
  const inner = at < line.text.length ? parseLine(`- [ ] ${line.text.slice(0, at)}`) : undefined;
  if (inner?.source === undefined) return line;
  const moved = parseLine(`- [ ] ${inner.text}${line.text.slice(at)} (source: ${inner.source})` +
    `${inner.stamps ?? ''}${line.stamps ?? ''}`);
  if (moved?.source === undefined) return line;
  return { ...line, text: moved.text, source: moved.source, fields: moved.fields, author: moved.author };
}

// A field of the kind typed `list` is a list also with one value.
function listItem(kind: string, form: LineForm, types: KindSpec['fields'], heading: string, line: number, parts: Line): Item {
  // No prototype: a field named `__proto__` is a key like any other.
  const fields: Record<string, string | string[]> = Object.create(null);
  for (const [key, values] of Object.entries(parts.fields)) {
    const first = values[0];
    if (types?.[key] === 'list' || values.length > 1) fields[key] = values;
    else if (first !== undefined) fields[key] = first;
  }
  const text = parts.text.trim();
  const record: Shape = { kind, ...(parts.id !== undefined && { id: parts.id }), ...(parts.source !== undefined && { source: parts.source }) };
  if (parts.checkbox !== undefined) {
    const state = states.get(parts.checkbox);
    if (state !== undefined) record.state = state;
  }
  let error: string | undefined;
  if (form === 'checkbox') {
    if (parts.checkbox === undefined) error = `a line under ## ${heading} has no checkbox, such as - [ ]`;
    record.text = text;
  } else if (form === 'dated' || form === 'optionally dated') {
    const date = leadingDate.exec(text)?.[1];
    if (date === undefined && form === 'dated') error = `a line under ## ${heading} starts with no YYYY-MM-DD date`;
    if (date !== undefined) record.date = date;
    record.text = date === undefined ? text : text.slice(date.length).trim();
  } else if (outsideFields(text).trim() !== '') {
    // A line of fields, such as a claim, holds no text beside them.
    error = `a line under ## ${heading} holds text beside its fields`;
  }
  record.fields = fields;
  return { kind, heading, line, parts, record, ...(error !== undefined && { error }) };
}

// The records of a note in line order by the schema's kinds. `path` is the note's vault-relative path: the meetings of a
// note in the meeting kind's folder, such as daily/<date>.md, take its date.
export function records(schema: Schema, note: Note, path: string): Item[] {
  checkSchema(schema);
  const items: Item[] = [];
  const meeting = meetingOf(schema);
  // The `##` headings whose list lines are records, by heading. A meeting is a heading, not a list line.
  const listKinds = new Map(Object.entries(schema.kinds).flatMap(([kind, { heading, form, fields }]) => form === undefined ? [] : [[heading, { kind, form, fields }]]));
  const day = meeting && path.startsWith(`${meeting.folder}/`) ? leadingDate.exec(path.slice(meeting.folder.length + 1))?.[1] : undefined;
  let line = (note.front?.lines.length ?? 0) + note.lines.length;
  let meetings = false;
  for (const section of note.sections) {
    const at = ++line;
    line += section.lines.length;
    if (section.level <= 2) meetings = section.level === 2 && section.title === meeting?.heading;
    const title = meeting && day !== undefined && meetings && section.level === meeting.level ? meeting.read.exec(section.title) : null;
    if (meeting && title) {
      const [, time, text, id] = title;
      items.push({
        kind: meeting.kind, heading: meeting.heading, line: at,
        record: { kind: meeting.kind, ...(id !== undefined && { id }), date: day, time, title: text },
      });
      continue;
    }
    const list = section.level === 2 ? listKinds.get(section.title) : undefined;
    if (list === undefined) continue;
    unfenced(section.lines).forEach((text, i) => {
      const parts = text === undefined ? undefined : parseLine(text);
      if (parts !== undefined && parts.indent === '') {
        items.push(listItem(list.kind, list.form, list.fields, section.title, at + 1 + i, withSource(parts)));
      }
    });
  }
  return items;
}

// A kind's name with its article, as `an achievement` or `a task`.
export const article = (kind: string) => `${/^[aeiou]/i.test(kind) ? 'an' : 'a'} ${kind}`;

// What breaks the record's kind in the schema, one text each: its block id without the kind's prefix, a date that is
// no calendar date, a list line without text, a field the kind does not declare or whose value breaks its type, and a
// required field the line lacks. A meeting is checked by its kind's read form alone.
export function recordIssues(schema: Schema, { kind, record }: Pick<Item, 'kind' | 'record'>) {
  const spec = Object.hasOwn(schema.kinds, kind) ? schema.kinds[kind] : undefined;
  if (spec === undefined) return [`the schema has no kind ${kind}`];
  const issues: string[] = [];
  if (record.id !== undefined && !new RegExp(`^${spec.prefix}[0-9a-z]+$`).test(record.id)) {
    issues.push(`the block id ^${record.id} does not start with the prefix ${spec.prefix} of ${article(kind)}`);
  }
  if (record.date !== undefined && !isDate(record.date)) issues.push(`the date ${record.date} is no calendar date`);
  if (spec.form === undefined) return issues;
  if (spec.form !== 'fields' && !record.text) issues.push(`${article(kind)} line has no text`);
  if (record.source === '') issues.push('the source is empty');
  const fields = record.fields ?? {};
  for (const [key, value] of Object.entries(fields)) {
    const type = Object.hasOwn(spec.fields, key) ? spec.fields[key] : undefined;
    const values = [value].flat();
    if (type === undefined) issues.push(`the field ${key} is none of the fields of ${article(kind)}`);
    else if (type !== 'list' && values.length > 1) issues.push(`the field ${key} stands more than once`);
    else if (values.some((one) => one === '')) issues.push(`the field ${key} is empty`);
    else if (type === 'date' && !values.every((one) => isDate(one))) issues.push(`the field ${key} is no date YYYY-MM-DD: ${values.join(', ')}`);
    else if (typeof type === 'object' && !values.every((one) => type.includes(one))) {
      issues.push(`the field ${key} is none of ${type.join(', ')}: ${values.join(', ')}`);
    }
  }
  for (const need of spec.required) {
    const any = [need].flat();
    if (!any.some((key) => Object.hasOwn(fields, key))) {
      issues.push(any.length === 1 ? `${article(kind)} needs the field ${any[0]}` : `${article(kind)} needs one of the fields ${any.join(', ')}`);
    }
  }
  return issues;
}

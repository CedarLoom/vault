// The schema of a vault the core reads: its folders and root files, its note kinds and front matter types, its record
// kinds with their fields, its views and the guard of its batches. The core names no kind, view or folder of its own;
// the caller passes the schema, which loadSchema reads from the vault's schema.json (src/schema VaultSchema).
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { issueText, type PropertyType, VaultSchema } from '../schema/index.ts';
import { parse } from './note.ts';

// How the text of a record's list line reads: with a checkbox such as `- [ ]`, after a YYYY-MM-DD date, after an
// optional date, or as fields only with no text beside them.
export type LineForm = 'checkbox' | 'dated' | 'optionally dated' | 'fields';
// The one kind whose record is a heading of `level` below its level-2 heading, with list lines under it, in a note of
// `folder` named by its date, <folder>/<YYYY-MM-DD>.md, whose date it takes. `title` is the form of the heading's text
// as a write gives it and `form` that form as an error names it; `read` reads the text into its time, title and block id.
export type Meeting = { level: number; folder: string; title: RegExp; form: string; read: RegExp };
// The value of an inline field: one text, one date, a list of texts, or one of the listed values.
export type FieldType = 'text' | 'date' | 'list' | readonly string[];
// A record kind: the block id prefix of its lines and the level-2 heading they go under, with its line form, its inline
// fields and the fields a line needs (a list: one of them), or, for the meeting kind, its meeting.
export type KindSpec = { prefix: string; heading: string } & (
  | { form: LineForm; fields: Readonly<Record<string, FieldType>>; required: readonly (string | readonly string[])[]; meeting?: undefined }
  | { meeting: Meeting; form?: undefined; fields?: undefined; required?: undefined }
);
// A note kind: the notes whose vault-relative path `path` matches, the front matter properties each needs, the values a
// property may take, the days after which a note without a commit is stale, and whether another note must link to it.
export type NoteKind = {
  path: RegExp; required: readonly string[]; values: Readonly<Record<string, readonly string[]>>; staleDays?: number; linked: boolean;
};
// A view: lines without block ids under its heading, in the notes whose path `notes.path` matches, its first group a
// valid YYYY-MM-DD date when `notes.date`; `notes.label` names those notes in an error. Each line has the form `line`.
// It goes at the note's end as a new section of its heading (`at: end`), under a `## ` heading each write names, added at
// the note's end when missing, whose text has the form `title` (`at: heading`), or under the heading path `under`, with `empty` as the line that starts
// the section when no line comes, and at most `max.lines` list lines unless the user grew it.
export type ViewSpec = {
  notes: { path: RegExp; date?: boolean; label: string };
  line: RegExp;
  place: { at: 'end' } | { at: 'heading'; title: RegExp } | { under: string[]; empty?: string; max?: { lines: number; why: string } };
};
// `folders` are the top-level folders init and ensure create, `files` the root files they create with their text when
// missing, `context` the root files a session starts with. `properties` types the front matter keys; `notes` holds the
// note kinds, the first whose path matches a note being its kind. `guard`, given the vault's real path, throws to
// refuse a batch: it runs before the screen and again under the vault lock, as does the check of `refused`, the
// top-level folders, in any case, whose notes take no write. `forgettable` names the one folder of person notes, whose
// notes `cvault forget` deletes, if any; `noPersonalData` marks a vault that keeps no personal data
// (keepsNoPersonalData).
export type Schema = {
  folders: readonly string[];
  files: Readonly<Record<string, string>>;
  context: readonly string[];
  properties: Readonly<Record<string, PropertyType>>;
  notes: Readonly<Record<string, NoteKind>>;
  kinds: Readonly<Record<string, KindSpec>>;
  views: Readonly<Record<string, ViewSpec>>;
  guard: (root: string) => void;
  refused: readonly string[];
  forgettable?: string;
  noPersonalData?: boolean;
};

// The rule of a vault whose schema keeps no personal data: the folder of person notes it refuses, if the schema has
// one. Undefined when the vault keeps personal data.
export const keepsNoPersonalData = (schema: Schema) => (schema.noPersonalData ? { folder: schema.forgettable } : undefined);

// The note kind of a vault-relative path with its name, the first whose path matches, or undefined for a plain note.
export function noteKindOf(schema: Schema, path: string) {
  const found = Object.entries(schema.notes).find(([, kind]) => kind.path.test(path.normalize('NFC')));
  return found && { name: found[0], ...found[1] };
}

// A text the gateway writes as one line or heading: not empty, without a line break, not starting with `#`.
const oneLine = (text: string) => text !== '' && !/[\r\n]/.test(text) && !text.startsWith('#');
// A regex with the g or y flag keeps its lastIndex between tests, so one line's test would change the next one's.
function stateless(what: string, regex: RegExp) {
  if (regex.global || regex.sticky) throw new Error(`${what} is a regex with the g or y flag: ${regex}`);
}

// Throws for a schema whose kinds and views the gateway could not tell apart or place: two kinds of one prefix or
// heading, more than one meeting kind, a prefix that is not one lowercase ASCII letter, a kind heading or view name
// that is empty, holds a line break or starts with `#`, a meeting level outside 3 to 6, a meeting folder that is empty
// or holds a slash or line break, a view's heading path or empty line with a line break, a regex with the g or y
// flag, or a refused folder that is empty or holds a slash. The gateway and records check the schema on each call.
export function checkSchema(schema: Schema) {
  for (const folder of schema.refused) {
    if (folder === '' || /[/\\]/.test(folder)) throw new Error(`the refused folder ${JSON.stringify(folder)} is empty or holds a slash`);
  }
  const prefixes = new Map<string, string>();
  const headings = new Map<string, string>();
  let meeting: string | undefined;
  for (const [kind, { prefix, heading, meeting: isMeeting }] of Object.entries(schema.kinds)) {
    if (!/^[a-z]$/.test(prefix)) throw new Error(`the kind ${kind} has a prefix that is not one lowercase letter a-z: ${JSON.stringify(prefix)}`);
    if (!oneLine(heading)) {
      throw new Error(`the kind ${kind} has a heading that is empty, holds a line break or starts with #: ${JSON.stringify(heading)}`);
    }
    if (parse(`## ${heading}\n`).sections[0]?.title !== heading) {
      throw new Error(`the kind ${kind} has a heading that does not round-trip in Markdown: ${JSON.stringify(heading)}`);
    }
    if (prefixes.has(prefix)) throw new Error(`the kinds ${prefixes.get(prefix)} and ${kind} have one prefix: ${prefix}`);
    if (headings.has(heading)) throw new Error(`the kinds ${headings.get(heading)} and ${kind} have one heading: ${heading}`);
    if (isMeeting && meeting !== undefined) throw new Error(`the kinds ${meeting} and ${kind} are both meetings`);
    prefixes.set(prefix, kind);
    headings.set(heading, kind);
    if (isMeeting) {
      meeting = kind;
      if (!Number.isInteger(isMeeting.level) || isMeeting.level < 3 || isMeeting.level > 6) {
        throw new Error(`the meeting kind ${kind} has a level outside 3 to 6: ${isMeeting.level}`);
      }
      if (isMeeting.folder === '' || /[/\\\r\n]/.test(isMeeting.folder)) {
        throw new Error(`the meeting kind ${kind} has a folder that is empty or holds a slash or line break: ${JSON.stringify(isMeeting.folder)}`);
      }
      stateless(`the title of the meeting kind ${kind}`, isMeeting.title);
      stateless(`the read form of the meeting kind ${kind}`, isMeeting.read);
    }
  }
  for (const [view, { notes, line, place }] of Object.entries(schema.views)) {
    if (!oneLine(view)) throw new Error(`the view ${JSON.stringify(view)} has a name that is empty, holds a line break or starts with #`);
    stateless(`the notes of the view ${view}`, notes.path);
    stateless(`the line form of the view ${view}`, line);
    if ('title' in place) stateless(`the heading form of the view ${view}`, place.title);
    if ('under' in place && [...place.under, place.empty ?? ''].some((text) => /[\r\n]/.test(text))) {
      throw new Error(`the view ${view} has a heading path or empty line with a line break`);
    }
  }
  for (const [kind, { path }] of Object.entries(schema.notes)) stateless(`the path of the note kind ${kind}`, path);
}

// The meeting kind of the schema with its name, or undefined when it has none.
export function meetingOf(schema: Schema) {
  const found = Object.entries(schema.kinds).find(([, spec]) => spec.meeting !== undefined);
  return found && { kind: found[0], heading: found[1].heading, ...found[1].meeting! };
}

// A schema loaded from a vault: `hash` is the sha256 of schema.json, so a change of it rebuilds the index.
export type VaultRules = Schema & { hash: string };

const noSchema = (vault: string) => `no schema.json in the vault ${vault}: run cvault init --vault ${vault} --schema <file>`;

// Zod's z.record drops an own "__proto__" key without checking it; refuse it anywhere in the parsed JSON so no
// schema rule is silently ignored.
function checkProto(value: unknown, file: string) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) checkProto(item, file);
    return;
  }
  if (Object.hasOwn(value, '__proto__')) throw new Error(`${file}: forbidden key: "__proto__"`);
  for (const child of Object.values(value)) checkProto(child, file);
}

// The schema of the text of a schema.json, as the vault's schema.json or a file setup copies; `file` names it in an
// error. Throws for text that is no JSON, breaks VaultSchema or holds a regex that does not compile, for a forgettable
// folder without noSymlink or more than one, and for a schema checkSchema refuses.
export function parseSchema(text: string, file: string): VaultRules {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
  checkProto(data, file);
  const parsed = VaultSchema.safeParse(data);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`${file}: ${first ? issueText('', first) : parsed.error.message}`);
  }
  const { kinds, views, folders, files, context, properties, notes, noPersonalData } = parsed.data;
  const regex = (what: string, source: string) => {
    try {
      return new RegExp(source);
    } catch (error) {
      throw new Error(`${file}: ${what} is no valid regex: ${(error as Error).message}`);
    }
  };
  const rules = Object.entries(folders);
  const forgets = rules.filter(([, rule]) => rule.forgettable);
  const forgettable = forgets.map(([name]) => name);
  if (forgettable.length > 1) throw new Error(`${file}: more than one forgettable folder: ${forgettable.join(', ')}`);
  for (const [name, rule] of forgets) {
    // forget reads the folder's notes through a link its scan of the vault skips (people.ts).
    if (!rule.noSymlink) throw new Error(`${file}: the forgettable folder ${name} needs noSymlink`);
  }
  const linked = rules.filter(([, rule]) => rule.noSymlink).map(([name]) => name);
  for (const [kind, spec] of Object.entries(kinds)) {
    if ('meeting' in spec) continue;
    for (const field of spec.required.flat()) {
      if (!Object.hasOwn(spec.fields, field)) throw new Error(`${file}: kinds.${kind}.required names ${field}, which is none of its fields`);
    }
  }
  for (const [kind, spec] of Object.entries(notes)) {
    for (const key of [...(spec.required ?? []), ...Object.keys(spec.values ?? {})]) {
      if (!Object.hasOwn(properties, key)) throw new Error(`${file}: notes.${kind} names the property ${key}, which properties lacks`);
    }
  }
  const schema: VaultRules = {
    folders: Object.keys(folders),
    files,
    context,
    properties,
    notes: Object.fromEntries(Object.entries(notes).map(([kind, spec]) => [kind, {
      path: regex(`notes.${kind}.path`, spec.path), required: spec.required ?? [], values: spec.values ?? {},
      ...(spec.staleDays !== undefined && { staleDays: spec.staleDays }), linked: spec.linked ?? false,
    }])),
    kinds: Object.fromEntries(Object.entries(kinds).map(([kind, spec]) => [kind, 'meeting' in spec ? {
      ...spec,
      meeting: {
        ...spec.meeting, title: regex(`kinds.${kind}.meeting.title`, spec.meeting.title),
        read: regex(`kinds.${kind}.meeting.read`, spec.meeting.read),
      },
    } : spec])),
    views: Object.fromEntries(Object.entries(views).map(([view, spec]) => [view, {
      ...spec, notes: { ...spec.notes, path: regex(`views.${view}.notes.path`, spec.notes.path) }, line: regex(`views.${view}.line`, spec.line),
      place: 'title' in spec.place ? { ...spec.place, title: regex(`views.${view}.place.title`, spec.place.title) } : spec.place,
    }])),
    // A folder behind a symbolic link, by its name in any case or Unicode normalization, as macOS finds it.
    guard: (root) => {
      const fold = (s: string) => s.normalize('NFC').toLowerCase();
      for (const name of readdirSync(root)) {
        const folder = linked.find((each) => fold(each) === fold(name));
        if (folder !== undefined && lstatSync(join(root, name)).isSymbolicLink()) {
          throw new Error(`the ${folder} folder ${name}/ of the vault is a symbolic link: make it a folder`);
        }
      }
    },
    refused: rules.filter(([, rule]) => rule.refuse).map(([name]) => name),
    ...(forgettable.length > 0 && { forgettable: forgettable[0] }),
    ...(noPersonalData && { noPersonalData }),
    hash: createHash('sha256').update(text).digest('hex'),
  };
  try {
    checkSchema(schema);
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
  return schema;
}

// The schema of the vault's schema.json, read from the vault's real path: a regular file, no symbolic link. Throws for a
// missing file or vault, with how to create it, and for one parseSchema refuses; another error, such as the macOS
// privacy block, keeps its own text.
export function loadSchema(vault: string) {
  const file = join(vault, 'schema.json');
  let fd;
  try {
    fd = openSync(join(realpathSync(vault), 'schema.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error(noSchema(vault));
    if (code === 'ELOOP') throw new Error(`${file} is a symbolic link: make it a file`);
    throw error;
  }
  let text;
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${file} is not a regular file`);
    text = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  return parseSchema(text, file);
}

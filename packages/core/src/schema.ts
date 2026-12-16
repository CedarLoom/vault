// The schema of a vault the write gateway and records read: its record kinds, its views and the guard of its batches.
// The gateway names no kind, view or folder of its own; the caller passes the schema, such as second-brain's (kinds.ts).

// How the text of a record's list line reads: with a checkbox such as `- [ ]`, after a YYYY-MM-DD date, after an
// optional date, or as fields only with no text beside them.
export type LineForm = 'checkbox' | 'dated' | 'optionally dated' | 'fields';
// The one kind whose record is a heading of `level` below its level-2 heading, with list lines under it, in a note of
// `folder` named by its date, <folder>/<YYYY-MM-DD>.md, whose date it takes. `title` is the form of the heading's text
// as a write gives it and `form` that form as an error names it; `read` reads the text into its time, title and block id.
export type Meeting = { level: number; folder: string; title: RegExp; form: string; read: RegExp };
// A record kind: the block id prefix of its lines and the level-2 heading they go under, with its line form or, for
// the meeting kind, its meeting.
export type KindSpec = { prefix: string; heading: string } & ({ form: LineForm; meeting?: undefined } | { meeting: Meeting; form?: undefined });
// A view: lines without block ids under its heading, in the notes whose path `notes.path` matches, its first group a
// valid YYYY-MM-DD date when `notes.date`; `notes.label` names those notes in an error. Each line has the form `line`.
// It goes at the note's end as a new section of its heading, or under the heading path `under`, with `empty` as the
// line that starts the section when no line comes, and at most `max.lines` list lines unless the user grew it.
export type ViewSpec = {
  notes: { path: RegExp; date?: boolean; label: string };
  line: RegExp;
  place: { at: 'end' } | { under: string[]; empty?: string; max?: { lines: number; why: string } };
};
// `listFields` are the fields a record reads as a list also with one value. `guard`, given the vault's real path,
// throws to refuse a batch: it runs before the screen and again under the vault lock.
export type Schema = {
  kinds: Readonly<Record<string, KindSpec>>;
  views: Readonly<Record<string, ViewSpec>>;
  listFields: readonly string[];
  guard: (root: string) => void;
};

// A text the gateway writes as one line or heading: not empty, without a line break, not starting with `#`.
const oneLine = (text: string) => text !== '' && !/[\r\n]/.test(text) && !text.startsWith('#');
// A regex with the g or y flag keeps its lastIndex between tests, so one line's test would change the next one's.
function stateless(what: string, regex: RegExp) {
  if (regex.global || regex.sticky) throw new Error(`${what} is a regex with the g or y flag: ${regex}`);
}

// Throws for a schema whose kinds and views the gateway could not tell apart or place: two kinds of one prefix or
// heading, more than one meeting kind, a prefix that is not one lowercase ASCII letter, a kind heading or view name
// that is empty, holds a line break or starts with `#`, a meeting level outside 3 to 6, a meeting folder that is empty
// or holds a slash or line break, a view's heading path or empty line with a line break, or a regex with the g or y
// flag. The gateway and records check the schema on each call.
export function checkSchema(schema: Schema) {
  const prefixes = new Map<string, string>();
  const headings = new Map<string, string>();
  let meeting: string | undefined;
  for (const [kind, { prefix, heading, meeting: isMeeting }] of Object.entries(schema.kinds)) {
    if (!/^[a-z]$/.test(prefix)) throw new Error(`the kind ${kind} has a prefix that is not one lowercase letter a-z: ${JSON.stringify(prefix)}`);
    if (!oneLine(heading)) {
      throw new Error(`the kind ${kind} has a heading that is empty, holds a line break or starts with #: ${JSON.stringify(heading)}`);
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
    if ('under' in place && [...place.under, place.empty ?? ''].some((text) => /[\r\n]/.test(text))) {
      throw new Error(`the view ${view} has a heading path or empty line with a line break`);
    }
  }
}

// The meeting kind of the schema with its name, or undefined when it has none.
export function meetingOf(schema: Schema) {
  const found = Object.entries(schema.kinds).find(([, spec]) => spec.meeting !== undefined);
  return found && { kind: found[0], heading: found[1].heading, ...found[1].meeting! };
}

// The full rebuild of the index from a vault, by docs/architecture/data-model.md. It reads the vault and writes only
// index.sqlite (with its -wal and -shm files) in the config folder.
import { createHash } from 'node:crypto';
import {
  chmodSync, closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { type Line, type Note, parse, parseLine } from '@second-brain/core';
import { SCHEMA, SCHEMA_VERSION, TABLES } from './schema.ts';

type Fields = Record<string, string[]>;
type NoteRow = {
  path: string; kind: string; name: string; front: Record<string, unknown>; lines: string[]; mtime: number; hash: string;
};
type ItemRow = {
  id: string; kind: string; note: string; heading: string; line: number; text: string; state: string | null;
  occurred_on: string | null; recorded_at: string | null; fields: Fields; source: string | null; author: string | null;
};

// The kind of a note by its top folder. A project folder, projects/<name>/, holds its project note <name>.md; its
// other notes, such as designs, are plain notes.
const noteKinds = new Map([
  ['people', 'person'], ['orgs', 'organization'], ['research', 'research'],
  ['daily', 'daily'], ['poc', 'poc'], ['career', 'career'], ['views', 'view'],
]);
const rootKinds = new Map([['goals.md', 'goals'], ['rules.md', 'rules']]);
// The `##` headings whose list lines are records, by record kind.
const itemKinds = new Map([
  ['Tasks', 'task'], ['Commitments', 'commitment'], ['Decisions', 'decision'], ['Log', 'log'], ['Wins', 'achievement'],
  ['Claims', 'claim'],
]);
const states = new Map([[' ', 'open'], ['/', 'doing'], ['x', 'done'], ['X', 'done'], ['-', 'cancelled']]);
// The fields a line may repeat: the index stores them as a JSON array, also with one value.
const listFields = new Set(['criterion', 'seen']);
// `### HH:MM title`, with an optional block id, under `## Meetings`.
const meetingTitle = /^(\d{2}:\d{2} .*?)(?: \^([A-Za-z0-9-]+))?$/;
const isoDate = /\d{4}-\d{2}-\d{2}/;
const leadingDate = /^(\d{4}-\d{2}-\d{2})(?!\d)/;
const wikilink = /\[\[([^[\]]+)\]\]/g;
const dailyRow = /^(\d{4}-\d{2}-\d{2}),(\d+),(\d+)$/;
// The fields a tick or cancel in the Tasks plugin's Dataview format adds to a line.
const tickFields = /\[(?:completion|cancelled)::[^\]]*\]/g;
// One of those fields with its leading blanks.
const tickField = /^[ \t]+\[(?:completion|cancelled)::[^\]]*\]$/;
// A code fence marker, by the rules of `parse` in packages/core.
const fenceMarker = /^ {0,3}(`{3,}|~{3,})/;

const sha = (algorithm: string, data: string | Buffer) => createHash(algorithm).update(data).digest('hex');
const strings = (value: unknown) =>
  (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');
const text = (value: unknown) => (typeof value === 'string' ? value : null);
const realDate = (date: string) => !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
  new Date(`${date}T00:00:00Z`).toISOString().startsWith(date);

// The vault's Markdown files by vault-relative path, in code unit order. Raw material in inbox/ and archive/, hidden
// files and folders such as .git and .obsidian, and symbolic links are no notes: a rebuild reads no file outside the vault.
function notePaths(vault: string, dir = ''): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(join(vault, dir), { withFileTypes: true })) {
    const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && !(dir === '' && (entry.name === 'inbox' || entry.name === 'archive'))) {
      paths.push(...notePaths(vault, path));
    } else if (entry.isFile() && entry.name.endsWith('.md')) paths.push(path);
  }
  return paths.sort();
}

function noteKind(path: string) {
  const parts = path.slice(0, -'.md'.length).split('/');
  if (parts[0] === 'projects' && (parts.length === 2 || (parts.length === 3 && parts[1] === parts[2]))) return 'project';
  return (parts.length === 1 ? rootKinds.get(path) : noteKinds.get(parts[0])) ?? 'note';
}

// The lines outside code fences: a list line or link in a fence is an example, not a record. A fence never spans a
// heading, as `parse` reads no heading inside one.
function unfenced(lines: string[]) {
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

// A list line under a record heading, or a meeting heading, before its id is known.
type Raw = Omit<ItemRow, 'id'> & { block?: string; normalized: string };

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
// where parseLine finds no source: the record as read with the tick fields before the source, so the tick keeps the
// line's source, author and fields.
function withSource(record: Line): Line {
  const at = record.source === undefined ? ticksStart(record.text) : record.text.length;
  const inner = at < record.text.length ? parseLine(`- [ ] ${record.text.slice(0, at)}`) : undefined;
  if (inner?.source === undefined) return record;
  const moved = parseLine(`- [ ] ${inner.text}${record.text.slice(at)} (source: ${inner.source})` +
    `${inner.stamps ?? ''}${record.stamps ?? ''}`);
  if (moved?.source === undefined) return record;
  return { ...record, text: moved.text, source: moved.source, fields: moved.fields, author: moved.author };
}

function listItem(path: string, kind: string, heading: string, line: number, record: Line): Raw {
  const { fields, source } = record;
  const state = record.checkbox === undefined ? fields.status?.at(-1) ?? null : states.get(record.checkbox) ?? null;
  return {
    kind, note: path, heading, line, text: record.text.trim(), state,
    occurred_on: leadingDate.exec(record.text)?.[1] ?? fields.due?.[0] ?? fields.completion?.[0] ?? null,
    recorded_at: source?.match(isoDate)?.[0] ?? null,
    fields, source: source ?? null, author: record.author, block: record.id,
    // Without the fields of a tick, which in the Dataview format stand in the text.
    normalized: `${record.text}${source === undefined ? '' : ` (source: ${source})`}`.replace(tickFields, '')
      .replace(/\s+/g, ' ').trim(),
  };
}

// The records of a note in line order: the list lines without indent under a record heading and the meeting headings.
function items(path: string, note: Note): Raw[] {
  const raws: Raw[] = [];
  const day = path.startsWith('daily/') ? leadingDate.exec(path.slice('daily/'.length))?.[1] ?? null : null;
  let line = (note.front?.lines.length ?? 0) + note.lines.length;
  let meetings = false;
  for (const section of note.sections) {
    const at = ++line;
    line += section.lines.length;
    if (section.level <= 2) meetings = section.level === 2 && section.title === 'Meetings';
    const meeting = day !== null && meetings && section.level === 3 ? meetingTitle.exec(section.title) : null;
    if (meeting) {
      raws.push({
        kind: 'meeting', note: path, heading: 'Meetings', line: at, text: meeting[1], state: null, occurred_on: day,
        recorded_at: null, fields: Object.create(null), source: null, author: null, block: meeting[2],
        normalized: meeting[1].replace(/\s+/g, ' ').trim(),
      });
      continue;
    }
    const kind = section.level === 2 ? itemKinds.get(section.title) : undefined;
    if (kind === undefined) continue;
    unfenced(section.lines).forEach((text, i) => {
      const record = text === undefined ? undefined : parseLine(text);
      if (record !== undefined && record.indent === '') {
        raws.push(listItem(path, kind, section.title, at + 1 + i, withSource(record)));
      }
    });
  }
  return raws;
}

// The provisional id of a line without a block id: n counts the earlier records of the note with the same normalized
// text, so twins get distinct ids and keep them while their order holds.
const provisional = (note: string, normalized: string, n: number) => `h:${sha('sha1', `${note}\0${normalized}\0${n}`)}`;

function readVault(vault: string) {
  const notes: NoteRow[] = [];
  const rows: ItemRow[] = [];
  // A block id copied into a second line keeps the first line in path order; the copy gets a provisional id.
  const taken = new Set<string>();
  for (const path of notePaths(vault)) {
    const file = join(vault, path);
    const bytes = readFileSync(file);
    // A byte order mark counts only at the start of the file, so a later line that starts with one opens no fence.
    const source = bytes.toString('utf8').replace(/^\uFEFF/, '');
    const parsed = parse(source);
    const front = parsed.front && 'data' in parsed.front ? parsed.front.data : {};
    const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    notes.push({
      path, kind: noteKind(path), name: path.slice(path.lastIndexOf('/') + 1, -'.md'.length), front,
      lines: lines.slice(parsed.front?.lines.length ?? 0), mtime: Math.trunc(statSync(file).mtimeMs),
      hash: sha('sha256', bytes),
    });
    const seen = new Map<string, number>();
    for (const { block, normalized, ...row } of items(path, parsed)) {
      const n = seen.get(normalized) ?? 0;
      seen.set(normalized, n + 1);
      const id = block !== undefined && !taken.has(block) ? block : provisional(path, normalized, n);
      taken.add(id);
      rows.push({ id, ...row });
    }
  }
  return { notes, rows };
}

// A note path for a link target, a name or an alias, compared without case as Obsidian does; undefined when no note
// matches. A path wins over a name and a name over an alias; among equals the first note in path order.
function resolver(notes: NoteRow[]) {
  const maps = [new Map<string, string>(), new Map<string, string>(), new Map<string, string>()];
  for (const note of notes) {
    const keys = [[note.path.slice(0, -'.md'.length)], [note.name], strings(note.front.aliases)];
    keys.forEach((list, i) => list.forEach((key) => maps[i].has(key.toLowerCase()) || maps[i].set(key.toLowerCase(), note.path)));
  }
  return (target: string) => {
    const key = target.trim().replace(/\.md$/i, '').toLowerCase();
    return maps[0].get(key) ?? maps[1].get(key) ?? maps[2].get(key);
  };
}

// The links of docs/architecture/data-model.md §3. A target that matches no note stays as written: a person, org or
// criterion without a note is a name. A block reference, `[[note#^id]]`, points at the id; a claim's `src` at
// `<note>#<source id>`.
function links(notes: NoteRow[], rows: ItemRow[]) {
  const resolve = resolver(notes);
  const kinds = new Map(notes.map((note) => [note.path, note.kind]));
  const out: [string, string, string][] = [];
  const node = (value: string) => {
    const link = /^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/.exec(value.trim());
    const name = link ? link[1].trim() : value.trim();
    return resolve(name) ?? name;
  };
  const wikilinks = (src: string, from: string, text: string) => {
    for (const [, inner] of text.matchAll(wikilink)) {
      const [file, sub] = inner.split('|')[0].split('#');
      const dst = sub?.startsWith('^') ? sub.slice(1) : file.trim() === '' ? from : node(file);
      out.push([src, dst, 'links_to']);
      if (src !== from && kinds.get(dst) === 'person') out.push([src, dst, 'involves']);
    }
  };
  for (const note of notes) {
    const { path, front } = note;
    for (const person of strings(front.people)) out.push([path, node(person), 'involves']);
    const org = text(front.org);
    if (org !== null && note.kind === 'person') out.push([path, node(org), 'member_of']);
    if (org !== null && note.kind === 'project') out.push([path, node(org), 'for_org']);
    for (const goal of strings(front.goals)) out.push([path, goal, 'advances']);
    for (const target of strings(front.merged_into)) out.push([path, node(target), 'merged_into']);
    wikilinks(path, path, unfenced(note.lines).join(''));
  }
  for (const row of rows) {
    const { id, fields } = row;
    out.push([id, row.note, 'belongs_to']);
    wikilinks(id, row.note, row.text);
    for (const key of ['owe', 'wait', 'seen']) for (const person of fields[key] ?? []) out.push([id, node(person), 'involves']);
    for (const criterion of fields.criterion ?? []) out.push([id, criterion, 'evidences']);
    for (const goal of fields.goal ?? []) out.push([id, goal, 'advances']);
    for (const decision of fields.supersedes ?? []) out.push([id, decision, 'supersedes']);
    for (const src of fields.src ?? []) out.push([id, `${row.note}#${src}`, 'cites']);
    if (row.source !== null) out.push([id, row.source, 'derived_from']);
  }
  return out;
}

// The validity of docs/architecture/data-model.md §5: a task or commitment from its created date to its completion or
// cancellation, a decision from its date until the date of the first decision that supersedes it.
function validity(rows: ItemRow[]) {
  const supersededOn = new Map<string, string>();
  for (const row of rows) {
    const date = row.occurred_on ?? row.recorded_at;
    for (const target of row.fields.supersedes ?? []) {
      const known = supersededOn.get(target);
      if (date !== null && (known === undefined || date < known)) supersededOn.set(target, date);
    }
  }
  return (row: ItemRow): [string | null, string | null] => {
    if (row.kind === 'task' || row.kind === 'commitment') {
      return [row.fields.created?.[0] ?? row.recorded_at, row.fields.completion?.[0] ?? row.fields.cancelled?.[0] ?? null];
    }
    if (row.kind === 'decision') return [row.occurred_on ?? row.recorded_at, supersededOn.get(row.id) ?? null];
    return [null, null];
  };
}

function fieldsJson(fields: Fields) {
  // No prototype: a field named `__proto__` is a key like any other.
  const out: Record<string, string | string[]> = Object.create(null);
  for (const [key, values] of Object.entries(fields)) out[key] = listFields.has(key) || values.length > 1 ? values : values[0];
  return JSON.stringify(out);
}

// The rows of tasks.csv in the config folder, in the form the dashboard writes: date, open tasks, done tasks. A row in
// another form is left out; of two rows of one date the later one counts.
function dailyCounts(home: string) {
  const file = join(home, 'tasks.csv');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line) => {
    const row = dailyRow.exec(line);
    return row && realDate(row[1]) ? [[row[1], Number(row[2]), Number(row[3])] as const] : [];
  });
}

// Empties the index in `home`/index.sqlite and fills it from the vault in one transaction, so a reader sees the old or
// the new index and never a part.
export function rebuild(vault: string, home: string) {
  // The native real paths, in the case stored on disk, so ~/Brain on a case-insensitive volume is still the vault ~/brain.
  const up = relative(realpathSync.native(vault), realpathSync.native(home));
  if (up.split(sep)[0] !== '..' && !isAbsolute(up)) {
    throw new Error(`the config folder ${home} lies in the vault; the index is written outside the vault only`);
  }
  const { notes, rows } = readVault(vault);
  const counts = dailyCounts(home);
  const file = join(home, 'index.sqlite');
  // A symbolic link there could point into the vault, and SQLite and chmod follow it.
  for (const path of [file, `${file}-wal`, `${file}-shm`]) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`${path} is a symbolic link; the index is written to regular files outside the vault only`);
    }
  }
  // The index holds the text of the user's notes: only its owner reads it. SQLite gives its -wal and -shm files the
  // mode of the database file.
  closeSync(openSync(file, 'a', 0o600));
  chmodSync(file, 0o600);
  // A reader or another rebuild may hold the lock for a moment.
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const table of TABLES) db.exec(`DELETE FROM ${table}`);
      const statements = new Map<string, StatementSync>();
      const insert = (table: string, values: SQLInputValue[], verb = 'INSERT') => {
        const sql = `${verb} INTO ${table} VALUES (${values.map(() => '?').join(', ')})`;
        if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
        statements.get(sql)!.run(...values);
      };
      for (const note of notes) {
        const { front } = note;
        insert('notes', [note.path, note.kind, note.name, text(front.status), text(front.org), text(front.date),
          JSON.stringify(front), note.mtime, note.hash]);
        for (const alias of strings(front.aliases)) insert('aliases', [alias, note.path], 'INSERT OR IGNORE');
      }
      const valid = validity(rows);
      for (const row of rows) {
        const [from, to] = valid(row);
        insert('items', [row.id, row.kind, row.note, row.heading, row.line, row.text, row.state, row.occurred_on,
          row.fields.due?.[0] ?? null, row.fields.completion?.[0] ?? null, row.recorded_at, from, to,
          fieldsJson(row.fields), row.source, row.author]);
        insert('fts', [row.id, row.kind, row.note, row.text]);
      }
      for (const link of links(notes, rows)) insert('links', link, 'INSERT OR IGNORE');
      for (const count of counts) insert('daily_counts', [...count], 'INSERT OR REPLACE');
      insert('meta', ['schema_version', SCHEMA_VERSION]);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

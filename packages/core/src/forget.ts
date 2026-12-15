// `sb forget`: forgets a person of a people/ note, by templates/crm.md "Forget <person>" and the owner's rules of
// CedarLoom/second-brain#178. The plan reads the vault and names each change: the person note is deleted; each row that
// names the person by its note name, an alias or a link is deleted, a heading or list row naming no one else with the
// rows under it; a row that also names another person takes the text the caller gives for it, or an explicit delete;
// the person's entry of a `people:` front matter list goes; and today's daily note gets one line with the counts.
// Rows that name the person only by the first name, or by a name another person note shares, are unsure and kept,
// unless `firstName` takes them too. rules.md, inbox/, archive/ and other files are listed and kept. The
// preview issues a token bound to every note's bytes and text after; the forget takes it once, through the gateway.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { frontMatter } from './front.ts';
import { ConflictError, forget as forgetBatch, type ForgetNote, type Options, read, type Snapshot } from './gateway.ts';
import { fieldSpans, parseLine } from './line.ts';
import { rows } from './note.ts';
import { ShapeError, tokensOutside } from './ops.ts';
import { notePaths } from './paths.ts';
import { decode, key, labels, personNotes, policy, words } from './people.ts';
import { bindOf, dropGrants, grantOf, issue, redeem, TokenError } from './token.ts';
import { isDate } from './values.ts';

// A row the caller gives a new text for, or null to delete it, by its note and 1-based line number in the preview.
export type ForgetEdit = { note: string; line: number; text: string | null };
export type ForgetInput = { person: string; date: string; firstName?: boolean; edits?: ForgetEdit[] };
// A row of a note: its path, 1-based line number and text without its line ending.
export type Row = { note: string; line: number; text: string };
// What a forget changes and keeps. `delete` holds each row it deletes, `taken` when a heading or list row above takes
// it and `others` when it names another person; `edit` each row it rewrites; `needs` the rows that name another person
// and still need a text or an explicit delete, which hold the token back; `front` the front matter rows it removes.
export type ForgetPreview = {
  person: string; names: string[];
  delete: (Row & { taken: boolean; others: boolean })[];
  edit: { note: string; line: number; before: string; after: string }[];
  needs: Row[];
  front: Row[];
  daily: { note: string; line: string; create: boolean };
  counts: { notes: number; mentions: number };
  kept: { unsure: Row[]; rules: Row[]; front: Row[]; files: string[] };
  stays: string[];
};

// What the forget leaves outside the notes; the preview names it.
const stays = [
  'git history keeps the deleted text',
  'dashboard.html in the config folder until sb dashboard runs again',
  'daily-plan.json in the config folder until the next daily run',
  'index.sqlite in the config folder until its next sync, and its freed pages until SQLite reuses them',
];

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const content = (line: string) => line.replace(/\r?\n$/, '');
const eolOf = (line: string) => /\r?\n$/.exec(line)?.[0] ?? '';
const indentOf = (text: string) => /^[ \t]*/.exec(text)![0].replace(/\t/g, '    ').length;
const listRow = /^\u{FEFF}?[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/u;
const fenceRow = /^ {0,3}(?:`{3,}|~{3,})/;
const headingRow = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const ruleRow = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const setextRow = /^ {0,3}(?:=+|-+)[ \t]*$/;
const quotes = (text: string) => /^[ \t]*(?:>[ \t]?)*/.exec(text)![0].replace(/[ \t]/g, '');
const idOf = (text: string) => / \^([A-Za-z0-9-]+)[ \t]*$/.exec(text)?.[1];

// The matchers of the person: certain by a name or alias no other person note has, unsure by the first name or a
// shared name, which `firstName` makes certain too, and the names of the other persons. Each tests a text as the people policy compares names: percent
// escapes decoded, in NFC, as whole words in any case.
function matchers(root: string, person: string, firstName: boolean) {
  const notes = personNotes(root);
  const own = notes.find((entry) => entry.path === person);
  if (!own) throw new ShapeError(`${person} is no person note of people/`);
  const others = new Set(notes.filter((entry) => entry.path !== person).flatMap((entry) => entry.names));
  const certain = own.names.filter((name) => !others.has(name));
  const parts = key(person.slice(0, -'.md'.length).split('/').at(-1)!).split(' ');
  const first = parts.length > 1 && !own.names.includes(parts[0]) ? [parts[0]] : [];
  const unsure = [...own.names.filter((name) => others.has(name)), ...first];
  const test = (names: string[]) => {
    if (names.length === 0) return () => false;
    const regex = words(names, 'iu');
    return (text: string) => regex.test(decode(text).normalize('NFC'));
  };
  const sure = test(firstName ? [...certain, ...unsure] : certain);
  const maybe = test(firstName ? [] : unsure);
  return { names: own.names, sure, maybe, other: test([...others]) };
}

// The edit of a row, checked: one row of the same block kind, naming the person by no name, alias, link or, with
// `firstName`, first name, with the old row's line ending, block id and, for a list row, its indent, marker, checkbox,
// source, Tasks fields, trailing blanks and every field that names no one, in order and no other. Throws ShapeError.
function edited(where: string, line: string, code: boolean, level: number, text: string, sure: (text: string) => boolean) {
  const old = content(line);
  const refuse = (why: string) => {
    throw new ShapeError(`the edit of ${where} ${why}`);
  };
  if (/[\r\n]/.test(text) || !text.isWellFormed()) refuse('is not one well-formed row');
  if (sure(text)) refuse('still names the person');
  const id = idOf(old);
  if (id !== undefined && idOf(text) !== id) refuse(`drops its block id ^${id}`);
  if (code) {
    if (fenceRow.test(old) || fenceRow.test(text)) refuse('opens or closes a code block');
  } else if (level > 0) {
    if (headingRow.exec(text)?.[1].length !== level) refuse(`is no heading of level ${level}`);
  } else if (listRow.test(old)) {
    const before = parseLine(line);
    const after = parseLine(`${text}${eolOf(line)}`);
    if (!before || !after) return refuse('is no list row');
    for (const part of ['indent', 'marker', 'checkbox', 'source', 'stamps', 'id', 'end'] as const) {
      if (before[part] !== after[part]) refuse(`changes its ${part}`);
    }
    const kept = fieldSpans(before.text).map((span) => before.text.slice(span.start, span.end + 1)).filter((field) => !sure(field));
    const now = fieldSpans(after.text).map((span) => after.text.slice(span.start, span.end + 1));
    if (JSON.stringify(kept) !== JSON.stringify(now)) refuse('changes a field that names no one, or adds one');
  } else if (headingRow.test(text) || listRow.test(text) || fenceRow.test(text) || ruleRow.test(text) || setextRow.test(text) ||
    quotes(text) !== quotes(old)) {
    refuse('turns a text row into another kind of row');
  }
  return `${text}${eolOf(line)}`;
}

// The rows a deleted row takes: a heading those up to the next heading of its level or higher; a list row those below
// it indented deeper, with blank rows between them, and the whole of a code block one of them opens; a fence that opens
// a code block the block; a text row the setext underline below it. So no row left changes how the note reads.
function extent(lines: string[], kinds: ReturnType<typeof rows>['kinds'], start: number, k: number) {
  const kind = kinds[k - start];
  if (kind.code) {
    if (!kind.open) return k + 1;
    let j = k + 1;
    while (j < lines.length && !(kinds[j - start] as { close?: true }).close) j++;
    return Math.min(j + 1, lines.length);
  }
  if (kind.level === 0 && !listRow.test(content(lines[k])) && k + 1 < lines.length && !kinds[k + 1 - start].code &&
    setextRow.test(content(lines[k + 1]))) return k + 2;
  if (kind.level > 0) {
    let j = k + 1;
    while (j < lines.length && (kinds[j - start].code || (kinds[j - start] as { level: number }).level === 0 ||
      (kinds[j - start] as { level: number }).level > kind.level)) j++;
    return j;
  }
  if (!listRow.test(content(lines[k]))) return k + 1;
  const base = indentOf(content(lines[k]));
  let end = k + 1;
  let open = false;
  for (let j = k + 1; j < lines.length; j++) {
    const text = content(lines[j]);
    const code = kinds[j - start].code;
    if (open && code) {
      end = j + 1;
      continue;
    }
    open = false;
    if (text.trim() === '') continue;
    if (indentOf(text) <= base) break;
    end = j + 1;
    if (code) open = true;
  }
  return end;
}

type Plan = {
  preview: ForgetPreview; notes: ForgetNote[]; texts: string[]; bind: string; root: string;
};

// The plan of the forget, read from the vault now. Throws ShapeError for a call the forget refuses, ConflictError when
// a note changed while it was read, and an error for a note it cannot read.
function plan(home: string, vault: string, input: ForgetInput): Plan {
  const { person, date, firstName = false, edits = [] } = input;
  const root = tokensOutside(home, vault);
  if (!isDate(date)) throw new ShapeError(`a forget takes a date as YYYY-MM-DD: ${date}`);
  const people = policy(home);
  if (people.roles) throw new ShapeError('forget does not apply in roles mode: no note names a person');
  if (people.consent === undefined) throw new ShapeError('forget is part of the crm pack: switch the crm pack on and run again');
  const parts = /^people\/(?:([^/]+)\/)?([^/]+)\.md$/.exec(person);
  if (!parts || (parts[1] === undefined && labels.includes(parts[2]))) throw new ShapeError(`a forget takes a person note of people/: ${person}`);
  const snapshot = read(vault, person);
  // The person note by its file: on a volume that ignores case, notePaths may list it as People/<name>.md.
  const self = statSync(join(root, person), { bigint: true });
  const isSelf = (path: string) => {
    const stat = lstatSync(join(root, path), { bigint: true });
    return stat.ino === self.ino && stat.dev === self.dev;
  };
  const { names, sure, maybe, other } = matchers(root, person, firstName);
  const byRow = new Map<string, ForgetEdit>();
  for (const edit of edits) {
    if (typeof edit?.note !== 'string' || !Number.isSafeInteger(edit.line) || (edit.text !== null && typeof edit.text !== 'string')) {
      throw new ShapeError('an edit is { "note": <path>, "line": <number>, "text": <row or null> }');
    }
    const at = `${edit.note}:${edit.line}`;
    if (byRow.has(at)) throw new ShapeError(`two edits of ${at}`);
    byRow.set(at, edit);
  }
  const used = new Set<string>();
  const preview: ForgetPreview = {
    person, names, delete: [], edit: [], needs: [], front: [],
    daily: { note: `daily/${date}.md`, line: '', create: false }, counts: { notes: 1, mentions: 0 },
    kept: { unsure: [], rules: [], front: [], files: [] }, stays,
  };
  const changed: ForgetNote[] = [];
  const texts: string[] = [];
  let daily: { snapshot: Snapshot; text: string; mentions: number } | undefined;
  for (const note of notePaths(root)) {
    if (isSelf(note)) continue;
    let text;
    try {
      text = decoder.decode(readFileSync(join(root, note)));
    } catch (error) {
      throw new Error(`${note} cannot be read as UTF-8 text, so the forget cannot check it: ${(error as Error).message}`);
    }
    const lines = text.split(/(?<=\n)/).filter((line) => line !== '');
    if (note === 'rules.md') {
      lines.forEach((line, k) => {
        if (sure(content(line)) || maybe(content(line))) preview.kept.rules.push({ note, line: k + 1, text: content(line) });
      });
      continue;
    }
    // The front matter as front.ts reads it, and where the body starts.
    const fm = frontMatter(lines.map(content));
    if (fm && !fm.ok) {
      if (lines.some((line) => sure(content(line)))) throw new Error(`${note} has front matter that cannot be read, so the forget cannot check it: fix it in the note`);
    }
    const start = fm && fm.ok ? fm.end + 1 : 0;
    const { kinds } = rows(lines, start);
    const out = [...lines];
    const gone = new Set<number>();
    let mentions = 0;
    // The front matter: the person's entries of a `people:` block list, or a `people:` value naming only them, go.
    if (fm && fm.ok) {
      let key: string | null = null;
      for (let k = 1; k < fm.end; k++) {
        const row = content(lines[k]);
        const kv = /^([^\s#:-][^:]*?):(?:\s+(.*))?$/.exec(row);
        if (kv) key = kv[1];
        if (!(sure(row) || maybe(row))) continue;
        const item = /^\s*-\s+/.test(row) && key === 'people';
        const scalar = kv && key === 'people' && typeof fm.keys.people === 'string';
        if (sure(row) && !other(row) && (item || scalar)) {
          gone.add(k);
          mentions++;
          preview.front.push({ note, line: k + 1, text: row });
        } else preview.kept.front.push({ note, line: k + 1, text: row });
      }
      if (gone.size > 0) {
        // Only those entries go: every other key keeps its value, and `people:` loses one item per row, or goes whole.
        const after = frontMatter(lines.map(content).filter((_, k) => !gone.has(k)));
        const rest = (keys: Record<string, unknown>) => JSON.stringify(Object.entries(keys).filter(([name]) => name !== 'people'));
        const list = fm.keys.people;
        if (!after || !after.ok || rest(after.keys) !== rest(fm.keys) || (Array.isArray(list) ?
          !Array.isArray(after.keys.people) || after.keys.people.length !== list.length - gone.size : 'people' in after.keys)) {
          throw new Error(`${note}: removing the person from its people: front matter would change other front matter; edit it by hand`);
        }
      }
    }
    let until = 0;
    for (let k = start; k < lines.length; k++) {
      const row = content(lines[k]);
      const kind = kinds[k - start];
      const at = `${note}:${k + 1}`;
      const edit = byRow.get(at);
      if (k < until) {
        if (edit) throw new ShapeError(`the edit of ${at} is for a row the forget deletes under a row above it`);
        gone.add(k);
        preview.delete.push({ note, line: k + 1, text: row, taken: true, others: other(row) });
        continue;
      }
      if (!sure(row)) {
        if (edit) throw new ShapeError(`the edit of ${at} is for a row that does not name the person surely`);
        if (maybe(row)) preview.kept.unsure.push({ note, line: k + 1, text: row });
        continue;
      }
      const others = other(row);
      if (edit) {
        used.add(at);
        mentions++;
        if (edit.text === null) {
          gone.add(k);
          preview.delete.push({ note, line: k + 1, text: row, taken: false, others });
        } else {
          out[k] = edited(at, lines[k], kind.code, kind.code ? 0 : kind.level, edit.text, sure);
          texts.push(edit.text);
          preview.edit.push({ note, line: k + 1, before: row, after: edit.text });
        }
      } else if (others) {
        preview.needs.push({ note, line: k + 1, text: row });
      } else {
        mentions++;
        gone.add(k);
        preview.delete.push({ note, line: k + 1, text: row, taken: false, others: false });
        until = extent(lines, kinds, start, k);
      }
    }
    const after = out.filter((_, k) => !gone.has(k)).join('');
    if (note === `daily/${date}.md`) {
      daily = { snapshot: read(vault, note), text: after, mentions };
      if (daily.snapshot.text !== text) throw new ConflictError(`${note} changed while it was read; preview again`);
      continue;
    }
    if (after === text) continue;
    const now = read(vault, note);
    if (now.text !== text) throw new ConflictError(`${note} changed while it was read; preview again`);
    changed.push({ note, snapshot: now, text: after, notes: 1, mentions });
  }
  for (const at of byRow.keys()) {
    if (!used.has(at) && !preview.delete.some((row) => `${row.note}:${row.line}` === at)) {
      throw new ShapeError(`the edit of ${at} is for no row the forget changes`);
    }
  }
  preview.kept.files = files(root, sure, maybe, isSelf);
  const notes = changed.length + 1 + (daily && daily.mentions > 0 ? 1 : 0);
  const mentions = changed.reduce((total, entry) => total + entry.mentions, 0) + (daily?.mentions ?? 0);
  preview.counts = { notes, mentions };
  const line = `- ${date} Forgot a person: ${notes} notes, ${mentions} mentions (source: chat)`;
  const dailyNote: ForgetNote = daily ?
    { note: `daily/${date}.md`, snapshot: daily.snapshot, text: daily.text, line, notes: daily.mentions > 0 ? 1 : 0, mentions: daily.mentions } :
    { note: `daily/${date}.md`, text: `# ${date}\n`, line, notes: 0, mentions: 0 };
  if (!daily && lstatSync(join(root, 'daily', `${date}.md`), { throwIfNoEntry: false })) {
    throw new Error(`daily/${date}.md is no note the forget can read: make it a regular file`);
  }
  preview.daily = { note: dailyNote.note, line, create: !daily };
  texts.push(line);
  const all = [...changed, dailyNote, { note: person, snapshot, text: null, notes: 1, mentions: 0 }];
  const bind = bindOf([root, date, firstName ? 'first-name' : '', ...all.flatMap((entry) => [
    entry.note, entry.snapshot ? sha256(entry.snapshot.text) : '\0new', entry.text ?? '\0gone', entry.line ?? '',
  ])]);
  return { preview, notes: all, texts, bind, root };
}

// The files whose path names the person, surely or not, the person note aside, and the files of inbox/ and archive/
// whose text does: regular files only, no link followed, no dot entry. A text is read as UTF-8 and as UTF-16LE, as a
// .msg holds it.
function files(root: string, sure: (text: string) => boolean, maybe: (text: string) => boolean, isSelf: (path: string) => boolean) {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        if (isSelf(path)) continue;
        const raw = path.startsWith('inbox/') || path.startsWith('archive/');
        const names = (text: string) => sure(text) || maybe(text);
        if (names(path)) found.push(path);
        else if (raw) {
          const bytes = readFileSync(join(root, path));
          if (names(bytes.toString('utf8')) || names(bytes.toString('utf16le'))) found.push(path);
        }
      }
    }
  };
  walk('');
  return found.sort();
}

// `sb forget <person>` without a token: the preview of the forget (plan), and, when no row still needs a text, a token
// for it after a dry run of its batch, so the screen and the gateway's checks run first. Earlier unused forget tokens go.
export async function previewForget(home: string, vault: string, input: ForgetInput, options: Options) {
  const { preview, notes, texts, bind } = plan(home, vault, input);
  if (preview.needs.length > 0) return { ...preview, token: undefined };
  await forgetBatch(home, vault, { notes, texts }, { ...options, dryRun: true });
  dropGrants(home, 'forget');
  return { ...preview, token: issue(home, { op: 'forget', id: 'person', date: input.date, bind }) };
}

// `sb forget <person> --token <token>`: forgets the person as the token's preview showed it, with the same input. The
// plan is read again under the vault lock and must bind as the preview did; else TokenError, and nothing is written.
// Returns the counts and the daily line. A preview drops the earlier forget tokens, so none is left unused.
export async function forgetPerson(home: string, vault: string, input: ForgetInput, token: string, options: Options) {
  const grant = grantOf(home, token);
  const matches = (bind: string) => grant.op === 'forget' && grant.id === 'person' && grant.date === input.date && grant.bind === bind;
  const first = plan(home, vault, input);
  if (first.preview.needs.length > 0 || !matches(first.bind)) throw new TokenError('refused: the token is for another forget, or the vault changed after its preview; preview it again');
  const added = await forgetBatch(home, vault, {
    notes: first.notes, texts: first.texts,
    guard: {
      check: () => {
        grantOf(home, token);
        if (!matches(plan(home, vault, input).bind)) throw new TokenError('refused: the vault changed after the preview; preview it again');
      },
      redeem: () => redeem(home, token),
    },
  }, options);
  return { ...first.preview.counts, daily: { note: first.preview.daily.note, ...added[0] } };
}

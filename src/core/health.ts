// The vault's hygiene check: finds decay in the vault without a model and changes nothing (check); `cvault check` reports
// its findings. The daily run (daily.ts) runs it, moves each inbox file a note already names as its source to the
// archive, the one change it makes, and writes `### Health` (healthStep). The note kinds, front matter types and record
// kinds it checks come from the vault's schema.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, type Stats, statSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { commitMoves, heldBack, moveFile, type Options } from './gateway.ts';
import { lastCommitted, uncommitted } from './git.ts';
import { keepsNoPersonalData, noteKindOf, type NoteKind, type Schema } from './schema.ts';
import { contacts, masked, secrets } from './screen.ts';
import { inboxFiles, localDate } from './inbox.ts';
import { type FrontMatter, parse } from './note.ts';
import { recordIssues, records, unfenced } from './records.ts';
import { bare, levels } from './sections.ts';
import { DUE, isDate } from './values.ts';

// Front matter that YAML read.
type FrontMatterData = Extract<FrontMatter, { data: unknown }>;

const THRESHOLDS = { inboxDays: 7, undatedTaskDays: 90, overdueTaskDays: 30, noteLines: 1000 };
const CHECKS = [
  'inbox-processed', 'inbox-old', 'conflict-copy', 'front-matter-broken', 'front-matter-missing', 'front-matter-value', 'record',
  'duplicate', 'alias-twice', 'task-undated', 'task-overdue', 'task-twice', 'note-long', 'link-broken', 'note-orphan',
];
// The checks of a vault that keeps no personal data, in place of person-unknown.
const PERSONAL = ['person-note', 'contact-detail'];
// The files the daily run reads in inbox/ and its folders; other dot files (.DS_Store) are not the user's.
export const INGEST = /\.(eml|msg|txt|md|json)$/i;
// The marker a sync tool puts before the extension of a conflict copy: Syncthing's `.sync-conflict-<date>-<time>-<device>`,
// and ` (<user>'s conflicted copy <date>)` of Dropbox and Nextcloud and ` (Conflicted copy <device> <time>)` of Obsidian
// Sync, whose device name may hold one pair of parentheses, each with a counter such as ` (1)` after it. Without it, the
// name is the note the copy belongs to.
export const CONFLICT = /(\.sync-conflict-[^./]*| \((?:[^()/]|\([^()/]*\))*conflicted copy(?:[^()/]|\([^()/]*\))*\)(?: \(\d+\))?)(?=\.[^./]*$|$)/i;

// A finding; `fix: 'auto'` marks a processed inbox file, which healthStep moves to the archive.
export type Finding = { id: string; check: string; path: string; detail: string; fix?: 'auto' };
export type Report = {
  date: string; notes: number; inbox: number; counts: Record<string, number>; unreadable: string[]; notChecked: string[];
  findings: Finding[];
};
// A note: its path, top folder, name, text, rows, front matter (none without one) and the time it last changed.
type Note = { path: string; folder: string; name: string; text: string; rows: string[]; fm: FrontMatter | undefined; mtime: number };

const errorText = (error: unknown) => (error as NodeJS.ErrnoException).code ?? (error as Error).message;
const findingId = (check: string, path: string, detail: string) => `H-${createHash('sha256').update(`${check}\0${path}\0${detail}`).digest('hex').slice(0, 8)}`;
// The days are capped at 100,000 (about 270 years), so a huge threshold means never instead of an invalid date.
const minus = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - Math.min(days, 1e5) * 864e5).toISOString().slice(0, 10);
// Letters and digits of any script, lowercase and without accents; a name of none of them matches nothing.
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// A person or note as written in a field: [[name|shown]] or a plain name.
const target = (s: string) => s.trim().replace(/^\[\[([^\]|#]*)[^\]]*\]\]$/, '$1').trim();

const keysOf = (n: Note) => (n.fm && 'data' in n.fm ? n.fm.data : undefined);
// A note a merge folded into another: left out of the checks that would report it again.
const merged = (n: Note) => keysOf(n)?.merged_into != null;
// A front matter value as a list of texts: a list, one text, or none.
const asList = (v: unknown): string[] => (Array.isArray(v) ? v : v == null ? [] : [v]).filter((x) => typeof x === 'string' || typeof x === 'number').map(String);

// Whether a front matter value fits its property type, as Obsidian reads it; an empty value fits every type.
const DATETIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?$/;
const scalar = (v: unknown) => typeof v === 'string' || typeof v === 'number';
function fits(type: string, v: unknown) {
  if (v === null) return true;
  if (type === 'text') return scalar(v);
  if (type === 'list') return Array.isArray(v) && v.every(scalar);
  if (type === 'number') return typeof v === 'number';
  if (type === 'checkbox') return typeof v === 'boolean';
  if (type === 'date') return isDate(v);
  return typeof v === 'string' && isDate(DATETIME.exec(v)?.[1]);
}

// Any `{{...}}`, such as `{{title}}`, `{{date}}` or `{{date:YYYY-MM-DD}}`, is a template variable the Templates core
// plugin (https://obsidian.md/help/plugins/templates) or another plugin, such as Daily notes, fills in: a target holding
// one that no file resolves is no broken link yet. A `#` or `|` inside a variable, as in `{{date:YYYY#MM}}`, cuts the
// target before its `}}`, so a `{{` still open at the target's end counts too.
const PLACEHOLDER = /\{\{[^{}]*(?:\}\}|$)/;

// The link targets of a note's rows outside fenced and inline code, as Obsidian reads `[[target]]`, `[[target|shown]]`,
// `[[target#heading]]`, `[[target#^block]]` and `![[file]]` (https://obsidian.md/help/links): each without its heading,
// block or display part, and without the backslash that escapes `|` in a table cell. A link to a heading of the same
// note, `[[#heading]]`, has none. Comments, `%%...%%` and `<!--...-->` (https://obsidian.md/help/syntax#Comments),
// also over several lines, hold none; an opener never closed is plain text. In front matter only a text value holds
// links, such as `project: "[[shop]]"`, as Obsidian reads properties; an unquoted [[link]] is a front-matter-value
// finding instead.
function linkTargets(n: Note) {
  const targets = new Set<string>();
  const add = (text: string) => {
    for (const m of uncommented(text.replace(/`[^`\n]*`/g, '')).matchAll(/!?\[\[([^\]|#]*)[^\]]*\]\]/g)) {
      const target = (m[1] ?? '').replace(/\\$/, '').trim();
      if (target !== '') targets.add(target);
    }
  };
  const texts = (value: unknown): string[] => (typeof value === 'string' ? [value] :
    Array.isArray(value) ? value.flatMap(texts) : value !== null && typeof value === 'object' ? Object.values(value).flatMap(texts) : []);
  texts(keysOf(n)).forEach(add);
  add(unfenced(n.rows.slice(n.fm?.lines.length ?? 0)).map((row) => row ?? '').join('\n'));
  return [...targets];
}

// The text without its closed comments, each from its opener to the first closer after it.
function uncommented(text: string) {
  let out = '';
  let at = 0;
  for (;;) {
    const opens = [['%%', '%%'], ['<!--', '-->']].map(([open, close]) => {
      const start = text.indexOf(open as string, at);
      return { start, end: start < 0 ? -1 : text.indexOf(close as string, start + (open as string).length), close: close as string };
    }).filter((o) => o.start >= 0 && o.end >= 0).sort((a, b) => a.start - b.start);
    const first = opens[0];
    if (first === undefined) return out + text.slice(at);
    out += text.slice(at, first.start);
    at = first.end + first.close.length;
  }
}

// An empty value, as Obsidian shows a property with none, is missing too.
export const emptyValue = (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0);

// The front matter issues of a note of `kind`, none for a plain note: each property the kind needs and lacks, then each
// value that breaks its property's type or the kind's values, or holds an unquoted [[link]].
export function frontMatterIssues(schema: Schema, kind: NoteKind | undefined, { data, raw, links }: FrontMatterData) {
  const issues: { check: 'front-matter-missing' | 'front-matter-value'; detail: string }[] = [];
  for (const name of kind?.required ?? []) {
    if (!Object.hasOwn(data, name) || emptyValue(data[name])) issues.push({ check: 'front-matter-missing', detail: name });
  }
  for (const [name, value] of Object.entries(data)) {
    const type = Object.hasOwn(schema.properties, name) ? schema.properties[name] : undefined;
    const allowed = kind && Object.hasOwn(kind.values, name) ? kind.values[name] : undefined;
    const wrong = links.includes(name) || (type !== undefined && !fits(type, value)) ||
      (allowed !== undefined && value !== null && !asList(value).every((one) => allowed.includes(one)));
    if (wrong) issues.push({ check: 'front-matter-value', detail: `${name}: ${raw[name] ?? ''}` });
  }
  return issues;
}

// Every file in the vault as a path relative to it, and its notes: .md files outside inbox/ and archive/. Dot entries
// and symlinks are left out; an unreadable folder or note is reported as not checked.
function walk(vault: string, notChecked: string[]) {
  const files: string[] = [];
  const notes: Note[] = [];
  const rec = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(join(vault, dir), { withFileTypes: true });
    } catch (error) {
      notChecked.push(`${dir || '.'} (${errorText(error)})`);
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) rec(path);
      else if (e.isFile()) files.push(path);
    }
  };
  rec('');
  for (const path of files.filter((p) => p.endsWith('.md') && !/^(inbox|archive)\//.test(p)).sort()) {
    try {
      const text = readFileSync(join(vault, path), 'utf8');
      const rows = text.split('\n');
      if (text.endsWith('\n')) rows.pop();
      const slash = path.lastIndexOf('/');
      notes.push({ path, folder: slash < 0 ? '' : path.slice(0, path.indexOf('/')), name: path.slice(slash + 1, -3), text, rows, fm: parse(text).front, mtime: statSync(join(vault, path)).mtimeMs });
    } catch (error) {
      notChecked.push(`${path} (${errorText(error)})`);
    }
  }
  return { files, notes };
}

// Per row of a note, whether it sits under `### Health` of a `## Review`, outside fenced code: the Health block names
// inbox files as they are, so its rows are no source of a filed line.
function inHealth(rows: string[]) {
  const level = levels(rows);
  let review = false;
  let health = false;
  return rows.map((r, k) => {
    const lv = level[k];
    if (lv === null || lv === undefined) return false;
    // A heading as the view write finds it: without a block id after it.
    if (lv === 1 || lv === 2) review = bare(r) === '## Review';
    if (lv >= 1 && lv <= 3) health = review && bare(r) === '### Health';
    return lv === 0 && health;
  });
}
// An inbox file is processed when a note already ends a line with its source, as the daily run writes it:
// `file <name> <date it last changed>`, where <name> is its path in inbox/, or its file name while no other inbox file
// has that name and date. Mails and session pointers have other sources and are never processed here. The file must
// have come into the inbox (its ctime: the link, copy and utimes of a save set it) before a note with the source last
// changed, so a later file under a reused name, such as a pasted <date>.md, is not taken for the one filed. notes holds
// each note's text outside a Health block, which names inbox files as they are and so could pose as a source. Every
// note counts, as a conflict copy of a daily note holds the block under another name.
// shortcut: a note edited after such a later file came in lets it pass, and a run stopped between two notes leaves a file
// half filed that the next plan files again before this check. Match per planned line if either happens.
function processed(notes: { mtime: number; text: string }[], name: string, st: Stats, vault: string, unique: boolean) {
  if (/\.(eml|msg)$/i.test(name) || /[()]/.test(name)) return null;
  if (/\.json$/i.test(name)) {
    try {
      if (JSON.parse(readFileSync(join(vault, 'inbox', name), 'utf8'))?.session_id !== undefined) return null;
    } catch {
      // Not a pointer: a JSON file the user dropped in has a file source.
    }
  }
  const day = localDate(st.mtimeMs);
  const sources = [name.includes('/') ? `file ${name} ${day}` : '', unique ? `file ${basename(name)} ${day}` : ''].filter(Boolean);
  return sources.find((s) => notes.some((n) => n.mtime > st.ctimeMs && n.text.includes(`(source: ${s})`))) ?? null;
}

// The check of the vault by its schema. Options: date (YYYY-MM-DD, today by default) and filed (the inbox paths this
// run filed and archived, whose names a source line may mean). A vault whose schema keeps no personal data
// (keepsNoPersonalData) reports each person note and contact detail in place of person-unknown.
export function check(vault: string, schema: Schema, { date = localDate(), filed = [] as string[] } = {}): Report {
  const t = THRESHOLDS;
  const noPersonal = keepsNoPersonalData(schema);
  const people = schema.forgettable;
  // A vault without a git repository has no commit dates: note-stale does not run there, as git is optional.
  const stale = Object.values(schema.notes).some((kind) => kind.staleDays !== undefined) && existsSync(join(vault, '.git'));
  // unreadable: the entries a read failed on; notChecked adds the checks this run leaves out.
  const unreadable: string[] = [];
  const notChecked: string[] = [];
  const { files, notes } = walk(vault, unreadable);
  const run = [
    ...CHECKS, ...(noPersonal ? PERSONAL : people !== undefined ? ['person-unknown'] : []), ...(stale ? ['note-stale'] : []),
  ];
  const findings: Finding[] = [];
  const find = (check: string, path: string, detail: string, more: Partial<Finding> = {}) => findings.push({ id: findingId(check, path, detail), check, path, detail, ...more });
  const counts: Record<string, number> = Object.fromEntries(run.map((c) => [c, 0]));
  const kindOf = new Map(notes.map((n) => [n, noteKindOf(schema, n.path)]));

  // Inbox: the files the screen and the daily run read, processed ones first.
  const inbox = new Map<string, Stats>();
  let listed: string[] = [];
  try {
    listed = inboxFiles(vault);
  } catch (error) {
    unreadable.push(`inbox (${errorText(error)})`);
  }
  for (const name of listed) {
    if (basename(name).startsWith('.') && !INGEST.test(name)) continue;
    try {
      inbox.set(name, lstatSync(join(vault, 'inbox', name)));
    } catch (error) {
      unreadable.push(`inbox/${name} (${errorText(error)})`);
    }
  }
  const key = (name: string, st: Stats) => `${basename(name)}\0${localDate(st.mtimeMs)}`;
  const shared = new Map<string, number>();
  const sourced = notes.map((n) => {
    const health = inHealth(n.rows);
    return { mtime: n.mtime, text: health.includes(true) ? n.rows.filter((_, k) => !health[k]).join('\n') : n.text };
  });
  const taken = new Set(filed.map((f) => basename(f)));
  for (const [name, st] of inbox) shared.set(key(name, st), (shared.get(key(name, st)) ?? 0) + 1);
  // A conflict copy and the file it copies are the user's to merge: the conflict check below names the copy, and no move
  // archives either.
  const held = new Set([...inbox.keys()].filter((n) => CONFLICT.test(basename(n))).map((n) => n.replace(CONFLICT, '')));
  for (const [name, st] of [...inbox].filter(([n]) => !CONFLICT.test(basename(n)) && !held.has(n)).sort(([a], [b]) => a.localeCompare(b))) {
    const source = processed(sourced, name, st, vault, shared.get(key(name, st)) === 1 && !taken.has(basename(name)));
    if (source) find('inbox-processed', `inbox/${name}`, source, { fix: 'auto' });
    else if (localDate(st.mtimeMs) < minus(date, t.inboxDays)) find('inbox-old', `inbox/${name}`, localDate(st.mtimeMs));
  }

  // Sync conflict copies, with the note each belongs to; archive/ and the files a rule kept out are not the user's
  // notes. The listed inbox files hold dot files walk() and the inbox map leave out.
  const named = new Set([...files, ...listed.map((n) => `inbox/${n}`)]);
  for (const path of [...named].filter((p) => !/^(archive|inbox\/skipped)\//i.test(p) && CONFLICT.test(basename(p))).sort()) {
    find('conflict-copy', path, path.replace(CONFLICT, ''));
  }

  // Front matter: a block YAML cannot read; in a note of a kind, each property it needs and lacks and each value outside
  // the kind's values; in every note, each value that breaks its property's type and each unquoted [[link]].
  for (const n of notes) {
    if (n.fm === undefined) continue;
    if (!('data' in n.fm)) {
      find('front-matter-broken', n.path, '');
      continue;
    }
    for (const { check, detail } of frontMatterIssues(schema, kindOf.get(n), n.fm)) find(check, n.path, detail);
  }

  // Records: a line under a record heading without its kind's form, else each way it breaks its kind, by line number.
  for (const n of notes) {
    for (const item of records(schema, parse(n.text), n.path)) {
      for (const issue of item.error === undefined ? recordIssues(schema, item) : [item.error]) {
        find('record', n.path, `line ${item.line}: ${issue}`);
      }
    }
  }

  // Duplicate notes of one kind, and aliases on two notes. Two notes of a kind are one when a name or alias of one is
  // among the other's, or, for person notes, when they share a mail address.
  const names = (n: Note) => [n.name, ...asList(keysOf(n)?.aliases)];
  const mails = (n: Note) => new Set(n.text.toLowerCase().match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []);
  const fold = (name: string) => name.normalize('NFC').toLowerCase();
  const isPerson = (n: Note) => people !== undefined && fold(n.folder) === fold(people);
  const pairs = new Set<string>();
  for (const kind of Object.keys(schema.notes)) {
    const group = notes.filter((n) => kindOf.get(n)?.name === kind && !merged(n));
    for (const [i, a] of group.entries()) {
      for (const b of group.slice(i + 1)) {
        const ofB = new Set(names(b).map(norm).filter(Boolean));
        const mailed = isPerson(a) && isPerson(b) && [...mails(a)].some((m) => mails(b).has(m));
        if (!names(a).map(norm).some((x) => ofB.has(x)) && !mailed) continue;
        pairs.add(`${a.path}\0${b.path}`);
        // The shorter note is the duplicate of the longer one; its path, then the kept one's.
        const [kept, dup] = b.rows.length > a.rows.length ? [b, a] : [a, b];
        find('duplicate', dup.path, kept.path);
      }
    }
  }
  const holders = new Map<string, [Note, string][]>();
  for (const n of notes.filter((x) => !merged(x))) {
    for (const al of asList(keysOf(n)?.aliases).filter((x) => norm(x))) holders.set(norm(al), [...(holders.get(norm(al)) ?? []), [n, al]]);
  }
  for (const list of holders.values()) {
    for (const [i, [a, al]] of list.entries()) {
      for (const [b] of list.slice(i + 1)) if (a !== b && !pairs.has(`${a.path}\0${b.path}`) && !pairs.has(`${b.path}\0${a.path}`)) find('alias-twice', a.path, `${al} ${b.path}`);
    }
  }

  // A person in owe, wait or people with no person note, in a vault that keeps person notes in a forgettable folder.
  if (people !== undefined && !noPersonal) {
    const persons = notes.filter(isPerson);
    const open = persons.filter((n) => !merged(n));
    const personNames = new Set(persons.flatMap((n) => names(n).map(norm)));
    const seen = new Set<string>();
    for (const n of notes) {
      const fields = [...n.text.matchAll(/\[(?:owe|wait)::\s*((?:\[\[[^\]]*\]\]|[^\]])*)\]/g)].flatMap((m) =>
        m[1] === undefined ? [] : [target(m[1])],
      );
      for (const p of [...fields, ...asList(keysOf(n)?.people).map(target)]) {
        if (!norm(p) || personNames.has(norm(p)) || seen.has(norm(p))) continue;
        seen.add(norm(p));
        const first = norm(p.split(/\s+/)[0] ?? '');
        // The one person note of that first name, which the name may be meant for; else the note that names it.
        const guess = open.filter((x) => norm(x.name.split(/\s+/)[0] ?? '') === first);
        find('person-unknown', guess.length === 1 && guess[0] !== undefined ? guess[0].path : n.path, p);
      }
    }
  }

  // Open tasks: undated, overdue, twice. A ref names the item in a tracker or wiki: two lines with one ref are one task
  // whatever their text, and two lines with other refs are two tasks; a line without a ref matches by its text.
  const byRef = new Map<string, string>(), byText = new Map<string, string>(), unrefd = new Map<string, string>();
  for (const n of notes) {
    const level = levels(n.rows);
    for (const [k, r] of n.rows.entries()) {
      const m = level[k] === 0 ? r.match(/^\s*[-*+] \[[ /]\] (.*)/)?.[1] : undefined;
      if (m === undefined) continue;
      // A block id ends the line after its source, so it goes first.
      const body = m.replace(/\s+\^[0-9a-z]{7}\s*$/, '');
      const src = body.match(/\(source: ([^()]*)\)\s*$/)?.[1];
      const own = body.replace(/\s*\(source: [^()]*\)\s*$/, '');
      const when = own.match(DUE);
      const due = when && (when[1] ?? when[2]);
      const text = own.replace(DUE, '').replace(/\[[\w-]+::\s*(?:\[\[[^\]]*\]\]|[^\]])*\]/g, '').replace(/\s+/g, ' ').trim();
      if (due && due < minus(date, t.overdueTaskDays)) find('task-overdue', n.path, text);
      const begun = src?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? (isDate(n.name) ? n.name : null);
      if (!due && begun && begun < minus(date, t.undatedTaskDays)) find('task-undated', n.path, text);
      const id = own.match(/\[ref::\s*([^\]]*?)\s*\]/)?.[1];
      // A bare id matches in any case; a URL keeps its path and query case, which name other pages.
      const ref = id && (URL.canParse(id) && id.includes('://') ? new URL(id).href : id.toLowerCase());
      const lower = text.toLowerCase();
      const first = ref ? byRef.get(ref) : byText.get(lower);
      const twice = first ?? (ref ? unrefd.get(lower) : undefined);
      if (twice) find('task-twice', twice, `${text}${first && ref ? ` (ref ${id})` : ''} ${n.path}`);
      if (ref && !byRef.has(ref)) byRef.set(ref, n.path);
      if (!byText.has(lower)) byText.set(lower, n.path);
      if (!ref && !unrefd.has(lower)) unrefd.set(lower, n.path);
    }
  }

  for (const n of notes.filter((x) => x.rows.length > t.noteLines)) find('note-long', n.path, '');

  // Links: a target is a file of the vault by its path from the vault's top or from the note's folder, else by its name
  // or the end of its path, the shortest such path first, as Obsidian's default shortest-path links resolve; `.md` is
  // implied, and case is ignored. Each target no file has is link-broken once per note. A note of a kind whose schema
  // sets `linked` and that no other note links to is note-orphan; a merged note's links do not count.
  // shortcut: a link to a symbolic link or a dot file counts as broken, as walk() lists neither; list them when a user
  // links to one.
  const byName = new Map<string, string[]>();
  for (const path of files) {
    const name = fold(basename(path));
    byName.set(name, byName.get(name) ?? []);
    byName.get(name)?.push(path);
  }
  const known = new Map(files.map((path) => [fold(path), path]));
  const resolve = (from: string, target: string) => {
    for (const each of [target, `${target}.md`].map((x) => posix.normalize(x))) {
      const relative = posix.join(posix.dirname(from), each);
      for (const path of [each, relative]) if (known.has(fold(path))) return known.get(fold(path));
      const ends = (byName.get(fold(posix.basename(each))) ?? []).filter((path) => fold(`/${path}`).endsWith(fold(`/${each}`)));
      if (ends.length > 0) return ends.sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0];
    }
    return undefined;
  };
  const inbound = new Set<string>();
  for (const n of notes) {
    for (const target of linkTargets(n)) {
      const found = resolve(n.path, target);
      // A vault that keeps no personal data gets a contact detail in a target masked, as its Health lines do.
      if (found === undefined) {
        if (!PLACEHOLDER.test(target)) find('link-broken', n.path, noPersonal ? masked(target) : target);
      } else if (found !== n.path && !merged(n)) inbound.add(found);
    }
  }
  for (const n of notes) {
    if (kindOf.get(n)?.linked && !merged(n) && !inbound.has(n.path)) find('note-orphan', n.path, '');
  }

  // In a vault that keeps no personal data, each note of its person folder, and each line with a likely contact detail,
  // named by its kind and line number, never its text.
  if (noPersonal) {
    for (const n of notes) {
      if (isPerson(n)) find('person-note', n.path, '');
      n.rows.forEach((row, i) => {
        for (const [kind, pattern] of contacts) if (pattern.test(row)) find('contact-detail', n.path, `${kind} on line ${i + 1}`);
      });
    }
  }

  // A note of a kind with staleDays whose last commit is that many days old or more, from one git log; a note with
  // uncommitted changes is being worked on, and one never committed has no date.
  if (stale) {
    const last = lastCommitted(vault);
    const dirty = uncommitted(vault);
    const failed = !last.ok ? last.reason : !dirty.ok ? dirty.reason : undefined;
    if (failed !== undefined) {
      // A check that did not run has no count.
      notChecked.push(`note-stale (${failed})`);
      delete counts['note-stale'];
    } else if (last.ok && dirty.ok) {
      const open = new Set(dirty.paths);
      for (const n of notes) {
        const days = kindOf.get(n)?.staleDays;
        const path = n.path.normalize('NFC');
        const committed = last.dates.get(path);
        if (days !== undefined && committed && !open.has(path) && committed <= minus(date, days)) find('note-stale', n.path, committed);
      }
    }
  }

  // A name with a control character gets no fix: it would break the line of the Health block that names it. Nor does a
  // conflict copy, which the user merges.
  const copy = (f: Finding) => [f.path, f.check === 'duplicate' ? f.detail : ''].some((p) => p && CONFLICT.test(basename(p)));
  for (const f of findings.filter((x) => /[\0-\x1f\x7f]/.test(`${x.path}${x.detail}`) || copy(x))) delete f.fix;
  for (const f of findings) counts[f.check] = (counts[f.check] ?? 0) + 1;

  return {
    date, notes: notes.length, inbox: inbox.size, counts, unreadable: unreadable.map((s) => s.replace(/[\0-\x1f\x7f]/g, '?')),
    notChecked: notChecked.map((s) => s.replace(/[\0-\x1f\x7f]/g, '?')), findings,
  };
}

// A count with its noun, singular for one.
const count = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;

// The one-line summary of a check.
export const summary = (r: Report) => `${count(r.notes, 'note')} checked, ${count(r.findings.length, 'finding')}.`;

const q = JSON.stringify;

// How many held-back notes the Health block names; cvault check lists the rest.
const HELD_NAMED = 20;

// The Health step of the daily run: the check, the one fix it makes (each processed inbox file moved to archive/<date>/,
// its own batch, all recorded in one commit), and the lines of `### Health`, which the review writes. Every other
// finding is reported only: `cvault check` lists them, and the Ok line of a run with nothing else to say names their count.
// A fix that fails is reported in the block and the run goes on. Returns the lines, the Done lines of the fixes made and
// the error of their commit when it failed.
export async function healthStep(
  schema: Schema, home: string, vault: string, date: string, filed: string[], options: Options,
) {
  const r = check(vault, schema, { date, filed });
  const done: string[] = [];
  const failed: string[] = [];
  let moves = 0;
  for (const f of r.findings.filter((x) => x.fix === 'auto')) {
    try {
      done.push(`- Done ${f.id}: moved ${q(f.path)} to ${q(await moveFile(schema, home, vault, { from: f.path, date }, options))}`);
      moves++;
    } catch (error) {
      failed.push(`${f.id} (${(error as Error).message})`);
    }
  }
  let uncommitted: Error | undefined;
  try {
    await commitMoves(home, vault, moves, date, options);
  } catch (error) {
    uncommitted = error as Error;
  }
  const copies = r.findings.filter((f) => f.check === 'conflict-copy');
  // A note's name goes into the daily note, which git holds: a parenthesis, bracket or angle bracket could pose as a
  // source, link or comment, and a name may itself hold a secret or, where the vault keeps none, a contact detail.
  const noPersonal = keepsNoPersonalData(schema) !== undefined;
  // Masked first: a phone number's pattern needs its brackets.
  const name = (path: string) => {
    const safe = secrets.reduce((out, [, pattern]) => out.replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), '?'), path);
    return (noPersonal ? masked(safe) : safe).replace(/[\0-\x1f\x7f()[\]<>]/g, '?');
  };
  let held: string[];
  try {
    const notes = heldBack(home, vault, options.gitTimeout);
    held = [
      ...notes.slice(0, HELD_NAMED).map(({ note, rule }) => `- Held back: ${name(note)} (${name(rule)}); its edits stay uncommitted until the line is fixed.`),
      ...(notes.length > HELD_NAMED ? [`- Held back: ${notes.length - HELD_NAMED} more notes; cvault check lists them.`] : []),
    ];
  } catch (error) {
    held = [`- Not checked: held-back notes (${(error as Error).message}).`];
  }
  const left = r.inbox - moves;
  const open = r.findings.length - moves;
  const found = open ? `${count(open, 'finding')} (cvault check lists them)` : 'nothing for you';
  const lines = [
    `- Ok: ${count(r.notes, 'note')} checked, ${left ? `inbox ${count(left, 'file')}` : 'inbox empty'}, ${found}.`,
    ...done,
    ...failed.map((f) => `- Not fixed: ${f}.`),
    // A control character in a name would split the line, and a split row could pose as a record.
    ...copies.map((f) => `- Conflict copy: ${f.path}, a second version of ${f.detail}; merge them by hand.`.replace(/[\0-\x1f\x7f]/g, '?')),
    ...held.map((line) => line.replace(/[\0-\x1f\x7f]/g, '?')),
    ...(r.unreadable.length || r.notChecked.length ? [`- Not checked: ${[...r.unreadable, ...r.notChecked].join('; ')}.`] : []),
  ];
  return { lines, done, uncommitted };
}

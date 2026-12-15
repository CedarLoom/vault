// The brain's hygiene check: finds decay in the vault without a model and changes nothing (check). The daily run
// (daily.ts) runs it, makes the fixes that need no yes and writes `### Health` (healthStep); the user answers a
// question there with `sb answer` and reverses its change with `sb undo`, each behind a preview and `--yes`.
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, type Stats, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { type Front, type FrontChange, frontMatter, unquote } from './front.ts';
import { commitMoves, ConflictError, type Guard, moveFile, type NoteWrite, type Options, outsideVault, writeNotes } from './gateway.ts';
import { inboxFiles, localDate } from './inbox.ts';
import { rules as readRules, type Rule } from './screen.ts';
import { bare, levels } from './sections.ts';
import { coreFields, packs } from './templates.ts';
import { DUE, isDate, uncomment } from './values.ts';

const THRESHOLDS = { inboxDays: 7, staleProjectDays: 90, undatedTaskDays: 90, overdueTaskDays: 30, quietPersonDays: 180, noteLines: 1000 };
const DAILY = ['inbox-processed', 'inbox-old', 'conflict-copy', 'front-matter-broken', 'front-matter-missing', 'front-matter-value', 'duplicate', 'alias-twice', 'person-unknown', 'links', 'line-pattern'];
const WEEKLY = ['link-unresolved', 'orphan', 'project-stale', 'task-undated', 'task-overdue', 'task-twice', 'note-long'];
const MONTHLY = ['person-quiet'];
// The files the daily run reads in inbox/ and its folders; other dot files (.DS_Store) are not the user's.
export const INGEST = /\.(eml|msg|txt|md|json)$/i;
const ANSWER = /^- (H-[0-9a-f]{8}): (yes|no)\s*$/;
// A question of a Health block, as healthStep writes it.
const ASK = /^- Ask (H-[0-9a-f]{8}): (.*) Answer "\1 yes" or "\1 no"\.\s*$/;
const RECORD = /^<!-- health (\{.*\}) -->\s*$/;
export const ID = /^H-[0-9a-f]{8}$/;
// The marker a sync tool puts before the extension of a conflict copy: Syncthing's `.sync-conflict-<date>-<time>-<device>`,
// and ` (<user>'s conflicted copy <date>)` of Dropbox and Nextcloud and ` (Conflicted copy <device> <time>)` of Obsidian
// Sync, whose device name may hold one pair of parentheses, each with a counter such as ` (1)` after it. Without it, the
// name is the note the copy belongs to.
export const CONFLICT = /(\.sync-conflict-[^./]*| \((?:[^()/]|\([^()/]*\))*conflicted copy(?:[^()/]|\([^()/]*\))*\)(?: \(\d+\))?)(?=\.[^./]*$|$)/i;

// A change of a finding: an inbox file to the archive, a front matter row added, or front matter rows changed.
export type Change = { op: 'move'; from: string } | { op: 'add'; path: string; line: string } | { op: 'change'; path: string; from: string; to: string };
export type Finding = {
  id: string; check: string; path: string; detail: string; fix?: 'auto'; ask?: string; change?: Change[]; heading?: string | null;
  answer?: 'no';
};
// The keys of config.json the check reads.
export type HealthConfig = { thresholds?: Record<string, number>; templates?: string[] };
export type Report = {
  date: string; cadence: 'daily' | 'weekly' | 'monthly'; notes: number; inbox: number; counts: Record<string, number>;
  unreadable: string[]; notChecked: string[]; previous: Record<string, number>;
  streaks: { check: string; headings: { heading: string; packs: string[] }[] }[]; findings: Finding[];
};
type Note = { path: string; folder: string; name: string; text: string; rows: string[]; fm: Front | { ok: false } | null; mtime: number };

const errorText = (error: unknown) => (error as NodeJS.ErrnoException).code ?? (error as Error).message;
// A glob over vault paths: * and ? within one folder, ** across folders.
const globs: Record<string, string> = { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' };
const globRe = (glob: string) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (m) => globs[m])}$`);
const findingId = (check: string, path: string, detail: string) => `H-${createHash('sha256').update(`${check}\0${path}\0${detail}`).digest('hex').slice(0, 8)}`;
// The days are capped at 100,000 (about 270 years), so a huge threshold means never instead of an invalid date.
const minus = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - Math.min(days, 1e5) * 864e5).toISOString().slice(0, 10);
// Letters and digits of any script, lowercase and without accents; a name of none of them matches nothing.
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// A front matter row's comment with one blank before it, so a changed row keeps it; '' without one.
const comment = (raw: string) => {
  const v = raw.slice(raw.indexOf(':') + 1).trim();
  const c = v.slice(uncomment(v).length).trim();
  return c && ` ${c}`;
};
// A person or note as written in a field: [[name|shown]] or a plain name.
const target = (s: string) => unquote(s).replace(/^\[\[([^\]|#]*)[^\]]*\]\]$/, '$1').trim();
// A front matter row for a key and value; a value YAML would misread, such as a number, true or null, is quoted.
const row = (key: string, value: string) => `${key}: ${/^\w[\w .-]*$/.test(value) && !/^([\d.]+|true|false|null|yes|no|on|off)$/i.test(value) ? value : JSON.stringify(value)}`;

// A [[link]] with a target. Front matter holds it quoted, as "[[name]]": YAML reads it unquoted as a nested list.
const LINK = /\[\[[^[\]]+\]\]/g;
// The text with each quoted string as \x01 and each link as \x02, so what stays shows its YAML structure. A quote opens
// at the start or after a blank, [, {, comma or colon.
const shape = (s: string) => s.replace(/(^|[\s[{,:])(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/g, '$1\x01').replace(LINK, '\x02');
// A flow list's items, split at the commas outside [[links]] and outside a quote that opens an item.
function flowItems(s: string) {
  const out: string[] = [];
  for (let i = 0; ; i++) {
    const item = s.slice(i).match(/^\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')?(?:\[\[[^[\]]*\]\]|[^,])*/)?.[0] ?? '';
    out.push(item);
    i += item.length;
    if (i >= s.length) return out;
  }
}
// A scalar or list item, quoted when it holds an unquoted link. undefined when quoting would change its type: a map, a
// nested list, a tag, an anchor or an alias around the link.
function quoteUnit(s: string) {
  const t = s.trim();
  const b = shape(t);
  if (/^["']/.test(t) || !b.includes('\x02')) return s;
  if (/:(\s|$)|^[-?](\s|$)|^[&*![{]/.test(b)) return undefined;
  return s.replace(t, () => JSON.stringify(t));
}
// A value with its links quoted: a flow list item by item, else the value as one scalar. So [[a]] is a link, [[[a]]] a
// list of one, and [[a]], [[b]] the list of two its writer meant.
function quoteValue(v: string) {
  const t = v.trim();
  const b = shape(t);
  if (!b.includes('\x02')) return v;
  const list = /^\[.*\]$/.test(b);
  if (list && /[[\]{}]/.test(b.slice(1, -1))) return undefined;
  const inner = list ? t.slice(1, -1) : /^\x02(\s*,\s*\x02)+$/.test(b) ? t : null;
  if (inner === null) return quoteUnit(v);
  const items = flowItems(inner).map(quoteUnit);
  return items.includes(undefined) ? undefined : v.replace(t, () => `[${items.join(',')}]`);
}
// A front matter row with its value's links quoted; its key or "- ", its comment and other rows stay as they are.
function quoteRow(r: string) {
  const m = r.match(/^(\s*-\s+|[^\s#:-][^:]*?:\s+)(.*)$/);
  if (!m) return r;
  const v = uncomment(m[2]);
  const q = quoteValue(v);
  return q === undefined ? undefined : `${m[1]}${q}${m[2].slice(v.length)}`;
}

const keysOf = (n: Note) => (n.fm?.ok ? n.fm.keys : undefined);
// A note a merge folded into another: left out of the checks that would ask about it again.
const merged = (n: Note) => keysOf(n)?.merged_into !== undefined;
const asList = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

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
      notes.push({ path, folder: slash < 0 ? '' : path.slice(0, path.indexOf('/')), name: path.slice(slash + 1, -3), text, rows, fm: frontMatter(rows), mtime: statSync(join(vault, path)).mtimeMs });
    } catch (error) {
      notChecked.push(`${path} (${errorText(error)})`);
    }
  }
  return { files, notes };
}

// The rows of a daily note that sit under `### Health` of a `## Review`, outside fenced code: only these hold answers,
// records and undo data, so a filed line elsewhere cannot pose as one.
export function healthRows(rows: string[]) {
  const health = inHealth(rows);
  return rows.filter((_, k) => health[k]);
}
// The `## Review` sections of a daily note's rows, outside fenced code, found as healthRows finds them: per section,
// its `###` blocks other than Health with their rows, a deeper heading and the rows under it included, and the rows of
// its Health block. Blank rows are left out.
export function reviews(rows: string[]) {
  const level = levels(rows);
  const found: { blocks: { title: string; lines: string[] }[]; health: string[] }[] = [];
  let review: (typeof found)[number] | undefined;
  // The rows of the block the row is in.
  let block: string[] | undefined;
  rows.forEach((r, k) => {
    const lv = level[k];
    const row = r.replace(/\r$/, '');
    if (lv === null || !row.trim()) return;
    if (lv === 1 || lv === 2) {
      review = bare(row) === '## Review' ? { blocks: [], health: [] } : undefined;
      if (review) found.push(review);
      block = undefined;
    } else if (lv === 3) {
      block = review && bare(row) === '### Health' ? review.health : undefined;
      if (review && !block) {
        const b = { title: bare(row).replace(/^###\s+/, ''), lines: [] };
        review.blocks.push(b);
        block = b.lines;
      }
    } else if (block && !(lv > 0 && block === review?.health)) block.push(row);
  });
  return found;
}

// The questions of a run's Health block rows that no answer line in the Health blocks of `notes`, the rows of the
// run's note and of those after it, answers.
export function openQuestions(health: string[], notes: string[][]) {
  const answered = new Set(notes.flatMap((n) => healthRows(n).flatMap((r) => ANSWER.exec(r.replace(/\r$/, ''))?.[1] ?? [])));
  return health.flatMap((r) => {
    const ask = ASK.exec(r);
    return ask && !answered.has(ask[1]) ? [{ id: ask[1], text: ask[2] }] : [];
  });
}
// Per row, whether it is one of healthRows.
function inHealth(rows: string[]) {
  const level = levels(rows);
  let review = false;
  let health = false;
  return rows.map((r, k) => {
    const lv = level[k];
    if (lv === null) return false;
    // A heading as the view write finds it: without a block id after it.
    if (lv === 1 || lv === 2) review = bare(r) === '## Review';
    if (lv >= 1 && lv <= 3) health = review && bare(r) === '### Health';
    return lv === 0 && health;
  });
}
// A daily note whose Health block the runs read.
const dailyNote = (n: Note) => n.folder === 'daily' && n.path.split('/').length === 2 && isDate(n.name);

// The daily notes' records of earlier runs and the user's answers, in date order.
function history(notes: Note[], date: string) {
  const records: { date: string; counts: Record<string, number> }[] = [];
  const answers: Record<string, string> = {};
  for (const n of notes.filter((x) => dailyNote(x) && x.name <= date)) {
    for (const r of healthRows(n.rows).map((x) => x.replace(/\r$/, ''))) {
      const a = r.match(ANSWER);
      if (a) answers[a[1]] = answers[a[1]] === 'no' ? 'no' : a[2];
      const rec = r.match(RECORD);
      if (rec) {
        // A record the user edited out of shape counts as no record.
        try {
          const { counts } = JSON.parse(rec[1]);
          if (counts && typeof counts === 'object' && Object.values(counts).every(Number.isFinite)) records.push({ date: n.name, counts });
        } catch {}
      }
    }
  }
  return { records, answers };
}

// An inbox file is processed when a note already ends a line with its source, as the daily run writes it:
// `file <name> <date it last changed>`, where <name> is its path in inbox/, or its file name while no other inbox file
// has that name and date. Mails and session pointers have other sources and are left to the question. The file must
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

// The aliases change that adds the names to the note: one row edit, or a new row or block when it has none.
function addAliases(note: Note, names: string[]): Change[] {
  const keys = keysOf(note);
  const have = new Set([note.name, ...asList(keys?.aliases)].map((n) => n.toLowerCase()));
  const fresh = [...new Set(names)].filter((n) => !have.has(n.toLowerCase()));
  if (fresh.length === 0) return [];
  const raw = note.fm?.ok ? note.fm.raw.aliases : undefined;
  const quoted = (ls: string[]) => `[${ls.map((n) => JSON.stringify(n)).join(', ')}]`;
  if (raw === undefined || !note.fm?.ok) return [{ op: 'add', path: note.path, line: `aliases: ${quoted(fresh)}` }];
  // A block list keeps its form and indentation: the new items follow the last one.
  if (Array.isArray(note.fm.keys.aliases) && raw.includes('\n')) {
    return [{ op: 'change', path: note.path, from: raw, to: [raw, ...fresh.map((n) => `${note.fm?.ok ? note.fm.indent.aliases ?? '  ' : '  '}- ${JSON.stringify(n)}`)].join('\n') }];
  }
  return [{ op: 'change', path: note.path, from: raw, to: `aliases: ${quoted([...asList(note.fm.keys.aliases), ...fresh])}${comment(raw)}` }];
}

// The check of the vault by the plugin's templates folder `templates`. config holds thresholds and templates; options:
// date (YYYY-MM-DD, today by default), all (run every check, whatever the cadence) and filed (the inbox paths this run
// filed and archived, whose names a source line may mean). The rules' `Lines:` entries come from rules.md.
export function check(vault: string, config: HealthConfig, templates: string, { date = localDate(), all = false, filed = [] as string[] } = {}): Report {
  const t = { ...THRESHOLDS, ...config.thresholds };
  const on = new Set(config.templates);
  // unreadable: the entries a read failed on; notChecked adds the checks this run leaves out.
  const unreadable: string[] = [];
  const notChecked: string[] = [];
  const { files, notes } = walk(vault, unreadable);
  const { records, answers } = history(notes, date);
  const monday = minus(date, (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7);
  const cadence = all ? 'monthly' : !records.some((r) => r.date >= `${date.slice(0, 8)}01`) ? 'monthly' : !records.some((r) => r.date >= monday) ? 'weekly' : 'daily';
  const run = [...DAILY, ...(cadence === 'daily' ? [] : WEEKLY), ...(cadence === 'monthly' ? MONTHLY : [])];
  if (cadence === 'daily') notChecked.push('weekly checks (on the first run of the week)');
  if (cadence !== 'monthly') notChecked.push('monthly checks (on the first run of the month)');
  const findings: Finding[] = [];
  const find = (check: string, path: string, detail: string, more: Partial<Finding> = {}) => findings.push({ id: findingId(check, path, detail), check, path, detail, ...more });
  const counts: Record<string, number> = Object.fromEntries(run.map((c) => [c, 0]));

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
  // A conflict copy and the file it copies are the user's to merge: the conflict check below names the copy, and no fix
  // or question archives either.
  const held = new Set([...inbox.keys()].filter((n) => CONFLICT.test(basename(n))).map((n) => n.replace(CONFLICT, '')));
  for (const [name, st] of [...inbox].filter(([n]) => !CONFLICT.test(basename(n)) && !held.has(n)).sort(([a], [b]) => a.localeCompare(b))) {
    const change: Change[] = [{ op: 'move', from: `inbox/${name}` }];
    const source = processed(sourced, name, st, vault, shared.get(key(name, st)) === 1 && !taken.has(basename(name)));
    if (source) find('inbox-processed', `inbox/${name}`, source, { fix: 'auto', change });
    else if (localDate(st.mtimeMs) < minus(date, t.inboxDays)) {
      find('inbox-old', `inbox/${name}`, localDate(st.mtimeMs), { ask: `Archive inbox/${name}, unchanged since ${localDate(st.mtimeMs)}?`, change });
    }
  }

  // Sync conflict copies, with the note each belongs to; archive/ and the files a rule kept out are not the user's
  // notes. The listed inbox files hold dot files walk() and the inbox map leave out.
  const named = new Set([...files, ...listed.map((n) => `inbox/${n}`)]);
  for (const path of [...named].filter((p) => !/^(archive|inbox\/skipped)\//i.test(p) && CONFLICT.test(basename(p))).sort()) {
    find('conflict-copy', path, path.replace(CONFLICT, ''));
  }

  // Front matter.
  const fields = coreFields(templates);
  // A project note: projects/<name>.md, or projects/<name>/<name>.md of a folder project.
  const projectNote = (n: Note) => /^projects\/([^/]+)(?:\/\1)?\.md$/.test(n.path.normalize('NFC'));
  for (const n of notes) {
    if (n.fm === null) continue;
    if (!n.fm.ok) {
      find('front-matter-broken', n.path, '');
      continue;
    }
    const fm = n.fm;
    // A derived note in career/ or views/, such as a digest, is rendered from other notes and takes none of their fields.
    const derived = 'derived_from' in fm.keys && (n.folder === 'career' || n.folder === 'views');
    for (const f of fields.filter((x) => x.every && !(x.name in fm.keys) && !derived)) {
      // The two keys the note itself gives: the date of a daily note at the top of daily/, and a project note's name.
      // Each is a question, as any front matter change is.
      const own = f.name === 'date' && dailyNote(n) ? n.name : f.name === 'project' && projectNote(n) ? n.name : null;
      const line = own === null ? '' : row(f.name, own);
      find('front-matter-missing', n.path, f.name, own === null ? {} : { ask: `Add "${line}" to the front matter of ${n.path}?`, change: [{ op: 'add', path: n.path, line }] });
    }
    const valued = fields.filter((x) => (x.list || x.date) && (x.every || x.folder === n.folder));
    for (const f of valued.filter((x) => x.name in fm.keys)) {
      const v = fm.keys[f.name];
      // An empty value or a list is outside a list of single values, and no case fix makes it fit.
      if (typeof v !== 'string') {
        find('front-matter-value', n.path, fm.raw[f.name]);
        continue;
      }
      if (f.date ? isDate(v) : f.list?.includes(v)) continue;
      const fixed = f.list?.find((x) => x.toLowerCase() === v.toLowerCase());
      const to = fixed && `${f.name}: ${fixed}${comment(fm.raw[f.name])}`;
      find('front-matter-value', n.path, `${f.name}: ${v}`, to ? { ask: `Change "${fm.raw[f.name]}" to "${to}" in ${n.path}?`, change: [{ op: 'change', path: n.path, from: fm.raw[f.name], to }] } : {});
    }
    // An unquoted [[link]], outside the keys above: quoting would not make their values fit. The Ask line names no
    // link, so the Health block adds none; a key holding a bracket gets no Ask.
    for (const [k, raw] of Object.entries(fm.raw).filter(([k]) => !valued.some((x) => x.name === k))) {
      const from = raw.split('\n');
      const to = from.map(quoteRow);
      if (to.every((r, i) => r === from[i])) continue;
      const ask = { ask: `Quote the links in ${k} of ${n.path}, so Obsidian shows them as links?`, change: [{ op: 'change' as const, path: n.path, from: raw, to: to.join('\n') }] };
      find('front-matter-value', n.path, from.map((r) => r.trim()).filter(Boolean).join(' '), to.includes(undefined) || /[[\]]/.test(k) ? {} : ask);
    }
  }

  // Duplicate people and projects, and aliases on two notes. People notes count in any folder of people/, such as
  // people/<group>/; of projects/, the project notes, flat or of a folder project.
  const names = (n: Note) => [n.name, ...asList(keysOf(n)?.aliases)];
  const entity: Record<string, (n: Note) => boolean> = { people: () => true, projects: projectNote };
  // A merge links the kept note by name, or by its path while another note has that name, so the link names one note;
  // null when the target holds a character a [[link]] cannot carry.
  const linkTo = (n: Note) => {
    const to = notes.filter((x) => x.name.toLowerCase() === n.name.toLowerCase()).length > 1 ? n.path.slice(0, -3) : n.name;
    return /[[\]#^|]/.test(to) ? null : to;
  };
  // A note whose front matter a change may touch: none, or a block that is not broken.
  const editable = (n: Note) => n.fm === null || n.fm.ok;
  const mails = (n: Note) => new Set(n.text.toLowerCase().match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []);
  const pairs = new Set<string>();
  for (const folder of ['people', 'projects']) {
    const group = notes.filter((n) => n.folder === folder && entity[folder](n) && !merged(n));
    for (const [i, a] of group.entries()) {
      for (const b of group.slice(i + 1)) {
        // The same name, or a name or alias of one among the other's, or a shared mail address.
        const ofB = new Set(names(b).map(norm).filter(Boolean));
        const mailed = [...mails(a)].some((m) => mails(b).has(m));
        if (!names(a).map(norm).some((x) => ofB.has(x)) && !mailed) continue;
        pairs.add(`${a.path}\0${b.path}`);
        const [kept, dup] = b.rows.length > a.rows.length ? [b, a] : [a, b];
        // The aliases first: a merge that stops after them still counts as a duplicate, so its question stays open.
        const link = linkTo(kept);
        const change: Change[] = [...addAliases(kept, names(dup)), { op: 'add', path: dup.path, line: `merged_into: ${JSON.stringify(`[[${link}]]`)}` }];
        const ask = `Merge ${dup.path} into ${kept.path}? ${dup.path} gets merged_into and keeps its text; its names become aliases of ${kept.path}.`;
        // The duplicate's path, then the kept one's: a question whose direction changed gets a new id.
        find('duplicate', dup.path, kept.path, editable(a) && editable(b) && link !== null ? { ask, change } : {});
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

  // A person in owe, wait or people with no person note, while the crm pack is on.
  if (on.has('crm')) {
    const people = notes.filter((n) => n.folder === 'people');
    const open = people.filter((n) => !merged(n) && editable(n));
    const known = new Set(people.flatMap((n) => names(n).map(norm)));
    const seen = new Set<string>();
    for (const n of notes) {
      const persons = [...n.text.matchAll(/\[(?:owe|wait)::\s*((?:\[\[[^\]]*\]\]|[^\]])*)\]/g)].map((m) => target(m[1]));
      for (const p of [...persons, ...asList(keysOf(n)?.people).map(target)]) {
        if (!norm(p) || known.has(norm(p)) || seen.has(norm(p))) continue;
        seen.add(norm(p));
        const first = norm(p.split(/\s+/)[0]);
        const guess = open.filter((x) => norm(x.name.split(/\s+/)[0]) === first);
        const change = guess.length === 1 ? addAliases(guess[0], [p]) : [];
        find('person-unknown', change.length ? guess[0].path : n.path, p, change.length ? { ask: `Add the alias "${p}" to ${guess[0].path}?`, change } : {});
      }
    }
  } else notChecked.push('people in owe, wait and people (crm pack off)');

  // Links: a [[target]] resolves to a vault file by name, with or without .md, or by path.
  const known = new Set(files.flatMap((f) => [f, f.replace(/\.md$/, ''), f.slice(f.lastIndexOf('/') + 1), f.slice(f.lastIndexOf('/') + 1).replace(/\.md$/, '')]).map((s) => s.toLowerCase()));
  const inbound = new Set<string>();
  let unresolved = 0;
  for (const n of notes) {
    const seen = new Set<string>();
    // Links in fenced or inline code are examples, not links, and those of the Health block are the undo data of its
    // changes.
    const lv = levels(n.rows);
    const records = dailyNote(n) ? inHealth(n.rows) : [];
    const prose = n.rows.filter((_, k) => lv[k] !== null && !records[k]).join('\n').replace(/`[^`\n]*`/g, '');
    for (const [, raw] of prose.matchAll(/\[\[([^[\]|#^]*)[^[\]]*\]\]/g)) {
      const to = raw.trim().toLowerCase();
      if (!to) continue;
      if (!known.has(to)) {
        unresolved++;
        if (!seen.has(to) && run.includes('link-unresolved')) find('link-unresolved', n.path, raw.trim());
        seen.add(to);
      } else inbound.add(`${n.path}\0${to.slice(to.lastIndexOf('/') + 1).replace(/\.md$/, '')}`);
    }
    for (const [, url] of prose.matchAll(/\]\(<?([^)>]+)>?\)/g)) {
      let to = url.trim();
      try {
        to = decodeURIComponent(to);
      } catch {
        // A URL that does not decode is matched as written.
      }
      inbound.add(`${n.path}\0${to.slice(to.lastIndexOf('/') + 1).replace(/\.md$/, '').toLowerCase()}`);
    }
  }
  counts.links = unresolved;

  // The notes a rule's `Lines: <glob> <pattern>` names: each line after the front matter that is not blank must match
  // the pattern as a whole, trailing whitespace aside. A finding names the line by its number and the rule, never the
  // line's text.
  let rules: Rule[] = [];
  try {
    if (existsSync(join(vault, 'rules.md'))) rules = readRules(vault);
  } catch (error) {
    unreadable.push(`rules.md (${errorText(error)})`);
  }
  for (const { heading, lines } of rules) {
    for (const { glob, pattern } of lines) {
      let re;
      try {
        // Compiled alone first, so a pattern such as `a)|(.*` cannot close the anchoring group and match any line.
        new RegExp(pattern);
        re = new RegExp(`^(?:${pattern})$`);
      } catch {
        unreadable.push(`rules.md (the Lines pattern of rule "${heading}" is no regular expression)`);
        continue;
      }
      const globbed = globRe(glob);
      for (const n of notes.filter((x) => globbed.test(x.path))) {
        const from = n.fm?.ok ? n.fm.end + 1 : 0;
        for (const [k, r] of n.rows.entries()) {
          const text = r.trimEnd();
          if (k >= from && text && !re.test(text)) find('line-pattern', n.path, `line ${k + 1}, rule ${heading}`);
        }
      }
    }
  }

  // The day a note without dated lines began: its front matter date, else the day it last changed.
  const since = (n: Note) => {
    const own = keysOf(n)?.date;
    return isDate(own) && own <= date ? own : localDate(n.mtime);
  };
  if (cadence !== 'daily') {
    // Orphans: the five oldest notes in these folders no other note links to.
    const linked = new Set([...inbound].flatMap((k) => {
      const [from, to] = k.split('\0');
      return notes.filter((n) => n.name.toLowerCase() === to && n.path !== from).map((n) => n.path);
    }));
    notes.filter((n) => ['people', 'projects', 'research', 'poc'].includes(n.folder) && !merged(n) && !linked.has(n.path))
      .sort((a, b) => a.mtime - b.mtime || a.path.localeCompare(b.path)).slice(0, 5).forEach((n) => find('orphan', n.path, ''));

    // Active projects with no dated line for staleProjectDays, in the project note or another note of its folder.
    for (const n of notes.filter((x) => projectNote(x) && !merged(x) && keysOf(x)?.status === 'active')) {
      const own = n.path.split('/').length > 2 ? notes.filter((x) => x.path.startsWith(n.path.slice(0, n.path.lastIndexOf('/') + 1))) : [n];
      const dates = own.flatMap((x) => x.rows).filter((r) => /^\s*[-*+] /.test(r)).flatMap((r) => r.match(/\d{4}-\d{2}-\d{2}/g) ?? []).filter((d) => isDate(d) && d <= date);
      const last = dates.sort().at(-1) ?? since(n);
      if (last >= minus(date, t.staleProjectDays)) continue;
      const status = n.fm?.ok ? n.fm.raw.status : '';
      find('project-stale', n.path, '', { ask: `Set status: paused in ${n.path}? It has no dated line since ${last}.`, change: [{ op: 'change', path: n.path, from: status, to: `status: paused${comment(status)}` }] });
    }

    // Open tasks: undated, overdue, twice. A ref names the item in a tracker or wiki: two lines with one ref are one task
    // whatever their text, and two lines with other refs are two tasks; a line without a ref matches by its text.
    const byRef = new Map<string, string>(), byText = new Map<string, string>(), unrefd = new Map<string, string>();
    for (const n of notes) {
      const level = levels(n.rows);
      let heading: string | null = null;
      for (const [k, r] of n.rows.entries()) {
        if (level[k] === null) continue;
        if (level[k] === 2) heading = r.replace(/^#+\s+/, '').trim();
        const m = level[k] === 0 ? r.match(/^\s*[-*+] \[[ /]\] (.*)/) : null;
        if (!m) continue;
        // A block id ends the line after its source, so it goes first.
        const body = m[1].replace(/\s+\^[0-9a-z]{7}\s*$/, '');
        const src = body.match(/\(source: ([^()]*)\)\s*$/);
        const own = body.replace(/\s*\(source: [^()]*\)\s*$/, '');
        const when = own.match(DUE);
        const due = when && (when[1] ?? when[2]);
        const text = own.replace(DUE, '').replace(/\[[\w-]+::\s*(?:\[\[[^\]]*\]\]|[^\]])*\]/g, '').replace(/\s+/g, ' ').trim();
        const more = { heading };
        if (due && due < minus(date, t.overdueTaskDays)) find('task-overdue', n.path, text, more);
        const begun = src?.[1].match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? (n.folder === 'daily' && isDate(n.name) ? n.name : null);
        if (!due && begun && begun < minus(date, t.undatedTaskDays)) find('task-undated', n.path, text, more);
        const id = own.match(/\[ref::\s*([^\]]*?)\s*\]/)?.[1];
        // A bare id matches in any case; a URL keeps its path and query case, which name other pages.
        const ref = id && (URL.canParse(id) && id.includes('://') ? new URL(id).href : id.toLowerCase());
        const lower = text.toLowerCase();
        const first = ref ? byRef.get(ref) : byText.get(lower);
        const twice = first ?? (ref ? unrefd.get(lower) : undefined);
        if (twice) find('task-twice', twice, `${text}${first && ref ? ` (ref ${id})` : ''} ${n.path}`, more);
        if (ref && !byRef.has(ref)) byRef.set(ref, n.path);
        if (!byText.has(lower)) byText.set(lower, n.path);
        if (!ref && !unrefd.has(lower)) unrefd.set(lower, n.path);
      }
    }

    for (const n of notes.filter((x) => x.rows.length > t.noteLines)) find('note-long', n.path, '');
  }

  if (cadence === 'monthly') {
    for (const n of notes.filter((x) => x.folder === 'people' && !merged(x))) {
      let inLog = false;
      const dates: string[] = [];
      for (const r of n.rows) {
        if (/^#{1,2}\s/.test(r)) inLog = /^## Log\s*$/.test(r);
        const d = inLog ? r.match(/^\s*[-*+] (\d{4}-\d{2}-\d{2})/)?.[1] : undefined;
        if (d && isDate(d) && d <= date) dates.push(d);
      }
      // The latest Log line counts; the note's date or last edit only when it has none.
      const last = dates.sort().at(-1) ?? since(n);
      if (last < minus(date, t.quietPersonDays)) find('person-quiet', n.path, '');
    }
  }

  // An answer no stops the fix and the question for good. A name with a control character gets neither: it would
  // break the line of the Health block that names it. Nor does a change to a conflict copy, which the user merges.
  const copy = (f: Finding) => [f.path, f.check === 'duplicate' ? f.detail : '', ...(f.change ?? []).flatMap((c) => [c.op === 'move' ? c.from : c.path])]
    .some((p) => p && CONFLICT.test(basename(p)));
  for (const f of findings.filter((x) => answers[x.id] === 'no' || /[\0-\x1f\x7f]/.test(`${x.path}${x.detail}${x.ask ?? ''}`) || copy(x))) {
    delete f.fix;
    delete f.ask;
    if (answers[f.id] === 'no') f.answer = 'no';
  }
  // A finding answered no is the user's choice, so it counts for nothing and starts no streak.
  for (const f of findings) if (f.check !== 'links' && !f.answer) counts[f.check]++;

  // A check of lines under a heading (the task checks) that found something on this run and the three runs before it
  // that ran it, with the active packs whose `## Ingest` names the heading. A check of other things names no pack, so it
  // gets no line.
  const active = packs(templates).filter((p) => on.has(p.id))
    .map((p) => [p.id, readFileSync(join(templates, `${p.id}.md`), 'utf8').split(/^## /m).find((s) => s.startsWith('Ingest')) ?? '']);
  const streaks = Object.keys(counts).filter((c) => counts[c] > 0 && records.filter((r) => r.counts[c] !== undefined).slice(-3).filter((r) => r.counts[c] > 0).length === 3)
    .map((c) => ({
      check: c,
      headings: [...new Set(findings.filter((f) => f.check === c && f.heading).map((f) => f.heading as string))]
        .map((h) => ({ heading: h, packs: active.filter(([, text]) => text.includes(`\`## ${h}\``)).map(([id]) => id) })),
    }))
    .filter((s) => s.headings.length);

  return {
    date, cadence, notes: notes.length, inbox: inbox.size, counts, unreadable: unreadable.map((s) => s.replace(/[\0-\x1f\x7f]/g, '?')), notChecked,
    previous: Object.assign({}, ...records.map((r) => r.counts)), streaks, findings,
  };
}

// The one-line summary of a check.
export const summary = (r: Report) =>
  `${r.notes} notes checked (${r.cadence}), ${r.findings.length} findings, ${r.findings.filter((f) => f.fix).length} fixes without a yes, ${r.findings.filter((f) => f.ask).length} questions.`;

const q = JSON.stringify;
const dailyOf = (date: string) => `daily/${date}.md`;
// The Health lines of the day's note as a view write: under `### Health` of its first `## Review`.
// The core builds every Health line, undo data included: none is the agent's, so none is rewritten or screened.
const healthWrite = (date: string, lines: string[]): NoteWrite => ({ note: dailyOf(date), fresh: `# ${date}\n`, kind: 'view', view: 'Health', lines, screen: [] });

// The Health step of the daily run: the check, the fixes that need no yes (each a move of a processed inbox file to
// archive/<date>/, its own batch, all recorded in one commit), and the lines of `### Health`, which the review writes. A
// fix that fails is reported in the block and the run goes on. Returns the lines, the Done lines of the fixes made and
// the error of their commit when it failed.
export async function healthStep(home: string, vault: string, config: HealthConfig, templates: string, date: string, filed: string[], options: Options) {
  const r = check(vault, config, templates, { date, filed });
  const done: string[] = [];
  const failed: string[] = [];
  const counts = { ...r.counts };
  let moves = 0;
  for (const f of r.findings.filter((x) => x.fix === 'auto')) {
    try {
      for (const c of f.change ?? []) {
        if (c.op !== 'move') throw new Error('only a move is made without a yes');
        done.push(`- Done ${f.id}: moved ${q(c.from)} to ${q(await moveFile(home, vault, { from: c.from, date }, options))}`);
        moves++;
      }
      counts[f.check]--;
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
  const was = (c: string) => r.previous[c] ?? 0;
  const moved = Object.entries(counts).filter(([c, n]) => n !== was(c)).map(([c, n]) => `${c} ${n} (was ${was(c)})`);
  const asks = r.findings.filter((f) => f.ask);
  const copies = r.findings.filter((f) => f.check === 'conflict-copy');
  const shown = r.cadence === 'daily' ? asks.slice(0, 3) : asks;
  const left = r.inbox - moves;
  const end = `<!-- health ${JSON.stringify({ counts })} -->`;
  if (!done.length && !failed.length && !moved.length && !asks.length && !copies.length && !r.streaks.length && !r.unreadable.length) {
    return { lines: [`- Ok: ${r.notes.toLocaleString('en-US')} notes checked, ${left ? `inbox ${left} files` : 'inbox empty'}, nothing for you.`, end], done, uncommitted };
  }
  const pack = (h: { heading: string; packs: string[] }) => `## ${h.heading} (${h.packs.length ? `${h.packs.join(', ')} pack` : 'core'})`;
  const lines = [
    ...(moved.length ? [`- Moved: ${moved.join(', ')}.`] : []),
    ...done,
    ...failed.map((f) => `- Not fixed: ${f}.`),
    ...shown.map((f) => `- Ask ${f.id}: ${f.ask} Answer "${f.id} yes" or "${f.id} no".`),
    ...(asks.length > shown.length ? [`- ${asks.length - shown.length} more questions wait for the first run of the week.`] : []),
    // A control character in a name would split the line, and a split row could pose as an answer or a record.
    ...copies.map((f) => `- Conflict copy: ${f.path}, a second version of ${f.detail}; merge them by hand.`.replace(/[\0-\x1f\x7f]/g, '?')),
    ...r.streaks.map((s) => `- ${s.check} found something on 4 runs in a row${s.headings.length ? `; its lines sit under ${s.headings.map(pack).join(', ')}` : ''}.`),
    ...(r.unreadable.length || r.notChecked.length ? [`- Not checked: ${[...r.unreadable, ...r.notChecked].join('; ')}.`] : []),
    end,
  ];
  return { lines, done, uncommitted };
}

// The open question with the id, by a check of every kind on the date.
function question(vault: string, config: HealthConfig, templates: string, id: string, date: string) {
  if (!ID.test(id)) throw new Error(`a Health id is H- and 8 hex digits: ${id}`);
  const found = check(vault, config, templates, { date, all: true }).findings.filter((x) => x.id === id);
  if (found.length > 1) throw new Error(`${id} names ${found.length} findings and cannot be answered`);
  const f = found[0];
  if (!f?.ask || !f.change) throw new Error(`${id} is no open question`);
  return f.change;
}
// The hash of a file's bytes, read without following a link: a move's change holds the file it was computed with. A
// missing file has none; the move then refuses it.
function fileHash(vault: string, path: string) {
  let fd;
  try {
    fd = openSync(join(vault, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a file`);
    return createHash('sha256').update(readFileSync(fd)).digest('hex');
  } finally {
    closeSync(fd);
  }
}
// The changes and the bytes of each file a change moves, joined by NUL, so a yes makes the changes it computed.
const answerChange = (vault: string, id: string, changes: Change[]) =>
  [id, q(changes), ...changes.flatMap((c) => (c.op === 'move' ? [fileHash(vault, c.from)] : []))].join('\0');

// The changes a yes to the open question makes. It writes nothing.
export function previewAnswer(home: string, vault: string, config: HealthConfig, templates: string, id: string, date: string) {
  outsideVault(home, vault);
  return { id, date, changes: question(vault, config, templates, id, date) };
}

// Records the answer no to the open question under `### Health` of the day's note: an additive view line, no preview.
export async function answerNo(home: string, vault: string, config: HealthConfig, templates: string, id: string, date: string, options: Options) {
  question(vault, config, templates, id, date);
  await writeNotes(home, vault, 'view', [healthWrite(date, [`- ${id}: no`])], options);
  return [`recorded ${id}: no in ${dailyOf(date)}`];
}

// The answer yes, with `--yes`: makes the question's changes as the vault is then and records the answer with a
// Done line per change, the undo data, under `### Health` of `date`. A move is its own batch, followed by the record;
// front matter changes and the record are one batch, op `answer`, so one commit; a move gets its own commit before the
// record (commitMoves). Throws ConflictError, and changes nothing, for a question answered no or whose changes under the
// lock differ from those computed before it; an error after the record when the move's commit failed.
export async function answerYes(home: string, vault: string, config: HealthConfig, templates: string, id: string, date: string, options: Options) {
  outsideVault(home, vault);
  const changed = new ConflictError(`the question ${id} changed after it was read; run it again`);
  const no = new ConflictError(`refused: ${id} was answered no`);
  if (answeredNo(vault, id)) throw no;
  const changes = question(vault, config, templates, id, date);
  const change = answerChange(vault, id, changes);
  // Whether each note an add goes into had no front matter, which makes its Done line a whole block: checked again
  // under the lock, so the undo data fits the note the batch edits.
  const blocks = new Map<string, boolean>();
  const guard: Guard = {
    check: () => {
      if (answeredNo(vault, id)) throw no;
      if (answerChange(vault, id, question(vault, config, templates, id, date)) !== change) throw changed;
      for (const [path, block] of blocks) if ((frontMatter(readFileSync(join(vault, path), 'utf8').split('\n')) === null) !== block) throw changed;
    },
  };
  const record = [`- ${id}: yes`];
  const move = changes.find((c) => c.op === 'move');
  if (move) {
    if (changes.length > 1) throw new Error(`${id} moves a file and changes notes; answer it by hand`);
    // The record's place is checked before the move, so a move never lands without its Done line.
    await writeNotes(home, vault, 'view', [healthWrite(date, [...record, `- Done ${id}: moved ${q(move.from)} to ${q(move.from)}`])], { ...options, dryRun: true });
    const done = `- Done ${id}: moved ${q(move.from)} to ${q(await moveFile(home, vault, { from: move.from, date }, { ...options, guard }))}`;
    let uncommitted: Error | undefined;
    try {
      await commitMoves(home, vault, 1, date, options);
    } catch (error) {
      uncommitted = error as Error;
    }
    const also = uncommitted ? `; ${uncommitted.message}` : '';
    try {
      await writeNotes(home, vault, 'view', [healthWrite(date, [...record, done])], options);
    } catch (error) {
      throw new Error(`${done.slice(2)}, but the answer was not recorded: ${(error as Error).message}${also}`, { cause: error });
    }
    const out = [done.slice(2), `recorded ${id}: yes in ${dailyOf(date)}`];
    if (uncommitted) throw new Error(`${out.join('; ')}; but ${uncommitted.message}`, { cause: uncommitted });
    return out;
  }
  const writes: NoteWrite[] = [];
  const done: string[] = [];
  for (const c of changes) {
    if (c.op === 'move') continue;
    if (c.op === 'change') {
      writes.push({ note: c.path, kind: 'front', change: { from: c.from, to: c.to } });
      done.push(`- Done ${id}: changed ${q(c.from)} to ${q(c.to)} in ${q(c.path)}`);
      continue;
    }
    // A note without front matter gets a block, which its undo removes whole.
    const earlier = writes.some((w) => w.note === c.path);
    const text = readFileSync(join(vault, c.path), 'utf8');
    const block = !earlier && frontMatter(text.split('\n')) === null;
    if (!earlier) blocks.set(c.path, block);
    writes.push({ note: c.path, kind: 'front', change: { add: c.line } });
    done.push(`- Done ${id}: added ${q(block ? `---\n${c.line}\n---` : c.line)} to ${q(c.path)}`);
  }
  // The record and its undo data first: the batch writes notes in order, so a later note that fails leaves no change
  // without its Done line.
  await writeNotes(home, vault, 'answer', [healthWrite(date, [...record, ...done]), ...writes], { ...options, guard });
  return [...done.map((d) => d.slice(2)), `recorded ${id}: yes in ${dailyOf(date)}`];
}

// A Done line of `### Health`: the undo data of one change, its values as JSON strings.
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"';
const DONE = new RegExp(`^- Done (H-[0-9a-f]{8}): (?:moved (${QUOTED}) to (${QUOTED})|added (${QUOTED}) to (${QUOTED})|changed (${QUOTED}) to (${QUOTED}) in (${QUOTED}))\\s*$`);
type Step = { moved: string; to: string } | { added: string; path: string } | { from: string; to: string; path: string };

// The Health block rows of each daily note, oldest first. Each note is opened once, without following a link, and
// checked on the open file, so no other file is read than the one checked; a link or a folder is passed over.
function* dailyHealth(vault: string) {
  let names;
  try {
    names = readdirSync(join(vault, 'daily'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const name of names.filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort()) {
    let fd;
    try {
      fd = openSync(join(vault, 'daily', name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ELOOP') continue;
      throw error;
    }
    let text;
    try {
      if (!fstatSync(fd).isFile()) continue;
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
    yield { name, rows: healthRows(text.split(/\r?\n/)) };
  }
}

// Whether a Health block of daily/ holds the answer no to the question, on any day.
const answeredNo = (vault: string, id: string) =>
  [...dailyHealth(vault)].some(({ rows }) => rows.some((r) => ANSWER.exec(r)?.slice(1, 3).join(' ') === `${id} no`));

// The steps of the changes with the id, from the Done lines of the Health blocks of daily/, newest first.
function undoSteps(vault: string, id: string) {
  if (!ID.test(id)) throw new Error(`a Health id is H- and 8 hex digits: ${id}`);
  const steps: Step[] = [];
  for (const { name, rows } of dailyHealth(vault)) {
    for (const r of rows) {
      const m = r.match(DONE);
      if (m?.[1] !== id) continue;
      let parts;
      try {
        parts = m.slice(2).map((x) => (x === undefined ? x : JSON.parse(x) as unknown));
      } catch {
        throw new Error(`daily/${name}: a Done line of ${id} does not parse: ${q(r)}`);
      }
      if (!parts.every((x) => x === undefined || typeof x === 'string')) throw new Error(`daily/${name}: a Done line of ${id} does not parse: ${q(r)}`);
      const [movedFrom, movedTo, line, addedTo, from, to, changedIn] = parts as (string | undefined)[];
      if (movedFrom !== undefined && movedTo !== undefined) steps.push({ moved: movedFrom, to: movedTo });
      else if (line !== undefined && addedTo !== undefined) steps.push({ added: line, path: addedTo });
      else if (from !== undefined && to !== undefined && changedIn !== undefined) steps.push({ from, to, path: changedIn });
    }
  }
  if (steps.length === 0) throw new Error(`no change with the id ${id} in daily/`);
  return steps.reverse();
}
// Whether the front matter change of a Done line is in its note now. An added row or block is there unless the note
// lacks it; a changed value has not landed while the note holds its old rows. Any other state goes to the edit, which
// refuses a row the user changed.
function landed(vault: string, step: Step) {
  // A path that is not a plain one of the vault goes to the edit, which refuses it.
  if ('moved' in step || isAbsolute(step.path) || step.path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return true;
  let text;
  try {
    text = readFileSync(join(vault, step.path), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const rows = text.split('\n').map((r) => r.replace(/\r$/, ''));
  const fm = frontMatter(rows);
  if (fm === null) return false;
  if (!fm.ok) return true;
  const block = rows.slice(1, fm.end);
  const holds = (value: string) => {
    const want = value.split('\n');
    return block.some((_, i) => want.every((x, j) => block[i + j] === x));
  };
  if ('added' in step) return step.added.includes('\n') || holds(step.added);
  return !holds(step.from) || holds(step.to);
}

// The steps and the bytes of each file a step moves back, joined by NUL, so an undo moves back the files it computed.
const undoChange = (vault: string, id: string, steps: Step[]) =>
  [id, q(steps), ...steps.flatMap((step) => ('moved' in step ? [fileHash(vault, step.to)] : []))].join('\0');

// The reversal of each change with the id, newest first. It writes nothing.
export function previewUndo(home: string, vault: string, id: string, date: string) {
  outsideVault(home, vault);
  return { id, date, steps: undoSteps(vault, id) };
}

// Reverses each change with the id, with `--yes`, and records the answer no under `### Health` of `date`, so the change
// is not made again. The front matter reversals and the record are one batch, op `undo`; a move back is its own batch,
// and a move that fails is reported while the others still run. The moves back get one commit before the record
// (commitMoves); a failed one is reported too. A front matter row whose text changed since refuses
// the batch. Throws ConflictError, and changes nothing, when the steps under the lock differ from those computed before
// it.
export async function undo(home: string, vault: string, id: string, date: string, options: Options) {
  outsideVault(home, vault);
  const changed = new ConflictError(`the changes of ${id} changed after they were read; run it again`);
  const steps = undoSteps(vault, id);
  const change = undoChange(vault, id, steps);
  // The bytes of each file to move back, as the change just holds them.
  const hashes = new Map(steps.flatMap((step) => ('moved' in step ? [[step.to, fileHash(vault, step.to)]] : [])));
  // The first batch that passes its check under the lock may write, which changes the steps; later batches only check
  // that the file they move back is the one computed.
  let firstDone = false;
  const guard = (file?: { path: string; hash: string }): Guard => ({
    check: () => {
      if (file && fileHash(vault, file.path) !== file.hash) throw changed;
      if (!firstDone && undoChange(vault, id, undoSteps(vault, id)) !== change) throw changed;
      firstDone = true;
    },
  });
  const record = [`- ${id}: no`];
  const out: string[] = [];
  const fronts: NoteWrite[] = [];
  for (const step of steps) {
    if ('moved' in step) continue;
    let change: FrontChange;
    if ('added' in step) change = step.added.includes('\n') ? { block: step.added } : { remove: step.added };
    else change = { from: step.to, to: step.from };
    // A change that never landed, such as the second edit of a merge whose write failed, has nothing to reverse.
    if (!landed(vault, step)) continue;
    fronts.push({ note: step.path, kind: 'front', change });
    out.push(`reversed in ${step.path}`);
  }
  if (fronts.length === 0 && hashes.size === 0) throw new Error(`nothing of ${id} is left to reverse: none of its changes is in its note`);
  // The record's place is checked before a file moves back, so no move lands without the answer no.
  if (fronts.length === 0 && hashes.size > 0) await writeNotes(home, vault, 'view', [healthWrite(date, record)], { ...options, dryRun: true });
  if (fronts.length > 0) await writeNotes(home, vault, 'undo', [...fronts, healthWrite(date, record)], { ...options, guard: guard() });
  const failed: string[] = [];
  let back = 0;
  for (const step of steps) {
    if (!('moved' in step)) continue;
    try {
      const dest = await moveFile(home, vault, { from: step.to, back: step.moved }, { ...options, guard: guard({ path: step.to, hash: hashes.get(step.to) ?? '' }) });
      back++;
      out.push(`moved ${step.to} back to ${dest}`);
    } catch (error) {
      failed.push((error as Error).message);
    }
  }
  const problems = failed.length ? [`not reversed: ${failed.join('; ')}`] : [];
  try {
    await commitMoves(home, vault, back, null, options);
  } catch (error) {
    problems.push((error as Error).message);
  }
  if (back > 0 && fronts.length === 0) {
    try {
      await writeNotes(home, vault, 'view', [healthWrite(date, record)], options);
    } catch (error) {
      if (problems.length === 0) throw error;
      problems.push(`the answer was not recorded: ${(error as Error).message}`);
    }
  }
  if (problems.length) throw new Error(`${out.length ? `${out.join('; ')}; but ` : ''}${problems.join('; ')}`);
  return [...out, `recorded ${id}: no in ${dailyOf(date)}`];
}

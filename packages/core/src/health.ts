// The brain's hygiene check: finds decay in the vault without a model and changes nothing (check); `cvault check` reports
// its findings. The daily run (daily.ts) runs it, moves each inbox file a note already names as its source to the
// archive, the one change it makes, and writes `### Health` (healthStep).
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, type Stats, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type Front, frontMatter, unquote } from './front.ts';
import { commitMoves, moveFile, type Options } from './gateway.ts';
import { lastCommitted, uncommitted } from './git.ts';
import type { Config } from '@vault/schema';
import { keepsNoPersonalData, type Schema } from './schema.ts';
import { contacts } from './screen.ts';
import { profileOf } from './config.ts';
import { inboxFiles, localDate } from './inbox.ts';
import { parseLine } from './line.ts';
import { parse } from './note.ts';
import { unfenced } from './records.ts';
import { bare, levels } from './sections.ts';
import { coreFields } from './templates.ts';
import { DUE, isDate, uncomment } from './values.ts';

const THRESHOLDS = { inboxDays: 7, staleProjectDays: 90, staleNoteDays: 90, undatedTaskDays: 90, overdueTaskDays: 30, quietPersonDays: 180, noteLines: 1000 };
const DAILY = ['inbox-processed', 'inbox-old', 'conflict-copy', 'front-matter-broken', 'front-matter-missing', 'front-matter-value', 'duplicate', 'alias-twice', 'person-unknown'];
const WEEKLY = ['project-stale', 'task-undated', 'task-overdue', 'task-twice', 'note-long'];
const MONTHLY = ['person-quiet'];
// The checks of a vault that keeps no personal data, in place of the person checks.
const PERSONAL = ['person-note', 'contact-detail'];
const PERSON = ['person-unknown', 'person-quiet'];
// The checks of a team vault only, whatever the cadence.
const TEAM = ['note-stale', 'decision-owner'];
// The folders whose notes go stale in a team vault when no commit changes them.
const KNOWLEDGE = new Set(['projects', 'orgs', 'research']);
// The files the daily run reads in inbox/ and its folders; other dot files (.DS_Store) are not the user's.
export const INGEST = /\.(eml|msg|txt|md|json)$/i;
const RECORD = /^<!-- health (\{.*\}) -->\s*$/;
// The marker a sync tool puts before the extension of a conflict copy: Syncthing's `.sync-conflict-<date>-<time>-<device>`,
// and ` (<user>'s conflicted copy <date>)` of Dropbox and Nextcloud and ` (Conflicted copy <device> <time>)` of Obsidian
// Sync, whose device name may hold one pair of parentheses, each with a counter such as ` (1)` after it. Without it, the
// name is the note the copy belongs to.
export const CONFLICT = /(\.sync-conflict-[^./]*| \((?:[^()/]|\([^()/]*\))*conflicted copy(?:[^()/]|\([^()/]*\))*\)(?: \(\d+\))?)(?=\.[^./]*$|$)/i;

// A finding; `fix: 'auto'` marks a processed inbox file, which healthStep moves to the archive.
export type Finding = { id: string; check: string; path: string; detail: string; fix?: 'auto'; heading?: string | null };
export type Report = {
  date: string; cadence: 'daily' | 'weekly' | 'monthly'; notes: number; inbox: number; counts: Record<string, number>;
  unreadable: string[]; notChecked: string[]; previous: Record<string, number>;
  streaks: { check: string; headings: string[] }[]; findings: Finding[];
};
type Note = { path: string; folder: string; name: string; text: string; rows: string[]; fm: Front | { ok: false } | null; mtime: number };

const errorText = (error: unknown) => (error as NodeJS.ErrnoException).code ?? (error as Error).message;
const findingId = (check: string, path: string, detail: string) => `H-${createHash('sha256').update(`${check}\0${path}\0${detail}`).digest('hex').slice(0, 8)}`;
// The days are capped at 100,000 (about 270 years), so a huge threshold means never instead of an invalid date.
const minus = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - Math.min(days, 1e5) * 864e5).toISOString().slice(0, 10);
// Letters and digits of any script, lowercase and without accents; a name of none of them matches nothing.
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// A person or note as written in a field: [[name|shown]] or a plain name.
const target = (s: string) => unquote(s).replace(/^\[\[([^\]|#]*)[^\]]*\]\]$/, '$1').trim();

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
  if (!m || m[1] === undefined || m[2] === undefined) return r;
  const v = uncomment(m[2]);
  const q = quoteValue(v);
  return q === undefined ? undefined : `${m[1]}${q}${m[2].slice(v.length)}`;
}

const keysOf = (n: Note) => (n.fm?.ok ? n.fm.keys : undefined);
// A note a merge folded into another: left out of the checks that would report it again.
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

// The rows of a daily note that sit under `### Health` of a `## Review`, outside fenced code: only these hold the
// records of the runs, so a filed line elsewhere cannot pose as one.
export function healthRows(rows: string[]) {
  const health = inHealth(rows);
  return rows.filter((_, k) => health[k]);
}
// Per row, whether it is one of healthRows.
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
// A daily note whose Health block the runs read.
const dailyNote = (n: Note) => n.folder === 'daily' && n.path.split('/').length === 2 && isDate(n.name);

// The daily notes' records of earlier runs, in date order.
function history(notes: Note[], date: string) {
  const records: { date: string; counts: Record<string, number> }[] = [];
  for (const n of notes.filter((x) => dailyNote(x) && x.name <= date)) {
    for (const r of healthRows(n.rows).map((x) => x.replace(/\r$/, ''))) {
      const rec = r.match(RECORD)?.[1];
      if (rec !== undefined) {
        // A record the user edited out of shape counts as no record.
        try {
          const { counts } = JSON.parse(rec);
          if (counts && typeof counts === 'object' && Object.values(counts).every(Number.isFinite)) records.push({ date: n.name, counts });
        } catch {}
      }
    }
  }
  return records;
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

// The check of the vault by the plugin's templates folder `templates`. Options:
// date (YYYY-MM-DD, today by default), all (run every check, whatever the cadence), filed (the inbox paths this run
// filed and archived, whose names a source line may mean), noPersonal (the rule of a vault that keeps no personal
// data, keepsNoPersonalData), which reports each person note and contact detail in place of the person checks, and
// profile (the vault's, which adds the team checks).
export function check(
  vault: string, templates: string,
  {
    date = localDate(), all = false, filed = [] as string[], noPersonal = undefined as ReturnType<typeof keepsNoPersonalData>,
    profile = 'personal' as Config['profile'],
  } = {},
): Report {
  const t = THRESHOLDS;
  // unreadable: the entries a read failed on; notChecked adds the checks this run leaves out.
  const unreadable: string[] = [];
  const notChecked: string[] = [];
  const { files, notes } = walk(vault, unreadable);
  const records = history(notes, date);
  const monday = minus(date, (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7);
  const cadence = all ? 'monthly' : !records.some((r) => r.date >= `${date.slice(0, 8)}01`) ? 'monthly' : !records.some((r) => r.date >= monday) ? 'weekly' : 'daily';
  const run = [...DAILY, ...(cadence === 'daily' ? [] : WEEKLY), ...(cadence === 'monthly' ? MONTHLY : []), ...(profile === 'team' ? TEAM : [])]
    .filter((c) => !noPersonal || !PERSON.includes(c)).concat(noPersonal ? PERSONAL : []);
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
    for (const f of fields.filter((x) => x.every && !(x.name in fm.keys) && !derived)) find('front-matter-missing', n.path, f.name);
    const valued = fields.filter((x) => (x.list || x.date) && (x.every || x.folder === n.folder));
    for (const f of valued.filter((x) => x.name in fm.keys)) {
      const v = fm.keys[f.name];
      // An empty value or a list is outside a list of single values, and no case fix makes it fit.
      if (typeof v !== 'string') {
        find('front-matter-value', n.path, fm.raw[f.name] ?? '');
        continue;
      }
      if (!(f.date ? isDate(v) : f.list?.includes(v))) find('front-matter-value', n.path, `${f.name}: ${v}`);
    }
    // An unquoted [[link]], outside the keys above: quoting would not make their values fit. Obsidian shows it as no link.
    for (const [, raw] of Object.entries(fm.raw).filter(([k]) => !valued.some((x) => x.name === k))) {
      const from = raw.split('\n');
      if (from.every((r) => quoteRow(r) === r)) continue;
      find('front-matter-value', n.path, from.map((r) => r.trim()).filter(Boolean).join(' '));
    }
  }

  // Duplicate people and projects, and aliases on two notes. People notes count in any folder of people/, such as
  // people/<group>/; of projects/, the project notes, flat or of a folder project.
  const names = (n: Note) => [n.name, ...asList(keysOf(n)?.aliases)];
  const entity = { people: () => true, projects: projectNote };
  const mails = (n: Note) => new Set(n.text.toLowerCase().match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []);
  const pairs = new Set<string>();
  for (const folder of ['people', 'projects'] as const) {
    const group = notes.filter((n) => n.folder === folder && entity[folder](n) && !merged(n));
    for (const [i, a] of group.entries()) {
      for (const b of group.slice(i + 1)) {
        // The same name, or a name or alias of one among the other's, or a shared mail address.
        const ofB = new Set(names(b).map(norm).filter(Boolean));
        const mailed = [...mails(a)].some((m) => mails(b).has(m));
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

  // A person in owe, wait or people with no person note, in a vault that keeps person notes.
  const people = notes.filter((n) => n.folder === 'people');
  const open = people.filter((n) => !merged(n));
  const personNames = new Set(people.flatMap((n) => names(n).map(norm)));
  const seen = new Set<string>();
  for (const n of noPersonal ? [] : notes) {
    const persons = [...n.text.matchAll(/\[(?:owe|wait)::\s*((?:\[\[[^\]]*\]\]|[^\]])*)\]/g)].flatMap((m) =>
      m[1] === undefined ? [] : [target(m[1])],
    );
    for (const p of [...persons, ...asList(keysOf(n)?.people).map(target)]) {
      if (!norm(p) || personNames.has(norm(p)) || seen.has(norm(p))) continue;
      seen.add(norm(p));
      const first = norm(p.split(/\s+/)[0] ?? '');
      // The one person note of that first name, which the name may be meant for; else the note that names it.
      const guess = open.filter((x) => norm(x.name.split(/\s+/)[0] ?? '') === first);
      find('person-unknown', guess.length === 1 && guess[0] !== undefined ? guess[0].path : n.path, p);
    }
  }

  // The day a note without dated lines began: its front matter date, else the day it last changed.
  const since = (n: Note) => {
    const own = keysOf(n)?.date;
    return isDate(own) && own <= date ? own : localDate(n.mtime);
  };
  if (cadence !== 'daily') {
    // Active projects with no dated line for staleProjectDays, in the project note or another note of its folder.
    for (const n of notes.filter((x) => projectNote(x) && !merged(x) && keysOf(x)?.status === 'active')) {
      const own = n.path.split('/').length > 2 ? notes.filter((x) => x.path.startsWith(n.path.slice(0, n.path.lastIndexOf('/') + 1))) : [n];
      const dates = own.flatMap((x) => x.rows).filter((r) => /^\s*[-*+] /.test(r)).flatMap((r) => r.match(/\d{4}-\d{2}-\d{2}/g) ?? []).filter((d) => isDate(d) && d <= date);
      const last = dates.sort().at(-1) ?? since(n);
      if (last < minus(date, t.staleProjectDays)) find('project-stale', n.path, '');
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
        const m = level[k] === 0 ? r.match(/^\s*[-*+] \[[ /]\] (.*)/)?.[1] : undefined;
        if (m === undefined) continue;
        // A block id ends the line after its source, so it goes first.
        const body = m.replace(/\s+\^[0-9a-z]{7}\s*$/, '');
        const src = body.match(/\(source: ([^()]*)\)\s*$/)?.[1];
        const own = body.replace(/\s*\(source: [^()]*\)\s*$/, '');
        const when = own.match(DUE);
        const due = when && (when[1] ?? when[2]);
        const text = own.replace(DUE, '').replace(/\[[\w-]+::\s*(?:\[\[[^\]]*\]\]|[^\]])*\]/g, '').replace(/\s+/g, ' ').trim();
        const more = { heading };
        if (due && due < minus(date, t.overdueTaskDays)) find('task-overdue', n.path, text, more);
        const begun = src?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? (n.folder === 'daily' && isDate(n.name) ? n.name : null);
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

  // In a vault that keeps no personal data, each note of its person folder, and each line with a likely contact detail,
  // named by its kind and line number, never its text.
  if (noPersonal) {
    const fold = (name: string) => name.normalize('NFC').toLowerCase();
    for (const n of notes) {
      if (noPersonal.folder !== undefined && fold(n.folder) === fold(noPersonal.folder)) find('person-note', n.path, '');
      n.rows.forEach((row, i) => {
        for (const [kind, pattern] of contacts) if (pattern.test(row)) find('contact-detail', n.path, `${kind} on line ${i + 1}`);
      });
    }
  }

  if (cadence === 'monthly' && !noPersonal) {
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

  // In a team vault, each accepted decision under `## Decisions` that names no owner, by its line number: the list
  // lines and fields as records.ts reads them, outside fenced code and the source.
  if (profile === 'team') {
    for (const n of notes) {
      const note = parse(n.text);
      let line = (note.front?.lines.length ?? 0) + note.lines.length;
      for (const section of note.sections) {
        const at = ++line;
        line += section.lines.length;
        if (section.level !== 2 || section.title !== 'Decisions') continue;
        unfenced(section.lines).forEach((text, i) => {
          const parts = text === undefined ? undefined : parseLine(text);
          const accepted = parts?.indent === '' && parts.fields.status?.some((v) => v.trim() === 'accepted');
          if (accepted && !parts.fields.owner?.some((v) => v.trim() !== '')) find('decision-owner', n.path, `line ${at + 1 + i}`);
        });
      }
    }
  }

  // In a team vault, a project, org or research note whose last commit is 90 days old or more, from one git log; a note
  // with uncommitted changes is being worked on, and one never committed has no date.
  if (profile === 'team') {
    const last = lastCommitted(vault);
    const dirty = uncommitted(vault);
    const failed = !last.ok ? last.reason : !dirty.ok ? dirty.reason : undefined;
    if (failed !== undefined) {
      // A check that did not run has no count, as the checks of another cadence.
      notChecked.push(`note-stale (${failed})`);
      delete counts['note-stale'];
    } else if (last.ok && dirty.ok) {
      const open = new Set(dirty.paths);
      for (const n of notes.filter((x) => KNOWLEDGE.has(x.folder))) {
        const path = n.path.normalize('NFC');
        const committed = last.dates.get(path);
        if (committed && !open.has(path) && committed <= minus(date, t.staleNoteDays)) find('note-stale', n.path, committed);
      }
    }
  }

  // A name with a control character gets no fix: it would break the line of the Health block that names it. Nor does a
  // conflict copy, which the user merges.
  const copy = (f: Finding) => [f.path, f.check === 'duplicate' ? f.detail : ''].some((p) => p && CONFLICT.test(basename(p)));
  for (const f of findings.filter((x) => /[\0-\x1f\x7f]/.test(`${x.path}${x.detail}`) || copy(x))) delete f.fix;
  for (const f of findings) if (f.check !== 'links') counts[f.check] = (counts[f.check] ?? 0) + 1;

  // A check of lines under a heading (the task checks) that found something on this run and the three runs before it
  // that ran it, with the headings holding its lines.
  const streaks = Object.keys(counts).filter((c) => (counts[c] ?? 0) > 0 && records.filter((r) => r.counts[c] !== undefined).slice(-3).filter((r) => (r.counts[c] ?? 0) > 0).length === 3)
    .map((c) => ({
      check: c,
      headings: [...new Set(findings.filter((f) => f.check === c && f.heading).map((f) => f.heading as string))],
    }))
    .filter((s) => s.headings.length);

  return {
    date, cadence, notes: notes.length, inbox: inbox.size, counts, unreadable: unreadable.map((s) => s.replace(/[\0-\x1f\x7f]/g, '?')),
    notChecked: notChecked.map((s) => s.replace(/[\0-\x1f\x7f]/g, '?')),
    previous: Object.assign({}, ...records.map((r) => r.counts)), streaks, findings,
  };
}

// The one-line summary of a check.
export const summary = (r: Report) =>
  `${r.notes} notes checked (${r.cadence}), ${r.findings.length} findings.`;

const q = JSON.stringify;

// The Health step of the daily run: the check, the one fix it makes (each processed inbox file moved to archive/<date>/,
// its own batch, all recorded in one commit), and the lines of `### Health`, which the review writes. Every other
// finding is reported only: `cvault check` lists them, and the Ok line of a run with nothing else to say names their count.
// A fix that fails is reported in the block and the run goes on. Returns the lines, the Done lines of the fixes made and
// the error of their commit when it failed.
export async function healthStep(
  schema: Schema, home: string, vault: string, templates: string, date: string, filed: string[], options: Options,
) {
  const r = check(vault, templates, { date, filed, noPersonal: keepsNoPersonalData(schema, profileOf(home)) });
  const done: string[] = [];
  const failed: string[] = [];
  const counts = { ...r.counts };
  let moves = 0;
  for (const f of r.findings.filter((x) => x.fix === 'auto')) {
    try {
      done.push(`- Done ${f.id}: moved ${q(f.path)} to ${q(await moveFile(schema, home, vault, { from: f.path, date }, options))}`);
      moves++;
      counts[f.check] = (counts[f.check] ?? 0) - 1;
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
  const copies = r.findings.filter((f) => f.check === 'conflict-copy');
  const left = r.inbox - moves;
  const open = r.findings.length - moves;
  const end = `<!-- health ${JSON.stringify({ counts })} -->`;
  if (!done.length && !failed.length && !moved.length && !copies.length && !r.streaks.length && !r.unreadable.length) {
    const found = open ? `${open} finding${open === 1 ? '' : 's'} (cvault check lists them)` : 'nothing for you';
    return { lines: [`- Ok: ${r.notes.toLocaleString('en-US')} notes checked, ${left ? `inbox ${left} files` : 'inbox empty'}, ${found}.`, end], done, uncommitted };
  }
  const lines = [
    ...(moved.length ? [`- Moved: ${moved.join(', ')}.`] : []),
    ...done,
    ...failed.map((f) => `- Not fixed: ${f}.`),
    // A control character in a name would split the line, and a split row could pose as a record.
    ...copies.map((f) => `- Conflict copy: ${f.path}, a second version of ${f.detail}; merge them by hand.`.replace(/[\0-\x1f\x7f]/g, '?')),
    ...r.streaks.map((s) => `- ${s.check} found something on 4 runs in a row${s.headings.length ? `; its lines sit under ${s.headings.map((h) => `## ${h} (core)`).join(', ')}` : ''}.`),
    ...(r.unreadable.length || r.notChecked.length ? [`- Not checked: ${[...r.unreadable, ...r.notChecked].join('; ')}.`] : []),
    end,
  ];
  return { lines, done, uncommitted };
}

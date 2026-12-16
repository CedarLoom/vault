// The daily run. The agent reads inbox/ and its folders and writes a plan; applyPlan checks it whole, then writes its
// lines through the gateway as one batch (op `plan`, one commit), moves each planned file to archive/<date>/, runs the
// Health step and writes the review. The plan is a JSON object; every key but files[].file and files[].source is
// optional. A file that duplicates lists is planned as { "file": "<path in inbox/>", "duplicate": true }: it is archived
// unread and counted in the review.
//   { "files": [{ "file": "<path in inbox/, such as web-shop/a.txt>", "source": "<source in the core's form>",
//                 "add": [{ "note": "projects/<name>.md", "heading": "Tasks", "lines": ["- [ ] ..."] }],
//                 (a note is projects/<name>.md, projects/<name>/<name>.md, people/[<group>/]<name>.md or daily/<date>.md)
//                 "meetings": [{ "date": "YYYY-MM-DD", "time": "HH:MM", "title": "...", "lines": ["- ..."] }],
//                 "fixes": [{ "slug": "<slug>", "error": "<exact error text>", "lines": ["- ..."] }] }],
//     "conflicts": [{ "note": "<path in the vault>", "rule": "<rule>" }] }
import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type Addition, commitMoves, ConflictError, inboxFolder, moveFile, type NoteWrite, type Options, outsideVault, textsOf, writeNotes } from './gateway.ts';
import { CONFLICT, healthStep, INGEST } from './health.ts';
import { inboxFiles, isGeneral, mdFiles, mergedAway, named, projectNotes, projectShaped } from './inbox.ts';
import { audit, skip } from './rules.ts';
import { loadSchema } from './schema.ts';
import { holds, rules as readRules } from './screen.ts';
import { fenced, rowsOf } from './sections.ts';
import { isDate } from './values.ts';
import { findTranscript } from './vault.ts';

// The headings of templates/core.md the plan may add lines under, by note folder, with the record kind of each; the
// `Working with` lines of a people note are a view. Meetings go through meetings, the review is the run's.
const HEADINGS: Record<string, Record<string, string>> = {
  projects: { Log: 'log', Tasks: 'task', Decisions: 'decision', Wins: 'achievement', Commitments: 'commitment' },
  people: { 'Working with': 'Working with', Log: 'log' },
  daily: { Wins: 'achievement', Commitments: 'commitment' },
};
// The most characters of one string of the plan: a line, a note path or a file name.
const LINE_MAX = 4000;
const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
const PLAN_KEYS = new Set(['files', 'conflicts']);

// The hash of a file's content with line endings, a BOM, trailing blanks and Unicode normalization evened out, so a
// re-export or a copy saved on another system matches. Bytes that are not UTF-8, such as a .msg, hash as they are.
// Content that is empty once evened out has no hash: a blank or empty file is read like any other. Each blank run is
// matched from its start only, so a long run in untrusted content takes linear time.
function contentHash(bytes: Buffer) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return createHash('sha256').update(bytes).digest('hex');
  }
  text = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/(?<![ \t])[ \t]+$/gm, '').replace(/(?<!\n)\n+$/, '');
  return text ? createHash('sha256').update(text).digest('hex') : null;
}

// The hashes of the files the daily run filed, each with its path in the vault, in the config folder `home` as
// filed-hashes.txt: outside the vault, so they are neither synced nor indexed with the notes. A row that is no hash
// matches nothing. The user may edit it. A row counts only while its file is in the vault, so a vault restored to before
// a run files that content again. A filed file gets a row with its inbox path before its archive move and one with its
// archived path after, as the moves' commit names no file: a file that a failed or cut-off move left in inbox/ is then
// planned as a duplicate, archived unread, rather than filed twice.
const hashFile = (home: string) => join(home, 'filed-hashes.txt');

// Appends a row; a store whose last row lacks its newline, as an editor may save it, gets one first.
function storeHash(home: string, hash: string, path: string) {
  let text = '';
  try {
    text = readFileSync(hashFile(home), 'utf8');
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error;
  }
  appendFileSync(hashFile(home), `${text && !text.endsWith('\n') ? '\n' : ''}${hash}\t${path.replace(/[\t\r\n]/g, ' ')}\n`, { mode: 0o600 });
}

function filedHashes(home: string, vault: string) {
  let text;
  try {
    text = readFileSync(hashFile(home), 'utf8');
  } catch (error) {
    if (code(error) === 'ENOENT') return new Map<string, string>();
    throw error;
  }
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).map((r) => r.split('\t'));
  const last = new Map(rows.map(([hash], i) => [hash, i]));
  const known = new Map<string, string>();
  for (const [i, [hash, path = '']] of rows.entries()) {
    if (hash === undefined) continue;
    // An inbox row with a later row of its hash was moved, so a file restored to that path is not its own duplicate.
    if (path.startsWith('inbox/') && (last.get(hash) ?? -1) > i) continue;
    if (/^[0-9a-f]{64}$/.test(hash) && !known.has(hash) && path && lstatSync(join(vault, path), { throwIfNoEntry: false })?.isFile()) known.set(hash, path);
  }
  return known;
}

// Whether a sync conflict copy of the file is in the inbox: both stay there until the user merges them.
const hasCopy = (inbox: string[], file: string) => inbox.some((f) => f !== file && CONFLICT.test(basename(f)) && f.replace(CONFLICT, '') === file);

// The inbox files the daily run reads, in name order, whose content was filed before or matches an earlier one of
// them, each as the JSON ["<file>", "<archived path or inbox/<earlier file>>"], so no name splits a row. Yields the Error
// of a file it cannot read, and the list goes on.
export function* duplicates(home: string, vault: string): Generator<string | Error> {
  const inbox = inboxFiles(vault).filter((f) => INGEST.test(f));
  const seen = filedHashes(home, vault);
  for (const file of inbox.filter((f) => !CONFLICT.test(basename(f)) && !hasCopy(inbox, f)).sort()) {
    let hash;
    try {
      hash = contentHash(readFileSync(join(vault, 'inbox', file)));
    } catch (error) {
      yield new Error(`${file} not checked: ${(error as Error).message}`);
      continue;
    }
    const earlier = hash && seen.get(hash);
    if (earlier) yield JSON.stringify([file, earlier]);
    else if (hash) seen.set(hash, `inbox/${file}`);
  }
}

// The inbox session pointers without a transcript path whose transcript is found, each as the JSON ["<file>",
// "<transcript>"]. A .json file that is no pointer is left out; yields the Error of a file it cannot read, and the list
// goes on.
export function* transcripts(vault: string): Generator<string | Error> {
  for (const file of inboxFiles(vault).filter((f) => /\.json$/i.test(f)).sort()) {
    try {
      const p = JSON.parse(readFileSync(join(vault, 'inbox', file), 'utf8'));
      const path = p?.session_id !== undefined && p.transcript_path === null ? findTranscript(p.agent, p.session_id) : null;
      if (path) yield JSON.stringify([file, path]);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      yield new Error(`${file} not checked: ${(error as Error).message}`);
    }
  }
}

function oneLine(value: unknown, what: string) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value)) throw new Error(`${what} must be one non-empty line`);
  // A bound on the length keeps the checks of the line fast, such as the source patterns that scan from each `(source: `.
  if (value.length > LINE_MAX) throw new Error(`${what} holds ${value.length} characters: at most ${LINE_MAX}`);
  return value.trim();
}

// A list line for a note: an open task line under Tasks and Commitments, else a line that may not turn into a task.
// The source is the run's to add, and a due or completion date must be a real date, so Health and queries read it.
function line(value: unknown, what: string, task = false) {
  const text = oneLine(value, what);
  if (!text.startsWith('- ')) throw new Error(`${what} must start with "- "`);
  if (task && !/^- \[ \] \S/.test(text)) throw new Error(`${what} must be an open task "- [ ] ..."`);
  if (!task && /^- \[.\]/.test(text)) throw new Error(`${what} may not start with a checkbox`);
  if (/\(source:/i.test(text)) throw new Error(`${what} holds a source: the run adds it`);
  for (const [, key, rawValue] of text.matchAll(/\[(due|completion)::([^\]]*)\]/g)) {
    const date = (rawValue ?? '').trim();
    if (!isDate(date)) throw new Error(`${what} has ${key}:: ${date}: it must be a date YYYY-MM-DD`);
  }
  return text;
}

function list(value: unknown, what: string): unknown[] {
  const items = value ?? [];
  if (!Array.isArray(items)) throw new Error(`${what} must be an array`);
  return items;
}

const lines = (value: unknown, what: string, task?: boolean) => {
  const items = list(value, what);
  if (!items.length) throw new Error(`${what} must hold at least one line`);
  return items.map((l, k) => line(l, `${what}[${k}]`, task));
};

type Entry = { at: string; file: string; folder: string | null; hash: string | null; duplicate?: true; writes: NoteWrite[] };
export type Plan = {
  files: Entry[]; conflicts: [string, string][];
};

// Checks the whole plan before anything is written, so a bad plan changes nothing. Each file entry becomes its note
// writes: record lines as append writes, `Working with` lines as a view, meetings as meeting writes and fix notes as
// create writes, each line ending with the entry's source.
export function checkPlan(home: string, vault: string, plan: unknown): Plan {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('the plan must be a JSON object');
  const given = plan as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (!PLAN_KEYS.has(key)) throw new Error(`unknown plan key: ${key}; a plan holds only files and conflicts`);
  }
  // The files the rules screen covers, so the daily run takes no file it passed over, such as a symlink or one in skipped/.
  const inbox = inboxFiles(vault);
  const seen = new Set<string>();
  const slugs = new Set<string>();
  // A project or person note by its name: the note the plan names by its path, else the note of that name, a merged
  // note only when no other has the name, else the path the plan first gave that name, else the path as given, so no
  // name gets a second note in another folder. A name of two stored notes must be given by its path. A note in a folder
  // that is no real folder, such as a symlink that could lead out of the vault, is refused.
  const people = lstatSync(join(vault, 'people'), { throwIfNoEntry: false })?.isDirectory()
    ? mdFiles(vault, 'people').filter((n) => n.file).map((n) => n.path) : [];
  const stored = { projects: projectNotes(vault), people: people.filter((p) => !mergedAway(join(vault, 'people', p))) };
  const all = { projects: projectShaped(vault), people };
  const planned = new Map<string, string>();
  const resolve = (dir: 'projects' | 'people', name: string, path: string) => {
    const nfc = (s: string) => s.normalize('NFC');
    const own = (paths: string[]) => paths.find((p) => p === path.slice(dir.length + 1)) ?? paths.find((p) => nfc(p) === nfc(path.slice(dir.length + 1)));
    const same = stored[dir].filter((p) => nfc(basename(p, '.md')) === nfc(name));
    if (!own(stored[dir]) && same.length > 1) throw new Error(`${path} names ${same.map((p) => `${dir}/${p}`).join(' and ')}: name the note by its path`);
    const at = own(stored[dir]) ?? named(stored[dir], name) ?? own(all[dir]) ?? named(all[dir], name);
    const key = `${dir}/${name.normalize('NFC')}`;
    const note = at ? `${dir}/${at}` : planned.get(key) ?? path;
    planned.set(key, note);
    const sub = note.split('/').slice(0, -1).join('/');
    if (sub !== dir && lstatSync(join(vault, sub), { throwIfNoEntry: false })?.isDirectory() === false) throw new Error(`${sub} is not a plain folder (a symlink?); refusing to write ${note}`);
    return note;
  };
  const entries = list(given.files, 'files');
  // The notes the plan adds to, so an entry of an inbox folder without a project line still gets the form the plan asks.
  const asked = new Set(entries.flatMap((e) => (Array.isArray((e as { add?: unknown })?.add) ? (e as { add: unknown[] }).add : []))
    .map((a) => (a as { note?: unknown })?.note).filter((n): n is string => typeof n === 'string').map((n) => n.normalize('NFC')));
  const files = entries.map((raw, i): Entry => {
    const at = `files[${i}]`;
    if (!raw || typeof raw !== 'object') throw new Error(`${at} must be an object`);
    const entry = raw as Record<string, unknown>;
    const given = oneLine(entry.file, `${at}.file`);
    // The listed name, exactly or else in any Unicode normalization: macOS ignores it in names, and an agent may write
    // either form.
    const file = inbox.find((f) => f === given) ?? inbox.find((f) => f.normalize('NFC') === given.normalize('NFC'));
    if (!file || !INGEST.test(file) || seen.has(file)) {
      throw new Error(`${at}.file is not a .eml, .msg, .txt, .md or .json file in inbox/ or one of its folders, or named twice: ${given}`);
    }
    seen.add(file);
    if (inboxFolder(`inbox/${file}`) === undefined) throw new Error(`${at}.file has a name the daily run cannot move to the archive, such as one with a backslash or a control character; rename it: ${given}`);
    if (CONFLICT.test(basename(file))) throw new Error(`${at}.file is a sync conflict copy: it stays in inbox/ until you merge it: ${given}`);
    // The original stays too, so the copy's line names a file the user finds, and a merged copy is not filed a second time.
    if (hasCopy(inbox, file)) throw new Error(`${at}.file has a sync conflict copy in inbox/: both stay until you merge them: ${given}`);
    // A file in a project folder belongs to that project: its project lines go to its project note alone, flat or in a
    // folder, as the note is stored, or else as the folder is, so Linux, which keeps both Unicode normalizations apart,
    // gets no second note. A new project gets the folder form when the plan names it so, else the flat one.
    const folder = file.includes('/') ? file.slice(0, file.indexOf('/')) : null;
    const form = folder && asked.has(`projects/${folder}/${folder}.md`.normalize('NFC')) ? `projects/${folder}/${folder}.md` : `projects/${folder}.md`;
    const project = folder && !isGeneral(folder) ? resolve('projects', folder, form) : null;
    const hash = contentHash(readFileSync(join(vault, 'inbox', file)));
    if (entry.duplicate !== undefined) {
      if (entry.duplicate !== true || Object.keys(entry).some((k) => k !== 'file' && k !== 'duplicate')) throw new Error(`${at} must be { "file": "...", "duplicate": true } or a file to file: ${given}`);
      return { at, file, folder, hash, duplicate: true, writes: [] };
    }
    const source = oneLine(entry.source, `${at}.source`);
    if (/[()]/.test(source)) throw new Error(`${at}.source may not hold parentheses: it ends each line as (source: ...)`);
    const sourced = (ls: string[]) => ls.map((l) => `${l} (source: ${source})`);
    const adds = list(entry.add, `${at}.add`).map((raw, j): NoteWrite => {
      const w = `${at}.add[${j}]`;
      const a = (raw ?? {}) as Record<string, unknown>;
      const note = oneLine(a.note, `${w}.note`);
      // A note one folder down: a folder project's note, or a person in a group folder.
      const m = note.match(/^(projects|people|daily)\/(?:([^/\\]+)\/)?([^/\\]+)\.md$/);
      if (CONFLICT.test(basename(note))) throw new Error(`${w}.note is a sync conflict copy: merge it by hand: ${note}`);
      const dir = m?.[1] as 'projects' | 'people' | 'daily' | undefined;
      const group = m?.[2];
      const name = m?.[3];
      if (dir === undefined || name === undefined || [group, name].some((s) => s?.startsWith('.')) || (group !== undefined && (dir === 'daily' || (dir === 'projects' && group.normalize('NFC') !== name.normalize('NFC'))))) {
        throw new Error(`${w}.note must be projects/<name>.md, projects/<name>/<name>.md, people/<name>.md, people/<group>/<name>.md or daily/<date>.md: ${note}`);
      }
      if (dir === 'daily' && !isDate(name)) throw new Error(`${w}.note must name a date YYYY-MM-DD: ${note}`);
      const target = dir === 'daily' ? note : resolve(dir, name, note);
      if (dir === 'projects' && project && target.normalize('NFC') !== project.normalize('NFC')) throw new Error(`${w}.note: a file in inbox/${folder}/ files into ${project}: ${note}`);
      const heading = oneLine(a.heading, `${w}.heading`);
      const dirHeadings = HEADINGS[dir];
      const kind = dirHeadings !== undefined && Object.hasOwn(dirHeadings, heading) ? dirHeadings[heading] : undefined;
      if (kind === undefined) throw new Error(`${w}.heading must be one of ${Object.keys(dirHeadings ?? {}).join(', ')} in ${dir}/: ${heading}`);
      const texts = sourced(lines(a.lines, `${w}.lines`, heading === 'Tasks' || heading === 'Commitments'));
      const at2 = dir === 'projects' && project ? project : target;
      const fresh = `# ${name}\n`;
      if (kind === 'Working with') return { note: at2, fresh, kind: 'view', view: 'Working with', lines: texts };
      return { note: at2, fresh, kind: 'append', additions: texts.map((text): Addition => ({ kind, text })) };
    });
    const meetings = list(entry.meetings, `${at}.meetings`).map((raw, j): NoteWrite => {
      const w = `${at}.meetings[${j}]`;
      const mt = (raw ?? {}) as Record<string, unknown>;
      if (!isDate(mt.date)) throw new Error(`${w}.date must be a date YYYY-MM-DD`);
      if (typeof mt.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(mt.time)) throw new Error(`${w}.time must be HH:MM`);
      const title = oneLine(mt.title, `${w}.title`);
      return { note: `daily/${mt.date}.md`, fresh: `# ${mt.date}\n`, kind: 'meeting', heading: `### ${mt.time} ${title}`, lines: sourced(lines(mt.lines, `${w}.lines`)) };
    });
    const fixes = list(entry.fixes, `${at}.fixes`).map((raw, j): NoteWrite => {
      const w = `${at}.fixes[${j}]`;
      const fx = (raw ?? {}) as Record<string, unknown>;
      if (typeof fx.slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(fx.slug) || slugs.has(fx.slug)) {
        throw new Error(`${w}.slug must be lowercase letters, digits and hyphens, and named once: ${String(fx.slug)}`);
      }
      slugs.add(fx.slug);
      const note = `research/fix-${fx.slug}.md`;
      const text = `# ${oneLine(fx.error, `${w}.error`)}\n\n${sourced(lines(fx.lines, `${w}.lines`)).join('\n')}\n`;
      // A fix note is written once: one that starts with this text is left as it is (a rerun), one with other text is
      // refused.
      let before = null;
      try {
        before = readFileSync(join(vault, note), 'utf8');
      } catch (error) {
        if (code(error) !== 'ENOENT') throw error;
      }
      if (before !== null && !before.startsWith(text)) throw new Error(`${w}: ${note} exists with other text; pick another slug`);
      return { note, kind: 'create', text };
    });
    return { at, file, folder, hash, writes: [...adds, ...meetings, ...fixes] };
  });
  // The same content is filed once: a file whose content was filed before, or that another entry files, is a duplicate.
  const known = filedHashes(home, vault);
  const filing = new Map<string, string>();
  for (const f of files.filter((x) => !x.duplicate && x.hash)) {
    const hash = f.hash as string;
    if (known.has(hash)) throw new Error(`${f.at}.file holds the content of ${known.get(hash)}, filed before: plan it as a duplicate: ${f.file}`);
    if (filing.has(hash)) throw new Error(`${f.at}.file holds the same content as ${filing.get(hash)}: plan it as a duplicate: ${f.file}`);
    filing.set(hash, f.file);
  }
  for (const f of files.filter((x) => x.duplicate && !(x.hash && (known.has(x.hash) || filing.has(x.hash))))) {
    throw new Error(`${f.at}.file is no duplicate: its content was not filed before and no entry of the plan files it: ${f.file}`);
  }
  const conflicts = list(given.conflicts, 'conflicts').map((raw, k): [string, string] => {
    const c = (raw ?? {}) as Record<string, unknown>;
    const note = oneLine(c.note, `conflicts[${k}].note`);
    // Written as the link [note](<../note>), so it may not hold the characters that end either part.
    if (/[\\<>[\]]/.test(note) || !note.endsWith('.md') || note.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
      throw new Error(`conflicts[${k}].note must be a .md path inside the vault: ${note}`);
    }
    // A note of the vault or of this plan: the review prints its path unscreened, as the rule may hold a term the screen
    // skips, and a name the plan makes is screened when its note is created.
    if (!lstatSync(join(vault, note), { throwIfNoEntry: false })?.isFile() && !files.some((f) => f.writes.some((w) => w.note === note))) {
      throw new Error(`conflicts[${k}].note is no note of the vault or of this plan: ${note}`);
    }
    return [note, oneLine(c.rule, `conflicts[${k}].rule`)];
  });
  return { files, conflicts };
}

// A possible rule conflict as the review writes it: the note's link, and the rule or the kind of secret it may hold.
const conflictLine = ([note, rule, secret]: string[]) =>
  `- [${note}](<../${note}>): ${secret ? `${rule} may hold a secret: ${secret} (source: cvault rules audit)` : `${rule} (source: rules.md)`}`;

// The review as the lines of a view write: the possible rule conflicts that the audit finds or the plan names, the
// likely secrets the audit finds, the duplicates archived unread, and the Health block. The screen reads the rule names
// that are not headings of rules.md; the audit's rows and the names of the duplicates come from what the vault already
// holds.
function review(home: string, vault: string, plan: Plan, healthLines: string[]) {
  // A parenthesis in a name could pose as a (source: ...) that the Health step takes for a filed file, a bracket or
  // angle bracket as a link or a comment, and a control character would split the line.
  const known = filedHashes(home, vault);
  const name = (s: string) => s.replace(/[\0-\x1f\x7f()[\]<>]/g, '?');
  const dups = plan.files.filter((f) => f.duplicate).map((f) => `${name(f.file)}, same as ${name((f.hash && known.get(f.hash)) ?? '?')}`);
  const duplicateLines = dups.length ? [`- ${dups.length} inbox file${dups.length > 1 ? 's' : ''} held content filed before, archived unread: ${dups.join('; ')}.`] : [];
  const audited = [...audit(vault)].filter((row): row is string[] => !(row instanceof Error));
  const headings = new Set(readRules(vault).map((r) => r.heading));
  const conflicts = [...new Map([...audited, ...plan.conflicts].map((row) => [row.join('\t'), conflictLine(row)])).values()];
  const blocks: [string, string[]][] = [
    ['Possible rule conflicts', conflicts], ['Duplicates', duplicateLines], ['Health', healthLines],
  ];
  const out = blocks.flatMap(([title, ls]) => [`### ${title}`, '', ...(ls.length ? ls : ['- None']), '']);
  out.pop();
  const screen = plan.conflicts.filter(([, rule]) => !headings.has(rule)).map(conflictLine);
  return { lines: out, screen: [...new Set(screen)] };
}

// `cvault daily apply`: checks the plan whole, then writes its lines and each new project note's Tasks embed in Home.md as
// one batch (op `plan`), moves each planned file to archive/<date>/ (a file of inbox/<folder>/ to
// archive/<date>/<folder>/), duplicates last, or a file a Skip: term marks to inbox/skipped/, records the archive moves
// in one commit (commitMoves), runs the Health step and writes the review to daily/<date>.md. Yields each
// line to print as its step is done, and the Error of a part left out, such as a Home.md entry, while the run goes on.
// A run that stops after the batch leaves the files it did not move in inbox/, each with its hash stored, so a rerun
// refuses to file one again and takes it only as a duplicate.
export async function* applyPlan(home: string, vault: string, templates: string, raw: unknown, date: string, options: Options) {
  outsideVault(home, vault);
  const schema = loadSchema(vault);
  const checked = checkPlan(home, vault, raw);
  const name = `daily/${date}.md`;
  // Preflight the Review view and daily target before any write or archive move, so an incompatible schema changes nothing.
  await writeNotes(schema, home, vault, 'view', [{ note: name, fresh: `# ${date}\n`, kind: 'view', view: 'Review', lines: [], screen: [] }], { ...options, dryRun: true });
  // The review is appended at the end, where a code fence that never closes would hide its Health block from later runs.
  let day = '';
  try {
    day = readFileSync(join(vault, name), 'utf8');
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error;
  }
  if (fenced(rowsOf(day))) throw new Error(`${name} ends inside a code fence that never closes; close it and run again`);
  const exists = (note: string) => lstatSync(join(vault, note), { throwIfNoEntry: false })?.isFile() ?? false;
  // A Skip: term, written either way (rules.ts), marks a whole message: a file whose planned lines, or the first line
  // of a note it creates, hold one goes to inbox/skipped/ whole in every format, and so does a duplicate of it. The
  // batch's drop leaves out a likely secret, and a term in a conflict line, in a note path or a
  // Home.md entry. The plan goes on without them, and without a conflict on a note only they write.
  const marked = new Map<Entry, string>();
  const ruleSet = readRules(vault);
  for (const f of checked.files.filter((x) => !x.duplicate)) {
    const texts = f.writes.flatMap((w) => [...textsOf(w), ...(w.fresh !== undefined && !exists(w.note) ? [w.fresh.replace(/\n$/, '')] : [])]);
    const rule = ruleSet.find((r) => r.terms.some((term) => texts.some((text) => holds(text, term))));
    if (rule) marked.set(f, rule.heading);
  }
  for (const f of checked.files.filter((x) => x.duplicate)) {
    const twin = [...marked].find(([other]) => f.hash !== null && other.hash === f.hash);
    if (twin) marked.set(f, twin[1]);
  }
  const files = checked.files.filter((f) => !marked.has(f));
  const kept = (note: string) => exists(note) || files.some((f) => f.writes.some((w) => w.note === note));
  const plan: Plan = {
    files, conflicts: checked.conflicts.filter(([note]) => kept(note)),
  };
  const writes = plan.files.flatMap((f) => f.writes);
  // A project note the plan creates gets its Tasks embed in Home.md.
  const created = [...new Set(writes.filter((w) => w.note.startsWith('projects/') && !lstatSync(join(vault, w.note), { throwIfNoEntry: false })).map((w) => w.note))];
  const home_ = created.map((note): NoteWrite => ({ note: 'Home.md', kind: 'home', project: note.slice('projects/'.length, -'.md'.length) }));
  // A line the screen finds is left out and reported, and the run goes on.
  const { changed, skipped } = await writeNotes(schema, home, vault, 'plan', [...writes, ...home_], { ...options, drop: true });
  for (const f of plan.files) for (const note of new Set(f.writes.map((w) => w.note))) if (changed.includes(note)) yield `added ${f.file} to ${note}`;
  const homeText = changed.includes('Home.md') ? readFileSync(join(vault, 'Home.md'), 'utf8') : '';
  for (const note of created) if (homeText.includes(`![[${note.slice(0, -'.md'.length)}#Tasks]]`)) yield `Tasks embed of ${note} in Home.md`;
  for (const message of skipped) yield new Error(message);
  const archived: string[] = [];
  // When a move stops the run, the files moved before it still get their commit; the move's error is thrown after it.
  let stopped: { error: unknown } | undefined;
  try {
    for (const f of [...checked.files.filter((x) => !x.duplicate), ...checked.files.filter((x) => x.duplicate)]) {
      const rule = marked.get(f);
      if (rule !== undefined) {
        try {
          skip(vault, join(vault, 'inbox', f.file), rule);
          yield `skipped ${f.file} by the rule ${JSON.stringify(rule)}`;
        } catch (error) {
          yield error as Error;
        }
        continue;
      }
      // Under the lock, the file must still hold the content the plan was checked with; a changed one stays in inbox/.
      let changed = false;
      const guard = {
        check: () => {
          changed = contentHash(readFileSync(join(vault, 'inbox', f.file))) !== f.hash;
          if (changed) throw new ConflictError(`inbox/${f.file} changed after the plan was checked, so it stays in inbox/ for a new plan`);
        },
      };
      if (f.hash && !f.duplicate) storeHash(home, f.hash, `inbox/${f.file}`);
      // A duplicate of its own inbox row, which a failed move left, gets the archived row its move would have stored.
      const own = f.duplicate && f.hash !== null && filedHashes(home, vault).get(f.hash) === `inbox/${f.file}`;
      let dest;
      try {
        dest = await moveFile(schema, home, vault, { from: `inbox/${f.file}`, date }, { ...options, guard });
      } catch (error) {
        if (!changed) throw error;
        yield error as Error;
        continue;
      }
      archived.push(f.file);
      yield `archived ${f.file} to ${dest}${f.duplicate ? ' (duplicate)' : ''}`;
      if (f.hash && (!f.duplicate || own)) storeHash(home, f.hash, dest);
    }
  } catch (error) {
    stopped = { error };
  }
  try {
    await commitMoves(home, vault, archived.length, date, options);
  } catch (error) {
    yield error as Error;
  }
  if (stopped) throw stopped.error;
  const health = await healthStep(schema, home, vault, templates, date, archived, options);
  for (const done of health.done) yield `health: ${done.slice(2)}`;
  if (health.uncommitted) yield health.uncommitted;
  const body = review(home, vault, plan, health.lines);
  const written = await writeNotes(schema, home, vault, 'view', [{ note: name, fresh: `# ${date}\n`, kind: 'view', view: 'Review', lines: body.lines, screen: body.screen }], { ...options, drop: true });
  for (const message of written.skipped) yield new Error(message);
  yield `review in ${name}`;
  yield `files left in inbox/: ${inboxFiles(vault).filter((f) => INGEST.test(f)).length}`;
}

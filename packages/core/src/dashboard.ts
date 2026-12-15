// The dashboard: one static page of people, projects, wins and criteria, written outside the vault.
// While the config's dashboard is "off", it writes and prints nothing but that. While its people is "roles", the page
// counts only the group labels, so no person name reaches it outside a decision's or task's text, and drops the
// per-person views.
// The page holds names, dates, counts, the fixed values of fields, the vault's folder name for its Obsidian links and the
// text of each decision and of each task line in a project note or another note of a folder project, and outside roles
// mode the paths of those notes: no log or win text, and no aliases or mail addresses outside a decision's or task's
// text. It inlines dashboard/page.js, the CedarLoom tokens and fonts of the plugin folder's brand/ and
// dashboard/page.css, allowed by hash or as data, and loads Chart.js from the file of its installed npm package by
// that file's URL: no network request.
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { localDate, mdFiles, projectNotes as projectPaths } from './inbox.ts';
import { labels } from './people.ts';
import { levels } from './sections.ts';
import { DUE, isDate, uncomment } from './values.ts';

export type DashboardConfig = { vault: string; dashboard?: 'on' | 'off'; people?: 'names' | 'roles' };
type Note = { path: string; name: string; text: string };
type Front = Record<string, string | string[]>;

// Chart.js of the installed package, beside its module entry, and the page's own script.
const chartJs = () => new URL('chart.umd.min.js', import.meta.resolve('chart.js'));
const pageJs = () => new URL('./dashboard/page.js', import.meta.url);
const KINDS = ['delivery', 'collaboration', 'docs', 'company', 'learned'];
const RELATIONS = ['manager', 'report', 'peer', 'stakeholder', 'external'];
const STATUSES = ['active', 'paused', 'done'];
const DECISION_STATUSES = ['accepted', 'superseded'];
// A task line's state by its checkbox. Doing, "- [/]", counts as open in every count, on a commitment line too.
const TASK_STATES: Record<string, string> = { ' ': 'open', '/': 'doing', x: 'done', X: 'done' };
const taskState = (box: string | undefined) => (box === undefined ? undefined : TASK_STATES[box]);
const FIELD = /\[(\w+)::\s*((?:\[\[[^\]]*\]\]|[^\]])*)\]/g;
const SOURCE_DATE = /\(source:[^)]*?(\d{4}-\d{2}-\d{2})/;
// The source at a line's end: its text is no field, no due date and no name.
const SOURCE = /\s*\(source:.*$/;
const FRONT = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
// A line's text as the page shows it: no fields, and a [[link]] as its target, not its display text.
const plain = (text: string) => text.replace(FIELD, '').replace(/\[\[([^\]|]*)(?:\|[^\]]*)?\]\]/g, '$1').replace(/\s+/g, ' ').trim();
const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// The .md notes of a vault folder and its subfolders, or of the top of the folder alone, each with its path in the folder
// and its name; a missing folder has none. A subfolder that cannot be read stops the run, so no partial count is recorded.
// The dashboard creates nothing in the vault.
function notes(vault: string, dir: string, top = false): Note[] {
  let entries;
  const skipped: { path: string; code: string }[] = [];
  try {
    entries = mdFiles(vault, dir, skipped);
  } catch (error) {
    if (code(error) === 'ENOENT') return [];
    throw error;
  }
  if (skipped.length && !top) throw new Error(`cannot read ${skipped.map((s) => `${dir}/${s.path} (${s.code})`).join(', ')}: fix its permissions, then run again`);
  return entries
    .filter((e) => e.file && !(top && e.path.includes('/')))
    .map(({ path }) => ({ path: path.normalize('NFC'), name: basename(path, '.md').normalize('NFC'), text: readFileSync(join(vault, dir, path), 'utf8') }));
}

const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (code(error) === 'ENOENT') return '';
    throw error;
  }
};

// A person or project as written: a [[link]] or plain name, without quotes.
const clean = (v: string) => String(v).trim().replace(/^["']|["']$/g, '').replace(/^\[\[([^\]|]*)(?:\|[^\]]*)?\]\]$/, '$1').trim().normalize('NFC');
const key = (v: string) => v.toLowerCase();

// The name in a person value: the [[link]], else the text before a note such as ": cares about costs", " (VP)" or " - VP".
// shortcut: a value of more than four words is taken for a note and left out, so a longer name counts only from people/.
function nameOf(raw: string) {
  const v = String(raw).trim();
  const link = v.match(/^\[\[([^\]|]*)/);
  const n = clean(link ? link[1] : v.split(/[:(,;/]|\s[-\u2013\u2014]\s/)[0]);
  return n.split(/\s+/).length <= 4 ? n : '';
}

// The front matter keys without their YAML comments: a value, or a list written as [a, "b, c"] or as "- a" rows.
function frontMatter(text: string) {
  const out: Front = {};
  let last: string | null = null;
  for (const row of text.match(FRONT)?.[1].split(/\r?\n/) ?? []) {
    const kv = row.match(/^([\w-]+):\s*(.*?)\s*$/);
    if (kv) {
      last = kv[1];
      const v = uncomment(kv[2]);
      out[last] = v.startsWith('[') && v.endsWith(']') ? (v.slice(1, -1).match(/\s*(?:"[^"]*"|'[^']*'|[^,]+)/g) ?? []).map(clean).filter(Boolean) : v ? clean(v) : [];
    } else if (last) {
      const list = out[last];
      if (Array.isArray(list) && /^\s*-\s+\S/.test(row)) list.push(clean(uncomment(row.replace(/^\s*-\s+/, ''))));
    }
  }
  return out;
}

// The rows of a note body, headings included, with their level and their ## and ### headings; fenced code is left out.
function rows(text: string) {
  const body = text.replace(FRONT, '').split(/\r?\n/);
  let h2: string | null = null;
  let h3: string | null = null;
  return levels(body).flatMap((level, i) => {
    if (level === null) return [];
    const title = body[i].replace(/^#+\s+/, '').trim();
    if (level === 1 || level === 2) [h2, h3] = [level === 2 ? title : null, null];
    else if (level === 3) h3 = title;
    return [{ level, h2, h3, row: body[i] }];
  });
}

function fields(row: string) {
  const f: Record<string, string> = {};
  for (const [, k, v] of row.matchAll(FIELD)) f[k.toLowerCase()] ??= v.trim();
  return f;
}

// Reads the vault into the page data: indexes into people, projects and criteria, dates, sources, counts and decisions.
function collect(vault: string, today: string, roles: boolean) {
  const people: { name: string; org?: string | null; relation?: string | null }[] = [];
  const byKey = new Map<string, number>();
  // Each name and alias as written, for the meetings.
  const spelled: [string, number][] = [];
  const addPerson = (name: string, extra = {}) => {
    byKey.set(key(name), people.length);
    spelled.push([name, people.length]);
    people.push({ name, ...extra });
    return people.length - 1;
  };
  if (roles) labels.forEach((g) => addPerson(g));
  // A known person by name or alias, else a new person by the name in the value. A mail address is never a name.
  const person = (raw: string) => {
    const whole = clean(raw);
    const known = byKey.get(key(whole));
    if (known !== undefined) return known;
    // In roles mode only a label or a group note's alias, so no person is added.
    if (roles) return byKey.get(key(nameOf(raw))) ?? -1;
    const n = nameOf(raw);
    if (!n) return -1;
    return byKey.get(key(n)) ?? (n.includes('@') ? -1 : addPerson(n));
  };
  // A list splits at commas outside [[links]], so [[Doe, Jane]] stays one person.
  const persons = (raw: string) => [...new Set((String(raw).match(/(?:\[\[[^\]]*\]\]|[^,])+/g) ?? []).map((v) => person(v)).filter((p) => p >= 0))];

  // The project notes as the core finds them; a folder project's other notes belong to it and are listed by their path in
  // the folder. A note whose path holds a mail address stays out, as in people/.
  const inProjects = notes(vault, 'projects').filter((n) => !n.path.includes('@'));
  const found = inProjects.length ? projectPaths(vault).map((p) => p.normalize('NFC')) : [];
  const projectNotes = inProjects.filter((n) => found.includes(n.path));
  const projects = projectNotes.map((n) => n.name);
  const projectKeys = new Map(projects.map((p, i) => [key(p), i]));
  // The project of each note in projects/: its own, or the folder project's; a note of a folder without one is left out.
  const owner = (n: Note) => projectNotes.findIndex((p) => p === n || (p.path.includes('/') && n.path.startsWith(`${p.name}/`)));
  const folderNotes = inProjects.filter((n) => !projectNotes.includes(n) && owner(n) >= 0);
  // Only a project with a note counts, so a field's free text never reaches the page.
  const project = (raw: unknown) => (typeof raw === 'string' ? projectKeys.get(key(clean(raw))) ?? -1 : -1);
  // Per project note: its status and its last dated line's date.
  const state = projectNotes.map((n) => {
    const status = frontMatter(n.text).status;
    return { status: typeof status === 'string' && STATUSES.includes(status) ? status : null, last: null as string | null };
  });
  const decisions: { d: string | null; j: number; t: string; s: string | null }[] = [];
  // The task lines of project notes only, so no task of a people note reaches the page.
  const tasks: { j: number; text: string; state: string; due: string | null; note: string }[] = [];

  const interactions: { p: number; d: string; s: string; j: number }[] = [];
  const contact = (p: number, d: string | null | undefined, s: string, j: number) => {
    if (p >= 0 && isDate(d)) interactions.push({ p, d, s, j });
  };

  // People notes first, so their aliases resolve the names in fields and meetings. In roles mode only the label notes at
  // the top of people/.
  const peopleNotes = notes(vault, 'people', roles).filter((n) => !n.path.includes('@') && (!roles || byKey.has(key(n.name))));
  const aliases: [string, number][] = [];
  for (const n of peopleNotes) {
    const fm = frontMatter(n.text);
    const org = typeof fm.org === 'string' && fm.org && !fm.org.includes('@') ? fm.org : null;
    const relation = typeof fm.relation === 'string' && RELATIONS.includes(fm.relation) ? fm.relation : null;
    const p = byKey.get(key(n.name)) ?? addPerson(n.name, { org, relation });
    aliases.push(...(Array.isArray(fm.aliases) ? fm.aliases : [fm.aliases]).filter((a): a is string => typeof a === 'string' && a !== '').map((a): [string, number] => [a, p]));
  }
  for (const [a, p] of aliases) {
    if (byKey.has(key(a))) continue;
    byKey.set(key(a), p);
    spelled.push([a, p]);
  }
  for (const n of peopleNotes) {
    const p = byKey.get(key(n.name)) ?? -1;
    for (const { h2, row } of rows(n.text)) {
      const m = h2 === 'Log' && row.match(/^- (\d{4}-\d{2}-\d{2})\s/);
      if (m) contact(p, m[1], 'log', project(fields(row.replace(SOURCE, '')).project));
    }
  }

  const goals = rows(read(join(vault, 'goals.md')));
  const criteria = [
    ...new Set(
      goals
        .filter(({ h2, h3, row }) => h2 === 'Review criteria' && h3 === 'Criteria' && row.startsWith('- '))
        .map(({ row }) => clean(row.slice(2).split(':')[0]))
        .filter(Boolean),
    ),
  ];
  const criterion = (raw: string | undefined) => (raw ? criteria.findIndex((c) => key(c) === key(clean(raw))) : -1);
  const audience = [
    ...new Set(goals.filter(({ h2, row }) => h2 === 'Audience' && row.startsWith('- ')).map(({ row }) => person(row.slice(2).replace(SOURCE, '')))),
  ].filter((p) => p >= 0);

  const wins: { d: string; k: number; e: boolean; c: number; seen: number[]; j: number }[] = [];
  const commitments: { p: number; dir: string; open: boolean; due: string | null }[] = [];
  const meetings: { date: string | null; text: string[] }[] = [];
  // Daily notes at the top of daily/ only.
  const folders: [string, Note[]][] = [['projects', [...projectNotes, ...folderNotes]], ['daily', notes(vault, 'daily', true)]];
  for (const [dir, list] of folders) {
    for (const n of list) {
      const noteDate = dir === 'daily' && isDate(n.name) ? n.name : null;
      const noteProject = dir === 'projects' ? owner(n) : project(frontMatter(n.text).project);
      let open: { due: string | null }[] = [];
      for (const { level, h2, h3, row } of rows(n.text)) {
        // The review and the weekly status are views that may repeat a line of a note; the note counts it once.
        if (dir === 'daily' && (h2 === 'Review' || h2 === 'Weekly status')) continue;
        if (dir === 'daily' && h2 === 'Meetings' && h3) {
          if (level === 3) meetings.push({ date: noteDate, text: [] });
          meetings.at(-1)?.text.push(row.replace(SOURCE, ''));
        }
        const moved = row.match(/^\s+- moved to (\d{4}-\d{2}-\d{2})\b/);
        if (moved && isDate(moved[1])) for (const c of open) c.due = moved[1];
        const item = row.match(/^- (?:\[(.)\] )?(.*)$/);
        if (!item) {
          if (level) open = [];
          continue;
        }
        open = [];
        const own = row.replace(SOURCE, '');
        const f = fields(own);
        const j = f.project ? project(f.project) : noteProject;
        const lead = row.match(/^- (\d{4}-\d{2}-\d{2})\s/)?.[1];
        const date = [lead, row.match(SOURCE_DATE)?.[1], noteDate].find(isDate) ?? null;
        const box = taskState(item[1]);
        if (dir === 'projects') {
          const s = state[noteProject];
          if (date && date <= today && (!s.last || date > s.last)) s.last = date;
          // A decision is dated by its source, as the weekly status dates it; a leading date may name a later event.
          const decided = [row.match(SOURCE_DATE)?.[1], lead].find(isDate);
          // Its text drops the fields, a [[link]]'s display text, and the leading date when that date is the decision's.
          if (h2 === 'Decisions') {
            const text = own.slice(2);
            const t = plain(lead && lead === decided ? text.slice(lead.length) : text);
            const status = f.status?.toLowerCase();
            decisions.push({ d: decided ?? null, j: noteProject, t, s: status !== undefined && DECISION_STATUSES.includes(status) ? status : null });
          }
          if (h2 === 'Tasks' && box) {
            const m = own.match(DUE);
            const t = { j: noteProject, text: plain(own.replace(/^- \[.\] /, '').replace(DUE, ' ')), state: box, due: [m?.[1], m?.[2]].find(isDate) ?? null, note: `projects/${(roles ? projectNotes[noteProject] : n).path}` };
            tasks.push(t);
            if (t.state !== 'done') open.push(t);
          }
        }
        for (const way of ['owe', 'wait']) {
          if (!f[way]) continue;
          for (const p of persons(f[way])) {
            contact(p, date, way, j);
            if (item[1] === undefined) continue;
            const m = own.match(DUE);
            const c = { p, dir: way, open: box === 'open' || box === 'doing', due: [m?.[1], m?.[2]].find(isDate) ?? null };
            commitments.push(c);
            if (c.open) open.push(c);
          }
        }
        const seen = f.seen ? persons(f.seen) : [];
        for (const p of seen) contact(p, date, 'seen', j);
        if (h2 === 'Wins' && isDate(lead)) {
          wins.push({ d: lead, k: KINDS.indexOf(f.kind?.toLowerCase() ?? ''), e: Boolean(f.effect), c: criterion(f.criterion), seen, j });
        }
      }
    }
  }

  // A meeting names a person by name or alias as a whole word, as written, so an alias such as "May" misses "we may".
  // A label is a common word, so in roles mode it matches in any case, as "Management" starting a sentence.
  // An alias stays out of the page.
  const names = spelled.map(([k, p]): [RegExp, number] => [new RegExp(`(?<![\\p{L}\\p{N}_])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, roles ? 'iu' : 'u'), p]);
  for (const m of meetings) {
    const text = m.text.join('\n').normalize('NFC');
    const j = project(fields(text).project);
    for (const p of new Set(names.filter(([re]) => re.test(text)).map(([, p]) => p))) contact(p, m.date, 'meeting', j);
  }

  return {
    today,
    roles,
    people: people.map(({ name, org = null, relation = null }) => ({ name, org, relation })),
    projects: projects.map((name, j) => {
      const { status, last } = state[j];
      const own = tasks.filter((t) => t.j === j);
      const open = own.filter((t) => t.state !== 'done');
      // In roles mode a note's name could be a person's.
      const listed = roles ? [] : folderNotes.filter((n) => owner(n) === j).map((n) => n.path.slice(name.length + 1, -3));
      return { name, status, open: open.length, overdue: open.filter((t) => t.due && t.due < today).length, done: own.length - open.length, last, note: `projects/${projectNotes[j].path}`, notes: listed };
    }),
    // Newest first and undated last. A note appends new lines, so one date and the undated keep the notes' order reversed.
    decisions: decisions.reverse().sort((a, b) => (b.d ?? '').localeCompare(a.d ?? '')),
    criteria,
    kinds: KINDS,
    audience,
    interactions,
    wins,
    commitments,
    tasks: tasks.map((t) => ({ ...t, overdue: t.state !== 'done' && Boolean(t.due) && (t.due ?? '') < today })),
  };
}

// The tokens of the plugin folder's brand/ with each font inlined as data, then the page's own rules.
const css = (dir: string) =>
  readFileSync(join(dir, 'brand/tokens.css'), 'utf8').replace(/url\("fonts\/([\w-]+\.woff2)"\)/g, (_, f: string) => `url("data:font/woff2;base64,${readFileSync(join(dir, 'brand/fonts', f)).toString('base64')}")`) +
  readFileSync(new URL('./dashboard/page.css', import.meta.url), 'utf8');

// A row of tasks.csv: date, open tasks, done tasks.
const TREND_ROW = /^(\d{4}-\d{2}-\d{2}),(\d+),(\d+)$/;

// The open and done tasks per week, Monday first, from the last row of each week up to today. A row in another form is
// left out, so a hand edit cannot stop the page.
function trend(csv: string, today: string) {
  const weeks = new Map<string, { d: string; open: number; done: number }>();
  for (const line of csv.split(/\r?\n/)) {
    const m = line.match(TREND_ROW);
    if (!m || !isDate(m[1]) || m[1] > today) continue;
    const day = new Date(`${m[1]}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    const w = day.toISOString().slice(0, 10);
    const known = weeks.get(w);
    if (!known || m[1] >= known.d) weeks.set(w, { d: m[1], open: Number(m[2]), done: Number(m[3]) });
  }
  return [...weeks].sort(([a], [b]) => a.localeCompare(b)).map(([w, { open, done }]) => ({ w, open, done }));
}

const hash = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

function page(data: unknown, dir: string) {
  // A page opened from its file loads a script file only by a file URL, which the policy allows by the scheme alone.
  const chart = chartJs();
  if (!statSync(chart).isFile()) throw new Error(`Chart.js is not a file: ${chart.pathname}`);
  const code = readFileSync(pageJs(), 'utf8');
  const style = css(dir);
  // The data script is not run, so the policy needs no hash for it; < is escaped so no text can end it.
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const csp = `default-src 'none'; script-src file: ${hash(code)}; style-src ${hash(style)}; font-src data:; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Second brain dashboard</title>
<style>${style}</style>
</head>
<body>
<noscript>The dashboard needs JavaScript.</noscript>
<script type="application/json" id="data">${json}</script>
<script src="${chart.href.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></script>
<script>${code}</script>
</body>
</html>
`;
}

// Reads the vault into the page data and writes <home>/dashboard.html with mode 0600, appends the day's task counts to
// <home>/tasks.csv and returns the page's path; with json, returns the data the page embeds and writes no file. <dir> is
// the plugin folder, for its brand/.
export function dashboard(home: string, config: DashboardConfig, dir: string, { json = false, today = localDate() } = {}) {
  if (config.dashboard === 'off') return `dashboard off in ${join(home, 'config.json')}: nothing written`;
  // The native real paths, in the case stored on disk, so ~/Brain on a case-insensitive volume is still the vault ~/brain.
  const real = realpathSync.native(home);
  const up = relative(realpathSync.native(config.vault), real);
  if (up.split(sep)[0] !== '..' && !isAbsolute(up)) throw new Error(`the config folder ${real} lies in the vault; the dashboard is written outside the vault only`);
  // Obsidian names a vault by the folder it opened: a linked vault by its link, any other by its name in the case on disk.
  const vault = basename(lstatSync(config.vault).isSymbolicLink() ? config.vault : realpathSync.native(config.vault));
  const collected = collect(config.vault, today, config.people === 'roles');
  // Done tasks carry no date, so the trend comes from the counts each run appends; json shows today's row unwritten.
  const history = join(real, 'tasks.csv');
  const csv = read(history);
  const count = (k: 'open' | 'done') => collected.projects.reduce((n, p) => n + p[k], 0);
  const row = `${csv && !csv.endsWith('\n') ? '\n' : ''}${today},${count('open')},${count('done')}\n`;
  const data = { ...collected, vault, trend: trend(csv + row, today) };
  if (json) return JSON.stringify(data);
  const html = page(data, dir);
  const out = join(real, 'dashboard.html');
  // A new file of mode 0600 and a rename, so the page is never readable by others, nor half-written.
  const tmp = `${out}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    try {
      writeFileSync(fd, html);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, out);
  } catch (error) {
    // Only a temporary file this run made: a name another process took stays.
    if (fd !== undefined) rmSync(tmp, { force: true });
    throw error;
  }
  appendFileSync(history, row, { mode: 0o600 });
  return out;
}

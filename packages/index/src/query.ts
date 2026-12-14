// The queries of the index in `home`/index.sqlite beyond full-text search: the notes and records linked to a note or
// record, the dated records in time order, the open tasks and commitments, and the brief of a day. Each opens the index
// read-only and writes nothing; the caller syncs the index first. States are those the vault holds now.
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { type Day, day, policy } from '@second-brain/core';
import type { Hit } from './search.ts';
import { resolver } from './sync.ts';

// A record with its due and completion dates.
export type Entry = Hit & { due: string | null; completed_on: string | null };

// A node linked to the start: a note by its path, a record by its id, or a name that matches no note, such as an org,
// a criterion or a goal id. `depth` counts the links on the shortest way from the start.
export type Related = {
  id: string; depth: number; type: 'note' | 'record' | 'name'; kind: string | null; note: string | null;
  line: number | null; text: string | null;
};

export type Brief = {
  date: string;
  // Open tasks and commitments due before the date, on it, and in the 7 days after it.
  overdue: Entry[]; today: Entry[]; week: Entry[];
  // Tasks and commitments ticked done with a completion date, and decisions, log events, achievements and meetings
  // dated, in the 7 days up to the date.
  done: Entry[]; events: Entry[];
  open: { task: number; commitment: number };
  // The people to be in touch with, by the crm pack's Review: a manager or report with no Log line in the 14 days up to
  // the date, a stakeholder with none in the 30 days, with the date of their last one. Null without the crm consent.
  people: { note: string; relation: string; last: string | null }[] | null;
} & Day;

// Runs `query` on the index in `home`, opened read-only, in one read transaction: every read of `query` sees the same
// snapshot, though a sync commits in between. Closing the database ends a transaction a throw left open.
export function reading<T>(home: string, query: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(home, 'index.sqlite'), { readOnly: true });
  try {
    db.exec('BEGIN');
    const result = query(db);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

const columns = 'i.id, i.kind, i.note, i.line, i.heading, i.text, i.state, i.occurred_on, i.due, i.completed_on';
const open = "i.kind IN ('task', 'commitment') AND i.state IN ('open', 'doing')";
const entries = (db: DatabaseSync, where: string[], order: string, params: SQLInputValue[], limit?: number) =>
  db.prepare(`SELECT ${columns} FROM items i WHERE ${where.join(' AND ')} ORDER BY ${order}${limit === undefined ? '' : ' LIMIT ?'}`)
    .all(...params, ...limit === undefined ? [] : [limit]).map((row) => ({ ...row }) as Entry);

// A traversal skips `derived_from`: a source such as `chat` is where a line came from, not what it is about.
const neighbours = `SELECT dst AS id FROM links WHERE src = ? AND rel <> 'derived_from'
  UNION SELECT src FROM links WHERE dst = ? AND rel <> 'derived_from'`;

// The notes, records and names within `depth` links of `start`, either way, nearest first, then by id. `start` is a
// record id, with or without its caret, else a note by its path, name or alias as a link resolves it.
export function related(home: string, start: string, depth: number): Related[] {
  return reading(home, (db) => {
    const id = start.replace(/^\^/, '');
    const origin = db.prepare('SELECT 1 FROM items WHERE id = ?').get(id) ? id : resolver(db).resolve(start);
    if (origin === undefined) throw new Error(`no note or record is named ${start}`);
    const seen = new Map([[origin, 0]]);
    const next = db.prepare(neighbours);
    for (let d = 1, frontier = [origin]; d <= depth && frontier.length > 0; d++) {
      frontier = frontier.flatMap((node) => next.all(node, node).map((row) => row.id as string))
        .filter((node) => !seen.has(node) && seen.set(node, d));
    }
    seen.delete(origin);
    const note = db.prepare('SELECT kind, name FROM notes WHERE path = ?');
    const item = db.prepare('SELECT kind, note, line, text FROM items WHERE id = ?');
    return [...seen].map(([node, d]): Related => {
      const n = note.get(node);
      if (n) return { id: node, depth: d, type: 'note', kind: n.kind as string, note: node, line: null, text: n.name as string };
      const i = item.get(node);
      if (i) return { id: node, depth: d, type: 'record', ...i } as Related;
      return { id: node, depth: d, type: 'name', kind: null, note: null, line: null, text: null };
    }).sort((a, b) => a.depth - b.depth || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  });
}

export type Selection = {
  // A record that involves the person or links to them, or one in their note. The name resolves as a link does;
  // a name that matches no note matches the link targets written so.
  person?: string;
  // A record has one of the kinds given; none given lets every one pass.
  kinds?: string[];
  // Inclusive bounds on a record's `occurred_on`.
  since?: string;
  until?: string;
  limit?: number;
};

// The conditions of a selection on the records `i`, with their parameters.
function select(db: DatabaseSync, { person, kinds, since, until }: Selection) {
  const where: string[] = [];
  const params: SQLInputValue[] = [];
  const add = (condition: string, ...values: SQLInputValue[]) => {
    where.push(condition);
    params.push(...values);
  };
  if (person !== undefined) {
    const target = resolver(db).resolve(person) ?? person.trim();
    add("(i.note = ? OR i.id IN (SELECT src FROM links WHERE dst = ? AND rel IN ('involves', 'links_to')))", target, target);
  }
  if (kinds !== undefined && kinds.length > 0) add(`i.kind IN (${kinds.map(() => '?').join(', ')})`, ...kinds);
  if (since !== undefined) add('i.occurred_on >= ?', since);
  if (until !== undefined) add('i.occurred_on <= ?', until);
  return { where, params };
}

// The records with a date, oldest first, then by note and line. A record without a date is left out.
export function timeline(home: string, selection: Selection = {}): Entry[] {
  return reading(home, (db) => {
    const { where, params } = select(db, selection);
    return entries(db, ['i.occurred_on IS NOT NULL', ...where], 'i.occurred_on, i.note, i.line', params, selection.limit);
  });
}

// The open tasks and commitments, in progress included: by due date, those without one last, then by note and line.
export function openItems(home: string, selection: Omit<Selection, 'since' | 'until'> = {}): Entry[] {
  return reading(home, (db) => {
    const { where, params } = select(db, selection);
    return entries(db, [open, ...where], 'i.due IS NULL, i.due, i.note, i.line', params, selection.limit);
  });
}

// The date `days` after an ISO date. A date past the year 9999 is 9999-12-31, so it still sorts after every date; one
// before the year 0000 starts with a minus and sorts before every date.
const plus = (date: string, days: number) => {
  const shifted = new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString();
  return shifted.startsWith('+') ? '9999-12-31' : shifted.slice(0, 10);
};

// The days without a Log line after which the crm pack asks to be in touch, by relation.
const quiet = { manager: 14, report: 14, stakeholder: 30 };

// The brief of the ISO date `date`, with what the daily notes of `vault` hold for it (day).
export function brief(home: string, vault: string, date: string): Brief {
  const consent = policy(home).consent !== undefined;
  const parts = day(vault, date);
  return reading(home, (db) => {
    const due = (condition: string, ...params: string[]) =>
      entries(db, [open, condition], 'i.due, i.note, i.line', params);
    const week = [plus(date, -6), date];
    const count = (kind: string) =>
      (db.prepare(`SELECT count(*) AS n FROM items i WHERE ${open} AND i.kind = ?`).get(kind)!.n as number);
    return {
      date,
      overdue: due('i.due < ?', date), today: due('i.due = ?', date), week: due('i.due > ? AND i.due <= ?', date, plus(date, 7)),
      done: entries(db, ["i.kind IN ('task', 'commitment')", "i.state = 'done'", 'i.completed_on BETWEEN ? AND ?'],
        'i.completed_on, i.note, i.line', week),
      events: entries(db, ["i.kind IN ('decision', 'log', 'achievement', 'meeting')", 'i.occurred_on BETWEEN ? AND ?'],
        'i.occurred_on, i.note, i.line', week),
      open: { task: count('task'), commitment: count('commitment') },
      people: consent ? db.prepare(`SELECT n.path AS note, json_extract(n.front, '$.relation') AS relation,
          (SELECT max(i.occurred_on) FROM items i WHERE i.note = n.path AND i.kind = 'log' AND i.occurred_on <= ?) AS last
        FROM notes n WHERE n.kind = 'person' AND relation IN ('manager', 'report', 'stakeholder') ORDER BY n.path`).all(date)
        .map((row) => ({ ...row }) as { note: string; relation: keyof typeof quiet; last: string | null })
        .filter((person) => person.last === null || person.last <= plus(date, -quiet[person.relation])) : null,
      ...parts,
    };
  });
}

// The brief as text: a line per record, `<note>:<line> <id> <text>`, under a heading per part; an empty part says none.
// The day's parts follow: the review's blocks, the open questions, the meetings' lines, with the crm consent the people
// to be in touch with, and why a daily note was not read.
export function briefText({ date, overdue, today, week, done, events, open, review, questions, meetings, people, unreadable }: Brief) {
  const heading = (title: string, list: unknown[]) => `${title}: ${list.length === 0 ? 'none' : list.length}`;
  const part = (title: string, list: Entry[]) => [heading(title, list),
    ...list.map((entry) => `  ${entry.note}:${entry.line} ${entry.id} ${entry.text}`)];
  return [
    `Brief for ${date}`,
    ...part('Overdue', overdue), ...part('Due today', today), ...part('Due in the next 7 days', week),
    ...part('Done in the last 7 days', done), ...part('Events in the last 7 days', events),
    `Open tasks: ${open.task}, open commitments: ${open.commitment}`,
    review === null ? 'Review: none' : `Review: ${review.note}`,
    ...(review?.blocks ?? []).flatMap((block) => [`  ${block.title}`, ...block.lines.map((line) => `    ${line}`)]),
    heading('Open Health questions', questions), ...questions.map((q) => `  ${q.id} ${q.text}`),
    heading('Meetings with notes in the last 7 days', meetings),
    ...meetings.flatMap((m) => [`  ${m.note}:${m.line} ${m.title}`, ...m.lines.map((line) => `    ${line}`)]),
    ...(people === null ? [] : [heading('People to be in touch with', people),
      ...people.map((p) => `  ${p.note} ${p.relation}, last log ${p.last ?? 'none'}`)]),
    ...unreadable.map((reason) => `Not read: ${reason}`),
  ].join('\n');
}

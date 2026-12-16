// Open task and commitment queries on the index in `home`/index.sqlite. Opens the index read-only and writes nothing;
// the caller syncs the index first. States are those the vault holds now.
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Hit } from './search.ts';
import { resolver } from './sync.ts';

// A record with its due and completion dates.
export type Entry = Hit & { due: string | null; completed_on: string | null };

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

export type Selection = {
  // A record that involves the person or links to them, or one in their note. The name resolves as a link does;
  // a name that matches no note matches the link targets written so.
  person?: string;
  // A record has one of the kinds given; none given lets every one pass.
  kinds?: string[];
  limit?: number;
};

// The conditions of a selection on the records `i`, with their parameters.
function select(db: DatabaseSync, { person, kinds }: Selection) {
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
  return { where, params };
}

// The open tasks and commitments, in progress included: by due date, those without one last, then by note and line.
export function openItems(home: string, selection: Selection = {}): Entry[] {
  return reading(home, (db) => {
    const { where, params } = select(db, selection);
    return entries(db, [open, ...where], 'i.due IS NULL, i.due, i.note, i.line', params, selection.limit);
  });
}

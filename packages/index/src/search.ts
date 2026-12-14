// Full-text search over the line records of the index in `home`/index.sqlite. It opens the index read-only and writes
// nothing; the caller syncs the index first.
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export type Filters = {
  // A hit has one of the kinds or states given; none given lets every one pass.
  kinds?: string[];
  states?: string[];
  // Inclusive bounds on a record's `occurred_on`: its leading date, else its due date, else its completion date. A
  // record without one fails a date bound.
  since?: string;
  until?: string;
  limit?: number;
};

// A hit cites its record: the note, the 1-based line in the note and the id, a block id or a provisional `h:` id.
export type Hit = {
  id: string; kind: string; note: string; line: number; heading: string; text: string; state: string | null;
  occurred_on: string | null;
};

// The words of a query, as letters with their combining marks and digits, so a decomposed `u` and diaeresis stays one
// word: FTS5 syntax in the query, such as quotes, `-`, `*` or `NEAR`, matches as text and never as an operator.
const words = (query: string) => query.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

// The records whose text holds every word of the query, best match first by bm25, then by note and line.
export function search(home: string, query: string, filters: Filters = {}): Hit[] {
  const terms = words(query);
  if (terms.length === 0) throw new Error('the query holds no word to search for');
  const where = ['fts MATCH ?'];
  const params: SQLInputValue[] = [terms.map((word) => `"${word}"`).join(' ')];
  const filter = (condition: string, ...values: SQLInputValue[]) => {
    where.push(condition);
    params.push(...values);
  };
  const { kinds, states, since, until, limit } = filters;
  const list = (values: string[]) => values.map(() => '?').join(', ');
  if (kinds !== undefined && kinds.length > 0) filter(`i.kind IN (${list(kinds)})`, ...kinds);
  if (states !== undefined && states.length > 0) filter(`i.state IN (${list(states)})`, ...states);
  if (since !== undefined) filter('i.occurred_on >= ?', since);
  if (until !== undefined) filter('i.occurred_on <= ?', until);
  const db = new DatabaseSync(join(home, 'index.sqlite'), { readOnly: true });
  try {
    return db.prepare(`SELECT i.id, i.kind, i.note, i.line, i.heading, i.text, i.state, i.occurred_on
      FROM fts JOIN items i ON i.rowid = fts.rowid WHERE ${where.join(' AND ')}
      ORDER BY bm25(fts), i.note, i.line${limit === undefined ? '' : ' LIMIT ?'}`)
      .all(...params, ...limit === undefined ? [] : [limit])
      .map((row) => ({ ...row }) as Hit);
  } finally {
    db.close();
  }
}

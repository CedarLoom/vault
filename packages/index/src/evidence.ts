// The evidence report of docs/architecture/implementation-roadmap.md P5 over the index in `home`/index.sqlite: per
// review criterion the wins, the wins with an effect, the last date and the gap. It opens the index read-only and
// writes nothing; the caller syncs the index first.
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

// Inclusive bounds on a win's date, its leading date.
export type Period = { since?: string; until?: string };

// A criterion's evidence in the period. Every achievement line counts as a win, and a win with two criteria counts in
// both (data-model.md §7). The gap rates the evidence as track-record's `next` mode does, strong, thin or missing:
// `missing` without a win, `thin` when no win has an effect, null when the evidence is strong.
export type Evidence = {
  criterion: string; wins: number; with_effect: number; last: string | null; gap: 'missing' | 'thin' | null;
};

// A criterion as written: a [[link]] or plain name, without quotes, as the dashboard reads it. Names compare without
// case.
const clean = (name: string) =>
  name.trim().replace(/^["']|["']$/g, '').replace(/^\[\[([^\]|]*)(?:\|[^\]]*)?\]\]$/, '$1').trim().normalize('NFC');
const key = (name: string) => clean(name).toLowerCase();

// The criteria of goals.md in their order, then each other criterion a win of the period names, in name order.
export function evidence(home: string, { since, until }: Period = {}): Evidence[] {
  const where = ["kind = 'achievement'"];
  const params: SQLInputValue[] = [];
  const filter = (condition: string, value: string | undefined) => {
    if (value === undefined) return;
    where.push(condition);
    params.push(value);
  };
  filter('occurred_on >= ?', since);
  filter('occurred_on <= ?', until);
  const db = new DatabaseSync(join(home, 'index.sqlite'), { readOnly: true });
  let names, wins;
  try {
    names = db.prepare('SELECT name FROM criteria ORDER BY note, line').all() as { name: string }[];
    wins = db.prepare(`SELECT occurred_on, fields FROM items WHERE ${where.join(' AND ')}`).all(...params) as
      { occurred_on: string | null; fields: string }[];
  } finally {
    db.close();
  }
  const report = new Map<string, Evidence>();
  const row = (criterion: string) => report.get(key(criterion)) ??
    report.set(key(criterion), { criterion: clean(criterion), wins: 0, with_effect: 0, last: null, gap: null })
      .get(key(criterion))!;
  for (const { name } of names) row(name);
  const listed = report.size;
  for (const { occurred_on: date, fields } of wins) {
    // A field given twice holds a list.
    const { criterion = [], effect = [] } = JSON.parse(fields) as { criterion?: string[]; effect?: string | string[] };
    for (const named of new Map(criterion.map((c) => [key(c), c])).values()) {
      const evidence = row(named);
      evidence.wins++;
      if ([effect].flat().some((text) => text.trim() !== '')) evidence.with_effect++;
      if (date !== null && (evidence.last === null || date > evidence.last)) evidence.last = date;
    }
  }
  const rows = [...report.values()];
  const others = rows.slice(listed).sort((a, b) => (a.criterion < b.criterion ? -1 : a.criterion > b.criterion ? 1 : 0));
  return [...rows.slice(0, listed), ...others]
    .map((e) => ({ ...e, gap: e.wins === 0 ? 'missing' : e.with_effect === 0 ? 'thin' : null }));
}

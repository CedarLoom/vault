// The value forms the health check, the daily run and the dashboard read in notes: dates, due dates and YAML comments.

// A real calendar date YYYY-MM-DD: 2026-02-30 is refused.
export const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

// A due date in the Dataview format the plan writes, or in the Obsidian Tasks emoji format (the calendar emoji).
export const DUE = /\s*(?:\[due::\s*(\d{4}-\d{2}-\d{2})\]|\u{1F4C5}\u{FE0F}?\s*(\d{4}-\d{2}-\d{2}))/u;

// The value without its YAML comment: a # at the start or after a blank, outside quotes, starts one. A quote opens only
// where a value or a flow list item starts; elsewhere it is plain text.
export function uncomment(v: string) {
  let q: string | null = null;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (q === '"' && c === '\\') i++;
    else if (q === "'" && c === "'" && v[i + 1] === "'") i++;
    else if (q) q = c === q ? null : q;
    else if ((c === '"' || c === "'") && /(^|[[,])\s*$/.test(v.slice(0, i))) q = c;
    else if (c === '#' && (i === 0 || /\s/.test(v[i - 1]))) return v.slice(0, i).trimEnd();
  }
  return v;
}

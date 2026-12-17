// The section edits of the daily run's writes, on a note's text: lines added under a heading path once. Each keeps every
// other line of the note byte for byte.

// The heading level of each row: 0 for other rows, null for fenced code and its fences. A fence closes on the same
// marker, at least as long, with nothing after it but whitespace. A backtick line whose rest holds a backtick is inline
// code, not a fence (CommonMark 0.31.2, 4.5).
export function levels(rows: string[]) {
  let fence: string | null = null;
  return rows.map((r): number | null => {
    const f = /^\s*(`{3,}|~{3,})(.*)/.exec(r);
    const mark = f?.[1];
    const rest = f?.[2] ?? '';
    if (fence !== null) {
      if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length && !rest.trim()) fence = null;
      return null;
    }
    if (mark !== undefined && !(mark[0] === '`' && rest.includes('`'))) {
      fence = mark;
      return null;
    }
    return /^(#{1,6})\s+\S/.exec(r)?.[1]?.length ?? 0;
  });
}

// Whether a row put after these rows sits inside a code fence that never closes.
export const fenced = (rows: string[]) => levels([...rows, '']).at(-1) === null;

// The rows of a text without the empty row after its last line ending.
export function rowsOf(text: string) {
  const rows = (text.endsWith('\n') ? text : `${text}\n`).split('\n');
  rows.pop();
  return rows;
}

// The source the daily run ends a line with; a source with parentheses, such as a link, is no suffix here.
const SOURCE = / \(source: [^()]*\)$/;
// A row without its trailing blanks and a block id after a blank or tab, such as `- x ^u1a2b3c`, indentation kept. One
// blank before the id, not a run, keeps the match linear on a long row.
const unid = (row: string) => row.trimEnd().replace(/[ \t]\^[A-Za-z0-9-]+$/, '').trimEnd();
// A heading row without the block id a record heading carries, such as `### 09:30 Sync ^m1a2b3c`.
export const bare = (row: string) => unid(row).trimStart();

// Whether a top-level row holds the line, ticked or not: it only has to start with it, as Obsidian Tasks appends the
// completion date when a task is ticked, and the gateway a block id. The same text from another source counts while
// the row is open, doing or no task, so a task closed before, such as done or cancelled, and planned again from a later
// source is added.
export function holds(row: string, line: string) {
  const r = row.replace(/^- \[.\] /, '- [ ] ');
  return r.startsWith(line) || (SOURCE.test(line) && /^- (\[[ /]\] |(?!\[.\] ))/.test(row) && r.startsWith(line.replace(SOURCE, ' (source: ')));
}

// The lines neither a row nor an earlier line of the list holds.
export const unheld = (rows: string[], lines: string[]) =>
  lines.reduce<string[]>((kept, l) => ([...rows, ...kept].some((r) => holds(r, l)) ? kept : [...kept, l]), []);

// The rows without heading of the section the heading path names, its subsections included; [] when it has none, and
// undefined when the text has no such section.
export function sectionRows(text: string, path: string[]): string[] | undefined {
  const rows = rowsOf(text);
  const level = levels(rows);
  let from = 0;
  let to = rows.length;
  for (const heading of path) {
    const depth = heading.indexOf(' ');
    const start = rows.findIndex((r, k) => k >= from && k < to && level[k] === depth && bare(r) === heading);
    if (start < 0) return undefined;
    const end = level.findIndex((l, k) => k > start && l !== null && l > 0 && l <= depth);
    from = start + 1;
    to = end < 0 ? rows.length : end;
  }
  return rows.filter((_, k) => k >= from && k < to && level[k] === 0);
}

// Adds the lines at the end of the own text of the section the heading path names, such as ['## Meetings', '### 09:30
// Sync'], adding each missing heading at the end of its parent. A heading matches with or without a block id. A line
// the section holds is not added again: by holds, or with `exact` only as a whole row, so a new line that starts like
// a held one is still added, and a row with trailing blanks or a block id holds its line. Lines that would land inside a code fence that never closes are refused: no
// reader would see them as rows. `name` names the note in an error.
export function addLines(name: string, text: string, path: string[], add: string[], exact = false) {
  const rows = rowsOf(text);
  const level = levels(rows);
  // A note whose first row ends in CRLF gets CRLF on each row added, and on its last row when that had no line ending.
  const eol = rows[0]?.endsWith('\r') ? '\r' : '';
  // Inserts the block at the row, with a blank row before a heading that follows it.
  const put = (at: number, block: string[]) => {
    if (fenced(rows.slice(0, at))) throw new Error(`${name}: the new lines would land inside a code fence that never closes; close it and run again`);
    if (eol && !text.endsWith('\n') && !rows.at(-1)?.endsWith(eol)) rows[rows.length - 1] += eol;
    rows.splice(at, 0, ...[...block, ...(at < rows.length && (rows[at] ?? '').trim() ? [''] : [])].map((row) => row + eol));
  };
  const back = (end: number, from: number) => {
    while (end > from && !(rows[end - 1] ?? '').trim()) end--;
    return end;
  };
  let from = 0;
  let to = rows.length;
  for (const [i, heading] of path.entries()) {
    const depth = heading.indexOf(' ');
    const start = rows.findIndex((r, k) => k >= from && k < to && level[k] === depth && bare(r) === heading);
    if (start < 0) {
      // A line the list names twice goes in once, as under a held heading.
      put(back(to, from), [...path.slice(i).flatMap((h) => ['', h]), '', ...(exact ? add.filter((line, k) => add.indexOf(line) === k) : unheld([], add))]);
      return `${rows.join('\n')}\n`;
    }
    const end = level.findIndex((l, k) => k > start && l !== null && l > 0 && l <= depth);
    from = start + 1;
    to = end < 0 ? rows.length : end;
  }
  const own = rows.filter((_, k) => k >= from && k < to && level[k] === 0);
  // A row holds a line as a whole without its trailing blanks, a CR among them, and a block id a user added; an
  // indented row stays indented, so a nested row never holds a top-level line.
  const whole = own.map(unid);
  const fresh = exact ? add.filter((line, i) => !whole.includes(line) && add.indexOf(line) === i) : unheld(own, add);
  if (!fresh.length) return text;
  const sub = level.findIndex((l, k) => k >= from && l !== null && l > 0);
  const end = back(sub < 0 || sub > to ? to : sub, from);
  put(end, end === from ? ['', ...fresh] : fresh);
  return `${rows.join('\n')}\n`;
}

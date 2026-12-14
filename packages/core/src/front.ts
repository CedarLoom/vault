// The front matter as the health check reads it, and the one in-place edit of it that a health fix or its undo makes.
import { uncomment } from './values.ts';

const unquote = (s: string): string => {
  const t = s.trim();
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
      // A YAML escape JSON does not know: the text between the quotes.
    }
  }
  if (/^'(?:[^']|'')*'$/.test(t)) return t.slice(1, -1).replaceAll("''", "'");
  return t.replace(/^"(.*)"$/, '$1');
};
export { unquote };

// A front matter block: its closing row's index, each key's value (a string, or a list for [a, "b"] and for the
// "- item" rows under an empty key), each key's raw rows (the key row, and a block list's items with the comments and
// blanks among them), and the indentation of a block list's first item.
export type Front = { ok: true; end: number; keys: Record<string, string | string[]>; raw: Record<string, string>; indent: Record<string, string> };

// The front matter block: null without one, { ok: false } when it never closes or holds a row that is no key, list
// item under a list key, comment or blank (a --- rule at the top of a note, an indented continuation, say), else its
// keys. A key is any text up to ": ". A continuation row is refused: a change of one row would drop it.
export function frontMatter(rows: string[]): Front | { ok: false } | null {
  if (rows[0]?.replace(/\r$/, '') !== '---') return null;
  const end = rows.findIndex((r, k) => k > 0 && r.replace(/\r$/, '') === '---');
  if (end < 0) return { ok: false };
  // No prototype: a key named `__proto__` is a key like any other.
  const keys: Record<string, string | string[]> = Object.create(null);
  const raw: Record<string, string> = Object.create(null);
  const indent: Record<string, string> = Object.create(null);
  let key: string | null = null;
  for (const r of rows.slice(1, end).map((x) => x.replace(/\r$/, ''))) {
    const kv = /^([^\s#:-][^:]*?):(?:\s+(.*))?$/.exec(r);
    if (kv) {
      key = kv[1];
      raw[key] = r;
      const v = uncomment((kv[2] ?? '').trim());
      keys[key] = /^\[.*\]$/.test(v) ? (v.slice(1, -1).match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) ?? []).map(unquote).filter(Boolean) : v === '' ? [] : unquote(v);
      continue;
    }
    const list = key === null ? undefined : keys[key];
    const block = key !== null && Array.isArray(list) && !/^\[/.test(raw[key].slice(key.length + 1).trim());
    if (/^\s*(#.*)?$/.test(r)) {
      if (block) raw[key!] += `\n${r}`;
      continue;
    }
    const item = /^(\s*)-\s+(.*)$/.exec(r);
    if (!item || !block || !Array.isArray(list)) return { ok: false };
    list.push(unquote(uncomment(item[2])));
    indent[key!] ??= item[1];
    raw[key!] += `\n${r}`;
  }
  return { ok: true, end, keys, raw, indent };
}

// One change of a note's front matter: a row added at its end (a new block at the top when the note has none), the
// rows of `from` turned into those of `to`, the last row equal to `remove` removed, or the block `block` that an add
// created removed whole, while it is still the note's front matter and holds only that row.
export type FrontChange = { add: string } | { from: string; to: string } | { remove: string } | { block: string };

const plain = (r: string) => r.replace(/\r$/, '');

// The row index of the closing --- of the note's front matter, or null when it has none. A broken block is refused: it
// is reported and never touched.
export function frontEnd(rows: string[], path: string) {
  const fm = frontMatter(rows);
  if (fm && !fm.ok) throw new Error(`${path}: its front matter is broken, so it stays as it is`);
  return fm && fm.end;
}

// The text with the change made inside the front matter only, so the rest of the note stays byte for byte. A change
// that would close, move or break the block, such as one from a Done line edited to hold a --- row, is refused.
export function editFront(text: string, path: string, change: FrontChange) {
  const rows = text.split('\n');
  if ('block' in change) {
    const block = change.block.split('\n');
    const created = block.length === 3 && block[0] === '---' && block[2] === '---' && !block[1].includes('---');
    if (!created || frontEnd(rows, path) !== 2 || !block.every((b, k) => plain(rows[k] ?? '') === b)) throw new Error(`${path}: the front matter it added changed`);
    return rows.slice(3).join('\n');
  }
  const eol = (rows[0] ?? '').endsWith('\r') ? '\r' : '';
  const end = frontEnd(rows, path);
  // The row of the closing --- after the change.
  let want;
  if ('add' in change) {
    if (end === null) rows.unshift(`---${eol}`, `${change.add}${eol}`, `---${eol}`);
    else rows.splice(end, 0, `${change.add}${eol}`);
    want = end === null ? 2 : end + 1;
  } else if (end === null) {
    throw new Error(`${path} has no front matter`);
  } else if ('remove' in change) {
    const k = rows.slice(0, end).map(plain).lastIndexOf(change.remove);
    if (k < 1) throw new Error(`${path}: ${JSON.stringify(change.remove)} is no longer in its front matter`);
    rows.splice(k, 1);
    want = end - 1;
  } else {
    const a = change.from.split('\n');
    const b = change.to.split('\n');
    const k = rows.findIndex((_, i) => i > 0 && i + a.length <= end && a.every((x, j) => plain(rows[i + j]) === x));
    if (!change.from.trim() || k < 0) throw new Error(`${path}: ${JSON.stringify(change.from)} is no longer in its front matter`);
    rows.splice(k, a.length, ...b.map((x) => `${x}${eol}`));
    want = end - a.length + b.length;
  }
  const fm = frontMatter(rows);
  if (!fm?.ok || fm.end !== want) throw new Error(`${path}: the change would break its front matter, so it stays as it is`);
  return rows.join('\n');
}

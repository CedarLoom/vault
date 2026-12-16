// The front matter as the health check reads it.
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
// blanks among them).
export type Front = { ok: true; end: number; keys: Record<string, string | string[]>; raw: Record<string, string> };

// The front matter block: null without one, { ok: false } when it never closes or holds a row that is no key, list
// item under a list key, comment or blank (a --- rule at the top of a note, an indented continuation, say), else its
// keys. A key is any text up to ": ". A continuation row is refused, as the raw rows of its key would miss it.
export function frontMatter(rows: string[]): Front | { ok: false } | null {
  if (rows[0]?.replace(/\r$/, '') !== '---') return null;
  const end = rows.findIndex((r, k) => k > 0 && r.replace(/\r$/, '') === '---');
  if (end < 0) return { ok: false };
  // No prototype: a key named `__proto__` is a key like any other.
  const keys: Record<string, string | string[]> = Object.create(null);
  const raw: Record<string, string> = Object.create(null);
  let key: string | null = null;
  for (const r of rows.slice(1, end).map((x) => x.replace(/\r$/, ''))) {
    const kv = /^([^\s#:-][^:]*?):(?:\s+(.*))?$/.exec(r);
    if (kv && kv[1] !== undefined) {
      key = kv[1];
      raw[key] = r;
      const v = uncomment((kv[2] ?? '').trim());
      keys[key] = /^\[.*\]$/.test(v) ? (v.slice(1, -1).match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) ?? []).map(unquote).filter(Boolean) : v === '' ? [] : unquote(v);
      continue;
    }
    const list = key === null ? undefined : keys[key];
    const headRaw = key === null ? undefined : raw[key];
    const block = key !== null && headRaw !== undefined && Array.isArray(list) && !/^\[/.test(headRaw.slice(key.length + 1).trim());
    if (/^\s*(#.*)?$/.test(r)) {
      if (block && key !== null) raw[key] = `${headRaw}\n${r}`;
      continue;
    }
    const item = /^(\s*)-\s+(.*)$/.exec(r);
    if (!item || item[2] === undefined || !block || key === null || !Array.isArray(list)) return { ok: false };
    list.push(unquote(uncomment(item[2])));
    raw[key] = `${headRaw}\n${r}`;
  }
  return { ok: true, end, keys, raw };
}

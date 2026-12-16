// A list line split into its parts: indent, marker, checkbox, text, source, Tasks plugin fields and block id.
// serializeLine joins the parts with the blanks the parser removed, so serializeLine(parseLine(line)) returns the line
// byte for byte. `fields` and `author` are read from the parts; serializeLine does not write them.
export type Line = {
  // The blanks before the marker; on line 1 of a note also its byte order mark.
  indent: string;
  // `-`, `*`, `+`, or an ordered marker such as `1.` or `1)`.
  marker: string;
  // The character between the brackets of `[ ]`, such as ` `, `x` or `-`.
  checkbox?: string;
  // The rest of the line before the source, inline fields included.
  text: string;
  // The value of the `(source: ...)` suffix.
  source?: string;
  // The Tasks plugin fields at the end of the line before the block id, each with its leading blank. A tick in
  // Obsidian writes the done date there, after the source (ADR-002), and an edit there writes the others.
  stamps?: string;
  // The block id of the ` ^id` suffix, without the caret.
  id?: string;
  // The blanks after the last part, then `\n`, `\r\n`, or nothing on a last line without a line ending.
  end: string;
  // The `[key:: value]` fields of the text by key, in line order, and the Tasks plugin dates outside them. A block
  // reference such as `^d1a2b3` loses its caret, as packages/schema expects.
  fields: Record<string, string[]>;
  // An agent line ends with a source; a line without one is the user's.
  author: 'agent' | 'user';
};

// A marker and one blank; a checkbox counts only with a blank after it.
const head = /^(\u{FEFF}?[ \t]*)([-*+]|\d{1,9}[.)]) (?:\[(.)\] )?/u;
// `- - -` and `* * *` are thematic breaks, not list items.
const rule = /^\u{FEFF}? {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;
const blockId = / \^([A-Za-z0-9-]+)$/;
const sourceOpen = ' (source: ';
const fieldKey = /\[([\w-]+)::/y;

// The fields of the Tasks plugin's emoji format, by its DefaultTaskSerializer of 8.7.0: a symbol, an optional
// variation selector, optional spaces and the value. The plugin writes them after the description, so after a source.
// Its dates count as fields under these keys.
const tasksKey: Record<string, string> = {
  '\u{1F4C5}': 'due', '\u{1F4C6}': 'due', '\u{1F5D3}': 'due', '\u{2795}': 'created', '\u{1F6EB}': 'start',
  '\u{23F3}': 'scheduled', '\u{231B}': 'scheduled', '\u{2705}': 'completion', '\u{274C}': 'cancelled',
};
const dateSymbols = String.raw`\u{1F4C5}\u{1F4C6}\u{1F5D3}\u{2795}\u{1F6EB}\u{23F3}\u{231B}\u{2705}\u{274C}`;
const tasksDate = new RegExp(String.raw`([${dateSymbols}])\u{FE0F}? *(\d{4}-\d{2}-\d{2})`, 'gu');
// Priority, highest to lowest; recurrence, such as `every week`; on completion, such as `delete`; the ids the task
// depends on; the task's own id.
const prioritySymbols = String.raw`\u{1F53A}\u{23EB}\u{1F53C}\u{1F53D}\u{23EC}`;
const tasksOther = [
  String.raw`[${prioritySymbols}]\u{FE0F}?`,
  String.raw`\u{1F501}\u{FE0F}? *[a-zA-Z0-9, !]+`,
  String.raw`\u{1F3C1}\u{FE0F}? *[a-zA-Z]+`,
  String.raw`\u{26D4}\u{FE0F}? *[a-zA-Z0-9_-]+(?: *, *[a-zA-Z0-9_-]+)*`,
  String.raw`\u{1F194}\u{FE0F}? *[a-zA-Z0-9_-]+`,
];
// One field with its leading blank. No value holds a symbol, so a field starts at a blank before a symbol.
const tasksField = new RegExp(`^ (?:${[tasksDate.source, ...tasksOther].join('|')})$`, 'u');
const fieldStart = new RegExp(String.raw` (?=[${dateSymbols}${prioritySymbols}\u{1F501}\u{1F3C1}\u{26D4}\u{1F194}])`, 'gu');

// The run of Tasks fields that ends `rest`, read back one field at a time: one regex over the whole run backtracks
// without bound on a long line.
function stampsOf(rest: string) {
  const starts = Array.from(rest.matchAll(fieldStart), (match) => match.index);
  let end = rest.length;
  while (starts.length > 0 && tasksField.test(rest.slice(starts.at(-1), end))) end = starts.pop()!;
  return rest.slice(end);
}

// A `[key:: value]` field of a text: the index of its `[`, the end of its `::`, the index of the `]` that closes it,
// its key, and its value without surrounding blanks and without the caret of a block reference.
export type FieldSpan = { start: number; open: number; end: number; key: string; value: string };

// The fields of a text in line order.
export function fieldSpans(text: string) {
  const spans: FieldSpan[] = [];
  for (let i = text.indexOf('['); i !== -1; i = text.indexOf('[', i + 1)) {
    fieldKey.lastIndex = i;
    const key = fieldKey.exec(text);
    if (!key || key[1] === undefined) continue;
    // The value ends at the bracket that closes the field, so `[owe:: [[Riya Patel]]]` keeps its link.
    let depth = 0;
    let end = i;
    for (; end < text.length; end++) {
      if (text[end] === '[') depth++;
      else if (text[end] === ']' && --depth === 0) break;
    }
    // A field that never closes ends the scan: every later bracket lies inside it.
    if (end === text.length) break;
    const open = i + key[0].length;
    spans.push({ start: i, open, end, key: key[1], value: text.slice(open, end).trim().replace(/^\^(?=[A-Za-z0-9-]+$)/, '') });
    i = end;
  }
  return spans;
}

function fieldsOf(text: string, stamps: string) {
  // No prototype: a field named `__proto__` is a key like any other.
  const fields: Record<string, string[]> = Object.create(null);
  const add = (key: string, value: string) => (fields[key] ??= []).push(value);
  // The text outside the fields, where a Tasks date counts: one inside a field's value is that value's.
  let outside = '';
  let from = 0;
  for (const { start, end, key, value } of fieldSpans(text)) {
    add(key, value);
    outside += text.slice(from, start) + ' ';
    from = end + 1;
  }
  outside += text.slice(from) + stamps;
  for (const [, symbol, date] of outside.matchAll(tasksDate)) {
    const mapped = symbol === undefined ? undefined : tasksKey[symbol];
    if (mapped !== undefined && date !== undefined) add(mapped, date);
  }
  return fields;
}

// The index of the `(` that the `)` closing `rest` matches, or -1.
function opening(rest: string) {
  let depth = 0;
  for (let i = rest.length - 1; i >= 0; i--) {
    if (rest[i] === ')') depth++;
    else if (rest[i] === '(' && --depth === 0) return i;
  }
  return -1;
}

// The record of a list line with or without its line ending, or undefined for any other line.
export function parseLine(line: string): Line | undefined {
  const eol = /\r?\n$/.exec(line)?.[0] ?? '';
  let rest = line.slice(0, line.length - eol.length);
  const match = head.exec(rest);
  if (!match || match[1] === undefined || match[2] === undefined || rule.test(rest)) return undefined;
  rest = rest.slice(match[0].length);
  // A loop, as `/[ \t]*$/` takes quadratic time on a long run of blanks inside the line.
  let cut = rest.length;
  while (cut > 0 && (rest[cut - 1] === ' ' || rest[cut - 1] === '\t')) cut--;
  const blanks = rest.slice(cut);
  rest = rest.slice(0, cut);
  const id = blockId.exec(rest);
  if (id) rest = rest.slice(0, id.index);
  const stamps = stampsOf(rest);
  rest = rest.slice(0, rest.length - stamps.length);
  // A source is the parenthesis that closes the rest, so `(source: a (b))` holds `a (b)` and a line that ends with
  // `(see notes)` has none.
  const open = rest.endsWith(')') ? opening(rest) - 1 : -1;
  const source = open >= 0 && rest.startsWith(sourceOpen, open) ? rest.slice(open + sourceOpen.length, -1) : undefined;
  const text = source === undefined ? rest : rest.slice(0, open);
  return {
    indent: match[1],
    marker: match[2],
    ...(match[3] !== undefined && { checkbox: match[3] }),
    text,
    ...(source !== undefined && { source }),
    ...(stamps && { stamps }),
    ...(id && { id: id[1] }),
    end: blanks + eol,
    fields: fieldsOf(text, stamps),
    author: source === undefined ? 'user' : 'agent',
  };
}

export const serializeLine = (line: Line) =>
  `${line.indent}${line.marker} ${line.checkbox === undefined ? '' : `[${line.checkbox}] `}${line.text}` +
  `${line.source === undefined ? '' : `${sourceOpen}${line.source})`}${line.stamps ?? ''}` +
  `${line.id === undefined ? '' : ` ^${line.id}`}${line.end}`;

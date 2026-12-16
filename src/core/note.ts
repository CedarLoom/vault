// A note split into its front matter and heading sections. Every part keeps its lines with their line endings, so
// serialize(parse(text)) returns the text byte for byte, CRLF and a missing final newline included.
import { isMap, isScalar, parseDocument, visit } from 'yaml';

// The block from the `---` line that opens a note to the next `---` line, both included. A block whose YAML fails or
// holds no mapping carries the error instead of data. A block that never closes takes the whole note: a write must
// not guess where the user meant it to end. `raw` holds each key's value as the block writes it, on one line, and
// `links` the keys whose value holds an unquoted [[link]], which YAML reads as a nested list and Obsidian shows as no
// link.
export type FrontMatter = { lines: string[] } & (
  | { data: Record<string, unknown>; raw: Record<string, string>; links: string[] }
  | { error: string }
);
// A heading line and the lines up to the next heading of any level.
export type Section = { level: number; title: string; heading: string; lines: string[] };
// `lines` holds the lines between the front matter and the first heading. `fence` is the opening marker of a code block
// that never closes: it runs to the end of the note, so a line added there is code.
export type Note = { front?: FrontMatter; lines: string[]; sections: Section[]; fence?: string };

const content = (line: string) => line.replace(/\r?\n$/, '');
// Line 1 without its byte order mark, which the line itself keeps.
const first = (line: string) => content(line).replace(/^\uFEFF/, '');

function frontMatter(lines: string[]): FrontMatter | undefined {
  const head = lines[0];
  if (head === undefined || first(head) !== '---') return undefined;
  const close = lines.findIndex((line, i) => i > 0 && content(line) === '---');
  if (close === -1) return { lines, error: 'the front matter opened on line 1 has no closing ---' };
  const block = lines.slice(0, close + 1);
  // logLevel error: a YAML warning goes nowhere instead of to stderr.
  const doc = parseDocument(block.slice(1, -1).join(''), { logLevel: 'error' });
  const yamlError = doc.errors[0];
  if (yamlError !== undefined) return { lines: block, error: yamlError.message };
  let data: unknown;
  try {
    // An unresolved alias, such as `title: *Important*`, throws here and not in doc.errors.
    // An empty or comment-only block is an empty mapping; an explicit null, such as `null` or `~`, is none.
    data = doc.contents === null ? {} : doc.toJS();
  } catch (error) {
    return { lines: block, error: (error as Error).message };
  }
  // A plain object only: a list, a scalar or a !!set is no mapping of keys.
  if (data === null || Object.getPrototypeOf(data) !== Object.prototype) {
    return { lines: block, error: 'the front matter is not a mapping' };
  }
  const source = block.slice(1, -1).join('');
  // No prototype: a key named `__proto__` is a key like any other.
  const raw: Record<string, string> = Object.create(null);
  const links: string[] = [];
  for (const pair of isMap(doc.contents) ? doc.contents.items : []) {
    // A list or map as a key, such as `[[k]]: x`, names no property: its value is not read for raw or links.
    if (!isScalar(pair.key)) continue;
    const key = String(pair.key.value);
    const range = (pair.value as { range?: [number, number, number] } | null)?.range;
    raw[key] = range ? source.slice(range[0], range[1]).replace(/\s*\n\s*/g, ' ').trim() : '';
    let linked = false;
    visit(pair.value as Parameters<typeof visit>[0], {
      // `[[name]]` unquoted: a flow list whose whole text is two brackets round text without brackets. A nested list
      // such as `[[1, 2], [3, 4]]` is none.
      Seq(_, node) {
        if (node.flow && node.range && /^\[\[[^[\]]+\]\]$/.test(source.slice(node.range[0], node.range[1]))) linked = true;
      },
    });
    if (linked) links.push(key);
  }
  return { lines: block, data: data as Record<string, unknown>, raw, links };
}

// The heading text without a closing run of `#`, as in `## Log ##`. A loop, as a regex here backtracks
// polynomially on long runs of blanks.
function title(rest: string) {
  const text = rest.trim();
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end--;
  return end === 0 || text[end - 1] === ' ' || text[end - 1] === '\t' ? text.slice(0, end).trimEnd() : text;
}

// What each line of a note's text is below its front matter, which holds `front` lines: code (a fence marker or a line
// inside a code block), the level of a heading, or text (level 0). `fence` is the opening marker of a code block that
// never closes.
function rows(lines: string[], front: number) {
  const kinds: ({ code: true } | { code: false; level: number })[] = [];
  // The opening marker of the code block the line is in: a `#` line in it is code, not a heading.
  let fence: string | undefined;
  for (let i = front; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    const text = i === 0 ? first(raw) : content(raw);
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && text.trim() === marker) fence = undefined;
      kinds.push({ code: true });
    } else if (marker && !(marker[0] === '`' && text.trimStart().slice(marker.length).includes('`'))) {
      // Not when a backtick follows a backtick marker: that is an inline code span, such as ```npm i```.
      fence = marker;
      kinds.push({ code: true });
    } else {
      kinds.push({ code: false, level: /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(text)?.[1]?.length ?? 0 });
    }
  }
  return { kinds, fence };
}

export function parse(text: string): Note {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const front = frontMatter(lines);
  const note: Note = { front, lines: [], sections: [] };
  const start = front?.lines.length ?? 0;
  const { kinds, fence } = rows(lines, start);
  kinds.forEach((kind, k) => {
    const line = lines[start + k] ?? '';
    if (!kind.code && kind.level > 0) {
      const text = start + k === 0 ? first(line) : content(line);
      const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/.exec(text);
      note.sections.push({ level: kind.level, title: title(text.slice(heading?.[0].length ?? 0)), heading: line, lines: [] });
    } else (note.sections.at(-1)?.lines ?? note.lines).push(line);
  });
  if (fence) note.fence = fence;
  return note;
}

export const serialize = (note: Note) =>
  [...(note.front?.lines ?? []), ...note.lines, ...note.sections.flatMap((s) => [s.heading, ...s.lines])].join('');

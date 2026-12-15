// A note split into its front matter and heading sections. Every part keeps its lines with their line endings, so
// serialize(parse(text)) returns the text byte for byte, CRLF and a missing final newline included.
import { parseDocument } from 'yaml';

// The block from the `---` line that opens a note to the next `---` line, both included. A block whose YAML fails or
// holds no mapping carries the error instead of data. A block that never closes takes the whole note: a write must
// not guess where the user meant it to end.
export type FrontMatter = { lines: string[] } & ({ data: Record<string, unknown> } | { error: string });
// A heading line and the lines up to the next heading of any level.
export type Section = { level: number; title: string; heading: string; lines: string[] };
// `lines` holds the lines between the front matter and the first heading. `fence` is the opening marker of a code block
// that never closes: it runs to the end of the note, so a line added there is code.
export type Note = { front?: FrontMatter; lines: string[]; sections: Section[]; fence?: string };

const content = (line: string) => line.replace(/\r?\n$/, '');
// Line 1 without its byte order mark, which the line itself keeps.
const first = (line: string) => content(line).replace(/^\uFEFF/, '');

function frontMatter(lines: string[]): FrontMatter | undefined {
  if (lines.length === 0 || first(lines[0]) !== '---') return undefined;
  const close = lines.findIndex((line, i) => i > 0 && content(line) === '---');
  if (close === -1) return { lines, error: 'the front matter opened on line 1 has no closing ---' };
  const block = lines.slice(0, close + 1);
  // logLevel error: a YAML warning goes nowhere instead of to stderr.
  const doc = parseDocument(block.slice(1, -1).join(''), { logLevel: 'error' });
  if (doc.errors.length > 0) return { lines: block, error: doc.errors[0].message };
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
  return { lines: block, data: data as Record<string, unknown> };
}

// The heading text without a closing run of `#`, as in `## Log ##`. A loop, as a regex here backtracks
// polynomially on long runs of blanks.
function title(rest: string) {
  const text = rest.trim();
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end--;
  return end === 0 || text[end - 1] === ' ' || text[end - 1] === '\t' ? text.slice(0, end).trimEnd() : text;
}

// What each line of a note's text is below its front matter, which holds `front` lines: code (a fence marker, `open`
// when it opens a code block and `close` when it closes one, or a line inside a code block), the level of a heading, or
// text (level 0). `fence` is the opening marker of a code block that never closes.
export function rows(lines: string[], front: number) {
  const kinds: ({ code: true; open?: true; close?: true } | { code: false; level: number })[] = [];
  // The opening marker of the code block the line is in: a `#` line in it is code, not a heading.
  let fence: string | undefined;
  for (let i = front; i < lines.length; i++) {
    const text = i === 0 ? first(lines[i]) : content(lines[i]);
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
    if (fence) {
      const close = marker?.startsWith(fence) && text.trim() === marker;
      if (close) fence = undefined;
      kinds.push(close ? { code: true, close } : { code: true });
    } else if (marker && !(marker[0] === '`' && text.trimStart().slice(marker.length).includes('`'))) {
      // Not when a backtick follows a backtick marker: that is an inline code span, such as ```npm i```.
      fence = marker;
      kinds.push({ code: true, open: true });
    } else {
      kinds.push({ code: false, level: /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(text)?.[1].length ?? 0 });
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
    const line = lines[start + k];
    if (!kind.code && kind.level > 0) {
      const text = start + k === 0 ? first(line) : content(line);
      const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/.exec(text)!;
      note.sections.push({ level: kind.level, title: title(text.slice(heading[0].length)), heading: line, lines: [] });
    } else (note.sections.at(-1)?.lines ?? note.lines).push(line);
  });
  if (fence) note.fence = fence;
  return note;
}

export const serialize = (note: Note) =>
  [...(note.front?.lines ?? []), ...note.lines, ...note.sections.flatMap((s) => [s.heading, ...s.lines])].join('');

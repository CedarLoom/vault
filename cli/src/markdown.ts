import { randomBytes } from 'node:crypto';
import { parseDocument, stringify } from 'yaml';
import { CvError } from './config.ts';

export interface FrontMatter { lines: string[]; data?: Record<string, unknown>; error?: string; }
export interface SectionRange { start: number; end: number; level: number; }

const stripEol = (s: string) => s.replace(/\r?\n$/, '');
const stripBom = (s: string) => s.replace(/^\uFEFF/, '');
const stripId = (s: string) => s.trimEnd().replace(/[ \t]\^[A-Za-z0-9-]+$/, '').trimEnd();
const isBlank = (s: string | undefined) => stripEol(s ?? '').trim() === '';
const escRe = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

export const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
export const detectEol = (text: string): '\r\n' | '\n' => {
  const i = text.indexOf('\n');
  return i > 0 && text[i - 1] === '\r' ? '\r\n' : '\n';
};

export function parseFrontMatter(text: string): FrontMatter | undefined {
  const lines = splitLines(text);
  const head = lines[0];
  if (head === undefined || stripBom(stripEol(head)) !== '---') return undefined;
  const close = lines.findIndex((line, i) => i > 0 && stripEol(line) === '---');
  if (close === -1) return { lines, error: 'front matter has no closing ---' };
  const block = lines.slice(0, close + 1);
  const doc = parseDocument(block.slice(1, -1).join(''), { logLevel: 'error' });
  if (doc.errors[0]) return { lines: block, error: doc.errors[0].message };
  let data: unknown;
  try { data = doc.contents === null ? {} : doc.toJS(); }
  catch (e) { return { lines: block, error: (e as Error).message }; }
  if (!data || typeof data !== 'object' || Object.getPrototypeOf(data) !== Object.prototype) {
    return { lines: block, error: 'front matter must be a YAML mapping' };
  }
  return { lines: block, data: data as Record<string, unknown> };
}

export function setFrontMatterProperty(text: string, key: string, value: unknown): string {
  const eol = detectEol(text);
  const rendered = stringify({ [key]: value }, { lineWidth: 0 }).replace(/\r?\n$/, '').split('\n').map((l) => l + eol);
  const fm = parseFrontMatter(text);
  if (fm?.error) throw new CvError(1, `cannot update front matter: ${fm.error}`);
  if (!fm) return `---${eol}${rendered.join('')}---${eol}${text}`;
  const lines = splitLines(text);
  const close = fm.lines.length - 1;
  const keyRe = new RegExp(`^${escRe(key)}[ \\t]*:`);
  let start = -1;
  let end = -1;
  for (let i = 1; i < close; i++) {
    if (!keyRe.test(stripEol(lines[i] ?? ''))) continue;
    start = i;
    end = i + 1;
    while (end < close) {
      const next = stripEol(lines[end] ?? '');
      if (next === '' || /^[ \t]/.test(next) || /^[ \t]*-/.test(next)) end++;
      else break;
    }
    break;
  }
  if (start !== -1) lines.splice(start, end - start, ...rendered);
  else lines.splice(close, 0, ...rendered);
  return lines.join('');
}

function headingInfo(line: string, first: boolean): { level: number; title: string } | undefined {
  const m = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)/.exec(first ? stripBom(stripEol(line)) : stripEol(line));
  if (!m) return undefined;
  let rest = stripId(m[2] ?? '').trim();
  let end = rest.length;
  while (end > 0 && rest[end - 1] === '#') end--;
  if (end === 0 || rest[end - 1] === ' ' || rest[end - 1] === '\t') rest = rest.slice(0, end).trimEnd();
  return { level: (m[1] ?? '').length, title: rest };
}

export function scanLines(lines: string[], startIndex: number): { kinds: (number | null)[]; unclosedFence: boolean } {
  const kinds: (number | null)[] = [];
  let fence: string | undefined;
  for (let i = startIndex; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    const content = i === 0 ? stripBom(stripEol(raw)) : stripEol(raw);
    const m = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(content);
    const mark = m?.[1];
    const rest = m?.[2] ?? '';
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && rest.trim() === '') fence = undefined;
      kinds.push(null);
    } else if (mark && !(mark[0] === '`' && rest.includes('`'))) {
      fence = mark;
      kinds.push(null);
    } else {
      kinds.push(headingInfo(raw, i === 0)?.level ?? 0);
    }
  }
  return { kinds, unclosedFence: fence !== undefined };
}

function parseTarget(heading: string): { level: number; title: string; canonical: string } {
  const t = heading.trim();
  const m = /^(#{1,6})[ \t]+(.+)$/.exec(t);
  if (!m) return { level: 2, title: t, canonical: `## ${t}` };
  const title = stripId(m[2] ?? '').trim();
  return { level: (m[1] ?? '##').length, title, canonical: `${m[1]} ${title}` };
}

function findSections(lines: string[], startIndex: number, heading: string): SectionRange[] {
  const target = parseTarget(heading);
  const { kinds } = scanLines(lines, startIndex);
  const found: SectionRange[] = [];
  for (let i = startIndex; i < lines.length; i++) {
    if (kinds[i - startIndex] !== target.level || headingInfo(lines[i] ?? '', i === 0)?.title !== target.title) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const k = kinds[j - startIndex];
      if (k !== null && k !== undefined && k > 0 && k <= target.level) { end = j; break; }
    }
    found.push({ start: i, end, level: target.level });
  }
  return found;
}

export function ensureBlockId(line: string, idFn?: () => string): string {
  const trimmed = stripEol(line);
  if (!/^[ \t]*[-*+] /.test(trimmed) || !/\(source: [^()]+\)/.test(trimmed) || /[ \t]\^[A-Za-z0-9-]+$/.test(trimmed.trimEnd())) {
    return line;
  }
  const id = idFn ? idFn() : randomBytes(4).toString('hex').slice(0, 7);
  return `${trimmed.trimEnd()} ^${id}${line.slice(trimmed.length)}`;
}

export function stampSourceBullets(text: string): string {
  const lines = splitLines(text);
  const start = parseFrontMatter(text)?.lines.length ?? 0;
  const { kinds } = scanLines(lines, start);
  for (let i = start; i < lines.length; i++) if (kinds[i - start] === 0) lines[i] = ensureBlockId(lines[i] ?? '');
  return lines.join('');
}

export function appendSectionLines(text: string, heading: string, rawNewLines: string[]): { text: string; added: string[] } {
  const eol = detectEol(text);
  const lines = splitLines(text);
  const start = parseFrontMatter(text)?.lines.length ?? 0;
  const target = parseTarget(heading);
  const matches = findSections(lines, start, heading);
  if (matches.length > 1) throw new CvError(1, `duplicate heading ${target.canonical}`);
  const section = matches[0];
  const clean = rawNewLines.map(stripEol);
  const dedup = (seen: Set<string>) => {
    const out: string[] = [];
    for (const l of clean) {
      const norm = stripId(l);
      if (seen.has(norm)) continue;
      seen.add(norm);
      out.push(ensureBlockId(l));
    }
    return out;
  };
  if (!section) {
    if (scanLines(lines, start).unclosedFence) throw new CvError(1, 'cannot append inside an unclosed code fence');
    const added = dedup(new Set());
    if (added.length === 0) return { text, added: [] };
    if (lines.length > 0 && !lines[lines.length - 1]?.endsWith('\n')) lines[lines.length - 1] += eol;
    const gap = lines.length > 0 && !isBlank(lines[lines.length - 1]) ? [eol] : [];
    return { text: lines.join('') + [...gap, `${target.canonical}${eol}`, eol, ...added.map((l) => l + eol)].join(''), added };
  }
  const { kinds } = scanLines(lines, start);
  let bodyEnd = section.end;
  for (let i = section.start + 1; i < section.end; i++) {
    const k = kinds[i - start];
    if (k !== null && k !== undefined && k > 0) { bodyEnd = i; break; }
  }
  const seen = new Set(lines.slice(section.start + 1, bodyEnd).map((l) => stripId(stripEol(l))));
  const added = dedup(seen);
  if (added.length === 0) return { text, added: [] };
  let insertAt = bodyEnd;
  while (insertAt > section.start + 1 && isBlank(lines[insertAt - 1])) insertAt--;
  if (scanLines(lines.slice(0, insertAt), start).unclosedFence) throw new CvError(1, 'cannot append inside an unclosed code fence');
  if (insertAt === lines.length && lines.length > 0 && !lines[lines.length - 1]?.endsWith('\n')) lines[lines.length - 1] += eol;
  const insert = [
    ...(insertAt === section.start + 1 ? [eol] : []),
    ...added.map((l) => l + eol),
    ...(insertAt < lines.length && !isBlank(lines[insertAt]) ? [eol] : []),
  ];
  lines.splice(insertAt, 0, ...insert);
  return { text: lines.join(''), added };
}

export function replaceSection(text: string, heading: string, rawNewLines: string[]): string {
  const eol = detectEol(text);
  const lines = splitLines(text);
  const start = parseFrontMatter(text)?.lines.length ?? 0;
  const target = parseTarget(heading);
  const matches = findSections(lines, start, heading);
  if (matches.length !== 1) throw new CvError(1, `${matches.length === 0 ? 'heading not found' : 'duplicate heading'}: ${target.canonical}`);
  const section = matches[0]!;
  const next = rawNewLines.map((l) => stripEol(l) + eol);
  const check = scanLines(next, 0);
  if (check.unclosedFence) throw new CvError(1, 'replacement contains an unclosed code fence');
  if (check.kinds.some((k) => k !== null && k > 0 && k <= target.level)) {
    throw new CvError(1, `replacement cannot contain a heading of level ${target.level} or higher`);
  }
  let bodyStart = section.start + 1;
  while (bodyStart < section.end && isBlank(lines[bodyStart])) bodyStart++;
  let bodyEnd = section.end;
  while (bodyEnd > bodyStart && isBlank(lines[bodyEnd - 1])) bodyEnd--;
  const pre = bodyStart === section.start + 1 && next.length > 0 ? [eol] : [];
  const post = bodyEnd === section.end && section.end < lines.length && next.length > 0 ? [eol] : [];
  lines.splice(bodyStart, bodyEnd - bodyStart, ...pre, ...next, ...post);
  return lines.join('');
}

export function removeSection(text: string, heading: string): { text: string; removedLines: string[] } | undefined {
  const lines = splitLines(text);
  const start = parseFrontMatter(text)?.lines.length ?? 0;
  const target = parseTarget(heading);
  const matches = findSections(lines, start, heading);
  if (matches.length === 0) return undefined;
  if (matches.length > 1) throw new CvError(1, `duplicate heading: ${target.canonical}`);
  const section = matches[0]!;
  const removedLines = lines.slice(section.start + 1, section.end).map(stripEol).filter((l) => l.trim() !== '');
  let delStart = section.start;
  while (delStart > start && isBlank(lines[delStart - 1]) && section.end === lines.length) delStart--;
  lines.splice(delStart, section.end - delStart);
  return { text: lines.join(''), removedLines };
}

export function sectionNonBlankLines(text: string, heading: string): string[] {
  const lines = splitLines(text);
  const start = parseFrontMatter(text)?.lines.length ?? 0;
  return findSections(lines, start, heading).flatMap((s) =>
    lines.slice(s.start + 1, s.end).map(stripEol).filter((l) => l.trim() !== ''),
  );
}

export function extractWikilinks(text: string): string[] {
  const lines = splitLines(text);
  const start = parseFrontMatter(text)?.lines.length ?? 0;
  const { kinds } = scanLines(lines, start);
  const links: string[] = [];
  for (let i = start; i < lines.length; i++) {
    if (kinds[i - start] === null) continue;
    const stripped = (lines[i] ?? '').replace(/`[^`]*`/g, '');
    for (const m of stripped.matchAll(/\[\[([^\[\]|#]+)(?:#[^\[\]|]*)?(?:\|[^\[\]]*)?\]\]/g)) {
      const target = m[1]?.trim();
      if (target) links.push(target);
    }
  }
  return links;
}

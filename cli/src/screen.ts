import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CvError, errCode } from './config.ts';
import type { Mode } from './presets.ts';

export interface Rule {
  heading: string;
  terms: string[];
}

export interface ScreenHit {
  rule: string;
  kind: 'rule' | 'secret' | 'personal';
  reason: string;
  line?: number;
}

const bare = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');

const UNSPACED = '\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}';
const SPACED = `(?!(?!\\u02bc)[${UNSPACED}])`;
const LETTER = `${SPACED}\\p{L}`;
const letterRe = new RegExp(`^${LETTER}$`, 'u');
const lastRe = new RegExp(`^(?:${LETTER}|${SPACED}\\p{M})$`, 'u');
const opensRe = new RegExp(`(?<!${LETTER}\\p{M}*)`, 'uy');
const closesRe = new RegExp(`(?!\\p{M}|${LETTER})`, 'uy');
const turnsRe = /(?<=\p{Ll}\p{M}*)(?=\p{Lu})|(?<=\p{Lu}\p{M}*)(?=\p{Lu}\p{M}*\p{Ll})/uy;

function atEdge(edge: RegExp, text: string, index: number): boolean {
  edge.lastIndex = index;
  return edge.test(text);
}

export function holdsTerm(text: string, term: string): boolean {
  const plain = bare(text);
  const word = bare(term).toLowerCase();
  if (word.trim() === '') return false;
  const chars = [...word];
  const start = letterRe.test(chars[0] ?? '');
  const end = lastRe.test(chars.at(-1) ?? '');
  const turnsAtEnd = letterRe.test(chars.at(-1) ?? '');
  const parts = word.split(/\s+/).map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'));
  const found = new RegExp(parts.join('(\\s*)'), 'giud');
  for (
    let match: RegExpExecArray | null;
    (match = found.exec(plain)) !== null;
    found.lastIndex = match.index + ((match[0].codePointAt(0) ?? 0) > 0xffff ? 2 : 1)
  ) {
    const after = match.index + match[0].length;
    const gaps = (match.indices ?? []).slice(1);
    if (
      (!start || atEdge(opensRe, plain, match.index) || atEdge(turnsRe, plain, match.index)) &&
      (!end || atEdge(closesRe, plain, after) || (turnsAtEnd && atEdge(turnsRe, plain, after))) &&
      gaps.every((gap) => gap !== undefined && (gap[1] > gap[0] || atEdge(turnsRe, plain, gap[0])))
    ) {
      return true;
    }
  }
  return false;
}

export function parseRules(text: string): Rule[] {
  const found: Rule[] = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.*\S)/.exec(line)?.[1];
    if (heading !== undefined) found.push({ heading, terms: [] });
    const skip = /^Skip:\s*(.*\S)/i.exec(line)?.[1];
    if (skip !== undefined) found.at(-1)?.terms.push(skip.toLowerCase());
  }
  return found;
}

export function loadRules(
  vault: string,
  mode: Mode,
  overrideText?: string | null,
): { rules: Rule[]; missing: boolean } {
  if (overrideText !== undefined) {
    if (overrideText === null) {
      if (mode === 'team') throw new CvError(2, 'rules.md is required in team mode');
      return { rules: [], missing: true };
    }
    return { rules: parseRules(overrideText), missing: false };
  }
  const file = join(vault, 'rules.md');
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (errCode(error) === 'ENOENT') {
      if (mode === 'team') throw new CvError(2, 'rules.md is required in team mode');
      return { rules: [], missing: true };
    }
    if (errCode(error) === 'ELOOP') throw new CvError(2, 'rules.md is a symbolic link');
    throw new CvError(2, `cannot read rules.md: ${(error as Error).message}`);
  }
  try {
    if (!fstatSync(fd).isFile()) throw new CvError(2, 'rules.md is not a regular file');
    return { rules: parseRules(readFileSync(fd, 'utf8')), missing: false };
  } finally {
    closeSync(fd);
  }
}

export const SECRETS: readonly [string, RegExp][] = [
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}/],
  ['GitLab token', /glpat-[A-Za-z0-9_-]{20}/],
  ['Slack token', /(?:xox[abposr]|xapp)-\d+-[A-Za-z0-9-]{8,}/],
  ['Slack webhook', /\/services\/T[A-Z0-9]{8,}\/B[A-Z0-9]{8,}\/[A-Za-z0-9]{20,}/],
  ['Stripe secret key', /[sr]k_live_[A-Za-z0-9]{20,}/],
  ['Anthropic API key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI API key', /sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/],
  ['URL with password', /:\/\/[^\s/?#@:"<>{|[\]]*:(?!\$\([A-Z_][A-Z0-9_]*\)@|\$[A-Z_][A-Z0-9_]*@|\*+@)[^\s/?#@"<>{|[\]]+@/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['PyPI token', /\bpypi-[A-Za-z0-9_-]{32,}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ['Bearer token', /\bBearer\s+[A-Za-z0-9._~+/-]{24,}={0,2}\b/],
  [
    'generic secret assignment',
    /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9]+_)*(?:api[_-]?key|secret(?:_key)?|access_token|auth_token|token)(?![A-Za-z0-9_-])[ \t]*[:=][ \t]*["']?(?!\$\{?[A-Za-z_]|<|\*{4,})[A-Za-z0-9._~+/-]{16,}/i,
  ],
];

export const CONTACTS: readonly [string, RegExp][] = [
  ['email address', /(?<![\w.%+-])(?<!\/\/)[\w.%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}(?![\w-])(?!\.\w)(?!:[\w.~-]*(?:\/|\.git\b))/i],
  ['phone number', new RegExp([
    String.raw`(?<![\w+.-])(?:\+(?!\d{1,3}[ .-]?\d{4}-\d\d-\d\d(?!\d))(?=(?:[ .()-]{0,2}\d){7})(?:\d{9,15}|\d{1,3}(?:[ .-]?\(\d{1,4}\) ?\d{1,10})?(?:[ .-]\d{1,10}){1,6})`,
    String.raw`\(\+(?!\d{1,3}\) ?\d{4}-\d\d-\d\d(?!\d))(?=(?:[ .()-]{0,2}\d){8})\d{1,3}\) ?\d{1,10}(?:[ .-]\d{1,10}){0,5}`,
    String.raw`\((?!(?:19|20)\d\d\))\d{2,5}\) ?\d{3,4}[ .-]?\d{3,4}`,
    String.raw`(?!(?<=\d )0\d\d(?: \d{3}){2,}(?!\d))(?![01]\d[0-5]\d[ /-][0-2]\d[0-5]\d(?!\d))(?=(?:[ /-]?\d){9})0\d{1,4}(?:[ /-]\d{2,8}){1,5}`,
    String.raw`(?:1[-. ])?\d{3}[-. ]\d{3}[-. ]\d{4})(?![\w-])(?!\.\d)`,
  ].join('|'))],
];

export function maskSensitive(text: string): string {
  let out = text;
  for (const [, pattern] of [...SECRETS, ...CONTACTS]) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    out = out.replace(new RegExp(pattern.source, flags), '[REDACTED]');
  }
  return out;
}

export function screenLine(
  rules: readonly Rule[],
  text: string,
  opts: { checkRules: boolean; checkContacts: boolean },
  line?: number,
): ScreenHit | undefined {
  if (opts.checkRules) {
    const rule = rules.find(({ terms }) => terms.some((term) => holdsTerm(text, term)));
    if (rule) {
      return { rule: rule.heading, kind: 'rule', reason: `refused by rule ${JSON.stringify(rule.heading)} in rules.md`, line };
    }
  }
  const secret = SECRETS.find(([, pattern]) => pattern.test(text));
  if (secret) {
    return { rule: `secret: ${secret[0]}`, kind: 'secret', reason: `refused: likely ${secret[0]}`, line };
  }
  if (opts.checkContacts) {
    const contact = CONTACTS.find(([, pattern]) => pattern.test(text));
    if (contact) {
      return { rule: `personal: ${contact[0]}`, kind: 'personal', reason: `refused: likely ${contact[0]} (team vault forbids personal data)`, line };
    }
  }
  return undefined;
}

export function screenText(
  rules: readonly Rule[],
  text: string,
  opts: { checkRules: boolean; checkContacts: boolean },
): ScreenHit[] {
  const hits: ScreenHit[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const hit = screenLine(rules, lines[i] ?? '', opts, i + 1);
    if (hit) hits.push(hit);
  }
  if (opts.checkRules && lines.length > 1) {
    const multi = rules.find(({ terms }) => terms.some((t) => t.includes(' ') && holdsTerm(text, t)));
    if (multi && !hits.some((h) => h.kind === 'rule' && h.rule === multi.heading)) {
      hits.push({ rule: multi.heading, kind: 'rule', reason: `refused by rule ${JSON.stringify(multi.heading)} in rules.md` });
    }
  }
  return hits;
}

// The rules screen of the write gateway: the `Skip:` terms of `rules.md` and the likely secrets. A match names its
// rule, never the text. The inbox screen and the audit (rules.ts) read the same rules and patterns.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A rule of `rules.md`: its heading and its `Skip:` terms, lowercase as typed.
export type Rule = { heading: string; terms: string[] };

// The text without the accents of combining diacritical marks, in NFC, so a term matches a text whatever form or
// accents each was typed in: `jose` holds in `José`, composed or not. NFC joins the other marks again, such as the
// voicing mark of a kana.
const bare = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');

// Scripts written without blanks between words, and Hangul, whose particles join the word before them: a term in them
// matches anywhere, as does a term beside them. By script extension, so a sign they share, such as the long vowel mark
// of katakana, belongs to them.
const UNSPACED = '\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}';
// Not of those scripts: the modifier apostrophe U+02BC, which Thai lists among its scripts, stays a letter of the word
// it is in, as in Ukrainian.
const SPACED = `(?!(?!\\u02bc)[${UNSPACED}])`;
// A letter of a script that sets blanks between words: a word is a run of them with their marks, so a digit, `_`, a
// symbol or a blank ends it.
const LETTER = `${SPACED}\\p{L}`;
const letter = new RegExp(`^${LETTER}$`, 'u');
const last = new RegExp(`^(?:${LETTER}|${SPACED}\\p{M})$`, 'u');

// Where a word starts or ends in the text: no letter, with its marks, before; no letter or mark after; or a change of
// case that joins two words, as file names do: a lower-case letter before an upper-case one (JohnPayroll), or an
// acronym before a word (HRPolicy). Sticky and without the `i` flag, which would fold `\p{Lu}` into `\p{Ll}`.
const opens = new RegExp(`(?<!${LETTER}\\p{M}*)`, 'uy');
const closes = new RegExp(`(?!\\p{M}|${LETTER})`, 'uy');
const turns = /(?<=\p{Ll}\p{M}*)(?=\p{Lu})|(?<=\p{Lu}\p{M}*)(?=\p{Lu}\p{M}*\p{Ll})/uy;
const at = (edge: RegExp, text: string, index: number) => {
  edge.lastIndex = index;
  return edge.test(text);
};

// Whether the text holds the term as whole words, in any case and accent: a word starts just before it and ends just
// after it, where the term starts or ends with a letter; so `hr` holds in `met hr today`, `hr2` and `HRPolicy` but not
// in `three`, and `paypal` in `PayPalReport` but not in `paypalreport`. The term's words match as a phrase, each run of
// blanks between them as any run of blanks or line breaks, or as a change of case, so `john smith` holds in
// `JohnSmith.pdf`. Each place the term matches is tried, overlapping ones too. A change of case counts only at a letter
// of the term's edge, so a term of marks costs no search back through a run of marks.
export function holds(text: string, term: string) {
  const plain = bare(text);
  const word = bare(term).toLowerCase();
  // A term of accents alone names no word once they are stripped.
  if (word.trim() === '') return false;
  const chars = [...word];
  const start = letter.test(chars[0] ?? '');
  const end = last.test(chars.at(-1) ?? '');
  const turnsAtEnd = letter.test(chars.at(-1) ?? '');
  const parts = word.split(/\s+/).map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'));
  const found = new RegExp(parts.join('(\\s*)'), 'giud');
  for (let match; (match = found.exec(plain)) !== null; found.lastIndex = match.index + ((match[0].codePointAt(0) ?? 0) > 0xffff ? 2 : 1)) {
    const after = match.index + match[0].length;
    const gaps = (match.indices ?? []).slice(1);
    if ((!start || at(opens, plain, match.index) || at(turns, plain, match.index)) &&
      (!end || at(closes, plain, after) || (turnsAtEnd && at(turns, plain, after))) &&
      gaps.every((gap) => gap !== undefined && (gap[1] > gap[0] || at(turns, plain, gap[0])))) {
      return true;
    }
  }
  return false;
}

// The rules under the headings of `rules.md` at the vault's root. No `rules.md` means no rules; any other read error
// propagates, so nothing is written or filed unscreened.
export function rules(root: string): Rule[] {
  let text;
  try {
    text = readFileSync(join(root, 'rules.md'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const found: Rule[] = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.*\S)/.exec(line)?.[1];
    if (heading !== undefined) found.push({ heading, terms: [] });
    const skip = /^Skip:\s*(.*\S)/i.exec(line)?.[1];
    if (skip !== undefined) found.at(-1)?.terms.push(skip.toLowerCase());
  }
  return found;
}

// Likely secrets, by kind. Every quantified class excludes the character that must follow it, so a long line costs
// linear time.
export const secrets: [string, RegExp][] = [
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
  // The quote, brackets and bar end a URL, so JSON, HTML and tables give no finding and placeholders such as
  // <db_password>, ${DB_PASS} or [password] are none; the lookahead skips $(DB_PASS), $DB_PASS and ****.
  ['URL with password', /:\/\/[^\s\/?#@:"<>{|[\]]*:(?!\$\([A-Z_][A-Z0-9_]*\)@|\$[A-Z_][A-Z0-9_]*@|\*+@)[^\s\/?#@"<>{|[\]]+@/],
];

// Likely contact details of a person, by kind, which a vault that keeps no personal data refuses. A git remote is no
// email address: the user of a URL, as in ssh://git@host/repo, nor an address followed by a colon and a path, as in
// git@host:org/repo or git@host:repo.git. A phone number holds a country code, also in brackets, and at least 7 digits,
// an area code in brackets other than a year, a local number of at least 9 digits that starts with 0, or the 3-3-4
// digits of North America, also after a 1,
// and may end a sentence or a file name; a date, a version, a page range, a signed count or a UUID is none.
export const contacts: [string, RegExp][] = [
  ['email address', /(?<![\w.%+-])(?<!\/\/)[\w.%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}(?![\w-])(?!\.\w)(?!:[\w.~-]*(?:\/|\.git\b))/i],
  ['phone number', new RegExp([
    // Not a signed date, as in +5 2026-12-16 or (+5) 2026-12-16.
    String.raw`(?<![\w+.-])(?:\+(?!\d{1,3}[ .-]?\d{4}-\d\d-\d\d(?!\d))(?=(?:[ .()-]{0,2}\d){7})(?:\d{9,15}|\d{1,3}(?:[ .-]?\(\d{1,4}\) ?\d{1,10})?(?:[ .-]\d{1,10}){1,6})`,
    String.raw`\(\+(?!\d{1,3}\) ?\d{4}-\d\d-\d\d(?!\d))(?=(?:[ .()-]{0,2}\d){8})\d{1,3}\) ?\d{1,10}(?:[ .-]\d{1,10}){0,5}`,
    String.raw`\((?!(?:19|20)\d\d\))\d{2,5}\) ?\d{3,4}[ .-]?\d{3,4}`,
    // Not a pair of 24-hour times, as in 0900-1700, nor the thousands of an amount, as in 1 000 000 000.
    String.raw`(?!(?<=\d )0\d\d(?: \d{3}){2,}(?!\d))(?![01]\d[0-5]\d[ /-][0-2]\d[0-5]\d(?!\d))(?=(?:[ /-]?\d){9})0\d{1,4}(?:[ /-]\d{2,8}){1,5}`,
    String.raw`(?:1[-. ])?\d{3}[-. ]\d{3}[-. ]\d{4})(?![\w-])(?!\.\d)`,
  ].join('|'))],
];

// The text with each likely contact detail as `?`.
export const masked = (text: string) => contacts.reduce((out, [, pattern]) => out.replace(new RegExp(pattern.source, `${pattern.flags}g`), '?'), text);

// Each text that breaks a rule, in order, with the first rule it breaks: its name, a rule's heading, `secret: <kind>`
// or, in a vault that keeps no personal data (`noPersonal`), `personal: <kind>`; and the refusal that names it.
export function breaking(rules: Rule[], texts: string[], noPersonal = false) {
  const found = new Map<string, { rule: string; reason: string }>();
  for (const text of texts) {
    if (found.has(text)) continue;
    const rule = rules.find(({ terms }) => terms.some((term) => holds(text, term)));
    if (rule) found.set(text, { rule: rule.heading, reason: `refused by the rule ${JSON.stringify(rule.heading)} in rules.md` });
    const secret = rule ? undefined : secrets.find(([, pattern]) => pattern.test(text));
    if (secret) found.set(text, { rule: `secret: ${secret[0]}`, reason: `refused: a line holds a likely ${secret[0]}` });
    const contact = rule || secret || !noPersonal ? undefined : contacts.find(([, pattern]) => pattern.test(text));
    if (contact) {
      found.set(text, {
        rule: `personal: ${contact[0]}`,
        reason: `refused: a line holds a likely ${contact[0]}, and this vault keeps no personal data: write it in your personal vault`,
      });
    }
  }
  return found;
}

// The first rule a text breaks, undefined when none does.
export const screen = (rules: Rule[], texts: string[], noPersonal = false) => breaking(rules, texts, noPersonal).values().next().value;

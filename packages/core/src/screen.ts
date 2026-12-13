// The rules screen of the write gateway: the `Skip:` and `Skip line:` terms of `rules.md` and the likely secrets. A
// match names its rule, never the text. scripts/rules.mjs keeps its own copy of the parser and the patterns for the
// inbox until it moves into the core.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A rule of `rules.md`: its heading and its terms, folded.
export type Rule = { heading: string; terms: string[] };

// Lowercase in one Unicode form, so a term matches a text whatever form each was typed or pasted in.
const fold = (text: string) => text.toLowerCase().normalize('NFC');

// The rules under the headings of `rules.md` at the vault's root, a `Skip:` and a `Skip line:` term alike: a new line
// is all the text a write adds. No `rules.md` means no rules; any other read error propagates, so nothing is written
// unscreened.
export function rules(root: string): Rule[] {
  let text;
  try {
    text = readFileSync(join(root, 'rules.md'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const found: Rule[] = [];
  for (const line of text.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.*\S)/.exec(line);
    if (heading) found.push({ heading: heading[1], terms: [] });
    const skip = /^Skip(?: line)?:\s*(.*\S)/i.exec(line);
    if (skip && found.length > 0) found.at(-1)!.terms.push(fold(skip[1]));
  }
  return found;
}

// Likely secrets, by kind. Every quantified class excludes the character that must follow it, so a long line costs
// linear time.
const secrets: [string, RegExp][] = [
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}/],
  ['GitLab token', /glpat-[A-Za-z0-9_-]{20}/],
  ['Slack token', /(?:xox[abposr]|xapp)-\d+-[A-Za-z0-9-]{8,}/],
  ['Slack webhook', /hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/],
  ['Stripe secret key', /[sr]k_live_[A-Za-z0-9]{20,}/],
  ['Anthropic API key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI API key', /sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/],
  // The quote, brackets and bar end a URL, so JSON, HTML and tables give no finding and placeholders such as
  // <db_password>, ${DB_PASS} or [password] are none; the lookahead skips $(DB_PASS), $DB_PASS and ****.
  ['URL with password', /:\/\/[^\s\/?#@:"<>{|[\]]*:(?!\$\([A-Z_][A-Z0-9_]*\)@|\$[A-Z_][A-Z0-9_]*@|\*+@)[^\s\/?#@"<>{|[\]]+@/],
];

// The first rule a text breaks, undefined when none does: its name, a rule's heading or `secret: <kind>`, and the
// refusal that names it.
export function screen(rules: Rule[], texts: string[]) {
  for (const text of texts) {
    const folded = fold(text);
    const rule = rules.find(({ terms }) => terms.some((term) => folded.includes(term)));
    if (rule) return { rule: rule.heading, reason: `refused by the rule ${JSON.stringify(rule.heading)} in rules.md` };
    const secret = secrets.find(([, pattern]) => pattern.test(text));
    if (secret) return { rule: `secret: ${secret[0]}`, reason: `refused: a line holds a likely ${secret[0]}` };
  }
  return undefined;
}

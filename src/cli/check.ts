// `cvault check [--json]`: checks the configured vault by its schema.json and changes nothing. It prints each finding of
// the check (src/core health.ts) as `<path> <check> <detail>`, a record finding's detail starting with its line;
// `Not checked: <reasons>` when the check left something out; the check's summary; and `Uncommitted: <n> (<paths>)`
// when the vault's git tree has uncommitted changes, or `Uncommitted: not checked: <reason>` when it has no repository
// (omitted on a clean tree); then `held back: <note> (<rule>)` per note the session commit holds back for a rule, or
// `held back: not checked: <reason>`. `--json` prints one object: { findings, unreadable, notChecked, uncommitted,
// heldBack }. Exit 1 with a finding or a held-back note, 0 without, 2 on a bad call or an error.
// `cvault check --ci <path> [--json]`: checks the vault at `<path>` for a review pull request's CI, with no config
// folder: the check by its schema.json and the rules audit (src/core rules.ts) over every file but .git's. A failure
// (FAILS, a `Skip:` rule as `rule`, a likely secret as `secret`, an entry not read or a symbolic link as `unreadable`)
// prints as `<path> <check> <detail>`, any other finding as `warning: <path> <check> <detail>`, then
// `Not checked: <reasons>` when a check left something out and the counts. `--json` prints one object: { failures, warnings, notChecked }, each finding { check, path, detail }. Exit 1
// with a failure, 0 without, 2 on a bad call or an error.
import { existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { audit, check, heldBack, keepsNoPersonalData, loadSchema, masked, secrets, summary, uncommitted } from '../core/index.ts';
import { configFile, configHome, loadConfig } from './config.ts';

const usage = 'usage: cvault check [--json] | cvault check --ci <path> [--json]';

// The checks whose findings fail a review: a note or line the schema refuses, a link no file resolves, such as a
// citation of a source left out of the commit, a sync conflict copy, and personal data in a vault that keeps none.
const FAILS = new Set(['front-matter-broken', 'front-matter-missing', 'front-matter-value', 'record', 'link-broken', 'conflict-copy',
  'person-note', 'contact-detail']);

// A control character in a name would split its line.
const printable = (text: string) => text.replace(/[\0-\x1f\x7f]/g, '?');

type Found = { check: string; path: string; detail: string };
const plural = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;

// The check of `--ci`: its lines to print and whether one is a failure. The rules audit reads every file but .git's,
// and a symbolic link fails. A likely secret, and in a vault that keeps no personal data a contact detail, prints as
// `?`, as CI logs outlive the pull request.
function ci(path: string, json: boolean) {
  const vault = resolve(path);
  if (!existsSync(vault)) throw new Error(`the vault folder ${vault} is missing`);
  const schema = loadSchema(vault);
  const { findings, unreadable, notChecked, notes } = check(vault, schema);
  const noPersonal = keepsNoPersonalData(schema) !== undefined;
  const hidden = (text: string) => {
    const out = secrets.reduce((o, [, pattern]) => o.replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), '?'), text);
    return noPersonal ? masked(out) : out;
  };
  const failures: Found[] = [];
  const warnings: Found[] = [];
  const found = (to: Found[], name: string, at: string, detail: string) => to.push({ check: name, path: hidden(at), detail: hidden(detail) });
  for (const { check: name, path: at, detail } of findings) found(FAILS.has(name) ? failures : warnings, name, at, detail);
  // An entry check() read and failed on is `<path> (<reason>)`; the audit's is `<path> not audited: <reason>`.
  const failed = new Set<string>();
  for (const entry of unreadable) {
    const [, at = entry, reason = ''] = /^(.*) \(([^()]*)\)$/s.exec(entry) ?? [];
    failed.add(at);
    found(failures, 'unreadable', at, reason);
  }
  for (const row of audit(vault, true)) {
    if (row instanceof Error) {
      if (!failed.has(printable(row.path))) found(failures, 'unreadable', row.path, row.reason.replaceAll(`${vault}${sep}`, ''));
    } else if (row.length === 2) found(failures, 'rule', row[0] as string, row[1] as string);
    else found(failures, 'secret', row[0] as string, `${row[1]} ${row[2]}`);
  }
  // A GitHub runner reads a line that starts with `::`, after blanks such as U+0085, or holds `##[` as a workflow
  // command; in JSON `##[` is written `##\u005b`, which parses back to the same text.
  const line = ({ check: name, path: at, detail }: Found) => {
    const text = printable(`${at} ${name}${detail ? ` ${detail}` : ''}`).replaceAll('##[', '##?');
    return /^[\s\u0085]*:/.test(text) ? `./${text}` : text;
  };
  const lines = json ? [JSON.stringify({ failures, warnings, notChecked }, null, 2).replaceAll('##[', '##\\u005b')] : [
    ...failures.map(line),
    ...warnings.map((found) => `warning: ${line(found)}`),
    ...(notChecked.length ? [`Not checked: ${notChecked.join('; ')}`] : []),
    `${plural(notes, 'note')} checked, ${plural(failures.length, 'failure')}, ${plural(warnings.length, 'warning')}.`,
  ];
  return { lines, failed: failures.length > 0 };
}

// The check of the configured vault: its lines to print and whether it found anything.
function configured(json: boolean) {
  const config = loadConfig();
  if (config === null) throw new Error(`no config at ${configFile()}; run: cvault init --vault <path>`);
  const { vault } = config;
  if (!existsSync(vault)) throw new Error(`the vault folder ${vault} is missing`);
  const { findings, unreadable, notChecked, ...report } = check(vault, loadSchema(vault));
  const dirty = uncommitted(vault);
  let held: { ok: true; notes: { note: string; rule: string }[] } | { ok: false; reason: string };
  try {
    held = { ok: true, notes: heldBack(configHome(), vault) };
  } catch (error) {
    held = { ok: false, reason: (error as Error).message };
  }
  const dirtyLines = !dirty.ok
    ? [`Uncommitted: not checked: ${printable(dirty.reason)}`]
    : dirty.paths.length > 0
      ? [`Uncommitted: ${dirty.paths.length} (${dirty.paths.map(printable).join(', ')})`]
      : [];
  const lines = json ? [JSON.stringify({ findings, unreadable, notChecked, uncommitted: dirty, heldBack: held }, null, 2)] : [
    ...findings.map((f) => printable(`${f.path} ${f.check}${f.detail ? ` ${f.detail}` : ''}`)),
    ...(unreadable.length || notChecked.length ? [`Not checked: ${[...unreadable, ...notChecked].join('; ')}`] : []),
    summary({ findings, unreadable, notChecked, ...report }),
    ...dirtyLines,
    ...(held.ok ? held.notes.map(({ note, rule }) => printable(`held back: ${note} (${rule})`)) : [printable(`held back: not checked: ${held.reason}`)]),
  ];
  return { lines, failed: findings.length > 0 || (held.ok && held.notes.length > 0) };
}

export function checkCommand(args: string[]): number {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { json: { type: 'boolean' }, ci: { type: 'string' } } }));
  } catch {
    values = undefined;
  }
  if (values === undefined || values.ci === '') {
    console.error(usage);
    return 2;
  }
  let result;
  try {
    result = values.ci !== undefined ? ci(values.ci, values.json === true) : configured(values.json === true);
  } catch (error) {
    console.error(`cvault check: ${(error as Error).message}`);
    return 2;
  }
  for (const line of result.lines) console.log(line);
  return result.failed ? 1 : 0;
}

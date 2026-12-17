// `cvault check [--json]`: checks the configured vault by its schema.json and changes nothing. It prints each finding of
// the check (src/core health.ts) as `<path> <check> <detail>`, a record finding's detail starting with its line;
// `Not checked: <reasons>` when the check left something out; the check's summary; and `Uncommitted: <n> (<paths>)`
// when the vault's git tree has uncommitted changes, or `Uncommitted: not checked: <reason>` when it has no repository
// (omitted on a clean tree). `--json` prints one object: { findings, unreadable, notChecked, uncommitted }. Exit 1 with
// a finding, 0 without, 2 on a bad call or an error.
// `cvault check --ci <path> [--json]`: checks the vault at `<path>` for a review pull request's CI, with no config
// folder: the check by its schema.json and the rules audit (src/core rules.ts). A failure (FAILS, a `Skip:` rule as
// `rule`, a likely secret as `secret`, a note not read as `unreadable`) prints as `<path> <check> <detail>`, any other
// finding as `warning: <path> <check> <detail>`, then `Not checked: <reasons>` when a check left something out and the
// counts. `--json` prints one object: { failures, warnings, notChecked }, each finding { check, path, detail }. Exit 1
// with a failure, 0 without, 2 on a bad call or an error.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { audit, check, loadSchema, summary, uncommitted } from '../core/index.ts';
import { configFile, loadConfig } from './config.ts';

const usage = 'usage: cvault check [--json] | cvault check --ci <path> [--json]';

// The checks whose findings fail a review: a note or line the schema refuses, a link no file resolves, such as a
// citation of a source left out of the commit, a sync conflict copy, and personal data in a vault that keeps none.
const FAILS = new Set(['front-matter-broken', 'front-matter-missing', 'front-matter-value', 'record', 'link-broken', 'conflict-copy',
  'person-note', 'contact-detail']);

// A control character in a name would split its line.
const printable = (text: string) => text.replace(/[\0-\x1f\x7f]/g, '?');

type Found = { check: string; path: string; detail: string };
const plural = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;

// The check of `--ci`: its lines to print and whether one is a failure.
function ci(path: string, json: boolean) {
  const vault = resolve(path);
  if (!existsSync(vault)) throw new Error(`the vault folder ${vault} is missing`);
  const { findings, unreadable, notChecked, notes } = check(vault, loadSchema(vault));
  const failures: Found[] = [];
  const warnings: Found[] = [];
  for (const { check: name, path: at, detail } of findings) (FAILS.has(name) ? failures : warnings).push({ check: name, path: at, detail });
  for (const entry of unreadable) failures.push({ check: 'unreadable', path: entry, detail: '' });
  for (const row of audit(vault)) {
    if (row instanceof Error) failures.push({ check: 'unreadable', path: row.message, detail: '' });
    else if (row.length === 2) failures.push({ check: 'rule', path: row[0] as string, detail: row[1] as string });
    else failures.push({ check: 'secret', path: row[0] as string, detail: `${row[1]} ${row[2]}` });
  }
  const line = ({ check: name, path: at, detail }: Found) => printable(`${at} ${name}${detail ? ` ${detail}` : ''}`);
  const lines = json ? [JSON.stringify({ failures, warnings, notChecked }, null, 2)] : [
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
  const dirtyLines = !dirty.ok
    ? [`Uncommitted: not checked: ${printable(dirty.reason)}`]
    : dirty.paths.length > 0
      ? [`Uncommitted: ${dirty.paths.length} (${dirty.paths.map(printable).join(', ')})`]
      : [];
  const lines = json ? [JSON.stringify({ findings, unreadable, notChecked, uncommitted: dirty }, null, 2)] : [
    ...findings.map((f) => printable(`${f.path} ${f.check}${f.detail ? ` ${f.detail}` : ''}`)),
    ...(unreadable.length || notChecked.length ? [`Not checked: ${[...unreadable, ...notChecked].join('; ')}`] : []),
    summary({ findings, unreadable, notChecked, ...report }),
    ...dirtyLines,
  ];
  return { lines, failed: findings.length > 0 };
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

// `cvault check [--json]`: checks the configured vault by its schema.json and changes nothing. It prints each finding of
// the check (src/core health.ts) as `<path> <check> <detail>`, a record finding's detail starting with its line;
// `Not checked: <reasons>` when the check left something out; the check's summary; and `Uncommitted: <n> (<paths>)`
// when the vault's git tree has uncommitted changes, or `Uncommitted: not checked: <reason>` when it has no repository
// (omitted on a clean tree). `--json` prints one object: { findings, unreadable, notChecked, uncommitted }. Exit 1 with
// a finding, 0 without, 2 on a bad call or an error.
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check, loadSchema, summary, uncommitted } from '../core/index.ts';
import { configFile, loadConfig } from './config.ts';

const usage = 'usage: cvault check [--json]';

// A control character in a name would split its line.
const printable = (text: string) => text.replace(/[\0-\x1f\x7f]/g, '?');

export function checkCommand(args: string[]): number {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { json: { type: 'boolean' } } }));
  } catch {
    console.error(usage);
    return 2;
  }
  let out: string[];
  let found: boolean;
  try {
    const config = loadConfig();
    if (config === null) throw new Error(`no config at ${configFile()}; run: cvault init --vault <path>`);
    const { vault } = config;
    if (!existsSync(vault)) throw new Error(`the vault folder ${vault} is missing`);
    const { findings, unreadable, notChecked, ...report } = check(vault, loadSchema(vault));
    const dirty = uncommitted(vault);
    found = findings.length > 0;
    const dirtyLines = !dirty.ok
      ? [`Uncommitted: not checked: ${printable(dirty.reason)}`]
      : dirty.paths.length > 0
        ? [`Uncommitted: ${dirty.paths.length} (${dirty.paths.map(printable).join(', ')})`]
        : [];
    out = values.json ? [JSON.stringify({ findings, unreadable, notChecked, uncommitted: dirty }, null, 2)] : [
      ...findings.map((f) => printable(`${f.path} ${f.check}${f.detail ? ` ${f.detail}` : ''}`)),
      ...(unreadable.length || notChecked.length ? [`Not checked: ${[...unreadable, ...notChecked].join('; ')}`] : []),
      summary({ findings, unreadable, notChecked, ...report }),
      ...dirtyLines,
    ];
  } catch (error) {
    console.error(`cvault check: ${(error as Error).message}`);
    return 2;
  }
  for (const line of out) console.log(line);
  return found ? 1 : 0;
}

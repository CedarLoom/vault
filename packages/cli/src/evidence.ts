// `sb evidence [--since <date>] [--until <date>] [--json]`: the evidence per review criterion of the configured vault:
// the criteria of `## Review criteria` in goals.md in their order, then each other criterion a win names. Per
// criterion the wins (achievement lines), the wins with an effect, the last date and the gap: `missing` without a win,
// `thin` when no win has an effect. `--since` and `--until` bound a win's date, inclusive. It syncs the index in the
// config folder first, which writes only index.sqlite there and nothing to the vault. Each criterion prints as
// `<criterion>: wins <n>, with effect <n>, last <date>[, gap <gap>]`; with --json one JSON array of objects with
// criterion, wins, with_effect, last and gap. Exit 0 with a criterion, 1 with none, 2 on a bad call or an error.
import { parseArgs } from 'node:util';
import { evidence as report, sync } from '@second-brain/index';
import { IsoDate } from '@second-brain/schema';
import { configHome, configuredVault } from './config.ts';

const usage = 'usage: sb evidence [--since <date>] [--until <date>] [--json]';

export function evidence(args: string[]): number {
  let values;
  try {
    values = parseArgs({
      args, options: { since: { type: 'string' }, until: { type: 'string' }, json: { type: 'boolean' } },
    }).values;
  } catch {
    values = undefined;
  }
  const bad = (date?: string) => date !== undefined && !IsoDate.safeParse(date).success;
  if (values === undefined || bad(values.since) || bad(values.until)) {
    console.error(`${usage}\ndates as YYYY-MM-DD`);
    return 2;
  }
  let rows;
  try {
    const home = configHome();
    sync(configuredVault(), home);
    rows = report(home, { since: values.since, until: values.until });
  } catch (error) {
    console.error(`sb evidence: ${(error as Error).message}`);
    return 2;
  }
  if (values.json) console.log(JSON.stringify(rows));
  else if (rows.length === 0) console.error('sb evidence: no review criterion and no win');
  else {
    for (const row of rows) {
      console.log(`${row.criterion}: wins ${row.wins}, with effect ${row.with_effect}, last ${row.last ?? 'none'}` +
        `${row.gap === null ? '' : `, gap ${row.gap}`}`);
    }
  }
  return rows.length > 0 ? 0 : 1;
}

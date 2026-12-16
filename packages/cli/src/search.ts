// `cvault search <query> [--kind <kind>]... [--state <state>]... [--since <date>] [--until <date>] [--limit <n>] [--json]`:
// the line records of the configured vault whose text holds every word of the query, in any case and without
// diacritics, best match first. `--kind` and `--state` are repeatable, and a hit has one of the values given; `--since`
// and `--until` bound a record's date, inclusive: its leading date, else its due date, else its completion date. It
// syncs the index in the config folder first, which writes only index.sqlite there and nothing to the vault. Each hit
// prints as `<note>:<line> <id> <text>`; with --json the hits as one JSON array of objects with id, kind, note, line,
// heading, text, state and occurred_on. `--limit` keeps the first n hits, 20 by default. Exit 0 with hits, 1 with
// none, 2 on a bad call or an error.
import { parseArgs } from 'node:util';
import { search as find, sync } from '@vault/index';
import { Claim, Decision, IsoDate, LineRecord, Task } from '@vault/schema';
import { configHome, configuredVault } from './config.ts';

const usage = 'usage: cvault search <query> [--kind <kind>]... [--state <state>]... [--since <date>] [--until <date>] ' +
  '[--limit <n>] [--json]';
const kinds = LineRecord.options.map((option) => option.shape.kind.value);
const states = new Set<string>([
  ...Task.shape.state.options, ...Decision.shape.fields.shape.status.options, ...Claim.shape.fields.shape.status.options,
]);

export function search(args: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args, allowPositionals: true, options: {
        kind: { type: 'string', multiple: true }, state: { type: 'string', multiple: true }, since: { type: 'string' },
        until: { type: 'string' }, limit: { type: 'string', default: '20' }, json: { type: 'boolean' },
      },
    });
  } catch {
    parsed = undefined;
  }
  const query = parsed?.positionals.length === 1 ? parsed.positionals[0] : undefined;
  const values = parsed?.values;
  const bad = parsed === undefined || values === undefined || query === undefined ||
    values.kind?.some((kind) => !(kinds as string[]).includes(kind)) ||
    values.state?.some((state) => !states.has(state)) ||
    [values.since, values.until].some((date) => date !== undefined && !IsoDate.safeParse(date).success) ||
    !/^[1-9]\d{0,3}$/.test(values.limit ?? '');
  if (bad) {
    console.error(`${usage}\nkinds: ${kinds.join(', ')}\nstates: ${[...states].join(', ')}\ndates as YYYY-MM-DD, a limit from 1 to 9999`);
    return 2;
  }
  let hits;
  try {
    const home = configHome();
    sync(configuredVault(), home);
    hits = find(home, query, {
      kinds: values.kind, states: values.state, since: values.since, until: values.until, limit: Number(values.limit),
    });
  } catch (error) {
    console.error(`cvault search: ${(error as Error).message}`);
    return 2;
  }
  if (values.json) console.log(JSON.stringify(hits));
  else if (hits.length === 0) console.error('cvault search: no record matches');
  else for (const hit of hits) console.log(`${hit.note}:${hit.line} ${hit.id} ${hit.text}`);
  return hits.length > 0 ? 0 : 1;
}

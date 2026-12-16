// `cvault search <query> [--kind <kind>]... [--state <state>]... [--since <date>] [--until <date>] [--limit <n>] [--json]`:
// the line records of the configured vault whose text holds every word of the query, in any case and without
// diacritics, best match first. `--kind` and `--state` are repeatable, and a hit has one of the values given: a kind of
// the vault's schema, and a checkbox state or a value of a kind's status field; `--since`
// and `--until` bound a record's date, inclusive: its leading date, else its due date, else its completion date. It
// syncs the index in the config folder first, which writes only index.sqlite there and nothing to the vault. Each hit
// prints as `<note>:<line> <id> <text>`; with --json the hits as one JSON array of objects with id, kind, note, line,
// heading, text, state and occurred_on. `--limit` keeps the first n hits, 20 by default. With `--notes` it searches
// the body of each note, without front matter, in place of the line records, and takes no --kind, --state, --since or
// --until: each hit prints as `<path> <snippet>`, with --json as one JSON array of objects with path and snippet. Exit
// 0 with hits, 1 with none, 2 on a bad call or an error.
import { parseArgs } from 'node:util';
import { loadSchema, type Schema } from '../core/index.ts';
import { search as find, searchNotes, sync } from '../index/index.ts';
import { IsoDate } from '../schema/index.ts';
import { configHome, configuredVault } from './config.ts';

const usage = 'usage: cvault search <query> [--kind <kind>]... [--state <state>]... [--since <date>] [--until <date>] ' +
  '[--limit <n>] [--json]\n       cvault search <query> --notes [--limit <n>] [--json]';

// The states a record of the schema can have: the checkbox states of a checkbox kind and the listed values of a status field.
function statesOf(schema: Schema) {
  const specs = Object.values(schema.kinds);
  return new Set([
    ...(specs.some((spec) => spec.form === 'checkbox') ? ['open', 'doing', 'done', 'cancelled'] : []),
    ...specs.flatMap((spec) => {
      const status = spec.fields?.status;
      return typeof status === 'object' ? status : [];
    }),
  ]);
}

export function search(args: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args, allowPositionals: true, options: {
        kind: { type: 'string', multiple: true }, state: { type: 'string', multiple: true }, since: { type: 'string' },
        until: { type: 'string' }, limit: { type: 'string', default: '20' }, json: { type: 'boolean' }, notes: { type: 'boolean' },
      },
    });
  } catch {
    parsed = undefined;
  }
  const query = parsed?.positionals.length === 1 ? parsed.positionals[0] : undefined;
  const values = parsed?.values;
  if (parsed === undefined || values === undefined || query === undefined ||
    [values.since, values.until].some((date) => date !== undefined && !IsoDate.safeParse(date).success) ||
    !/^[1-9]\d{0,3}$/.test(values.limit ?? '')) {
    console.error(`${usage}\ndates as YYYY-MM-DD, a limit from 1 to 9999`);
    return 2;
  }
  if (values.notes && [values.kind, values.state, values.since, values.until].some((value) => value !== undefined)) {
    console.error(`${usage}\n--notes takes no --kind, --state, --since or --until`);
    return 2;
  }
  let vault, schema;
  try {
    vault = configuredVault();
    schema = loadSchema(vault);
  } catch (error) {
    console.error(`cvault search: ${(error as Error).message}`);
    return 2;
  }
  if (values.notes) {
    let notes;
    try {
      const home = configHome();
      sync(vault, home);
      notes = searchNotes(home, query, Number(values.limit));
    } catch (error) {
      console.error(`cvault search: ${(error as Error).message}`);
      return 2;
    }
    if (values.json) console.log(JSON.stringify(notes));
    else if (notes.length === 0) console.error('cvault search: no note matches');
    else for (const hit of notes) console.log(`${hit.path} ${hit.snippet}`);
    return notes.length > 0 ? 0 : 1;
  }
  const kinds = Object.keys(schema.kinds);
  const states = statesOf(schema);
  if (values.kind?.some((kind) => !kinds.includes(kind)) || values.state?.some((state) => !states.has(state))) {
    console.error(`${usage}\nkinds: ${kinds.join(', ')}\nstates: ${[...states].join(', ')}`);
    return 2;
  }
  let hits;
  try {
    const home = configHome();
    sync(vault, home);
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

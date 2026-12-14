// The queries of `sb` beyond search, each after a sync of the index in the config folder, which writes only
// index.sqlite there and nothing to the vault. A record prints as `<note>:<line> <id> <text>`; with --json the records
// as one JSON array of objects with id, kind, note, line, heading, text, state, occurred_on, due and completed_on.
// `--person` keeps the records that involve the person or link to them, and those in their note; the name resolves as
// a link does. `--kind` is repeatable. `--limit` keeps the first n, 9999 at most. Exit 0 with results, 1 with none, 2 on
// a bad call or an error.
//
// - `sb related <note> [--depth <n>] [--json]`: the notes, records and names within n links of a note, by its path,
//   name or alias, or of a record, by its id: nearest first, then by id. A link from a line to its source is no link
//   here. Each prints as `<depth> <id>`, a record with its note, line and text; --json gives objects with id, depth,
//   type (note, record or name), kind, note, line and text. The depth is 1 by default, 9 at most.
// - `sb timeline [--person <name>] [--kind <kind>]... [--since <date>] [--until <date>] [--limit <n>] [--json]`: the
//   records with a date, oldest first: a record's leading date, else its due date, else its completion date. `--since`
//   and `--until` bound it, inclusive.
// - `sb open [--person <name>] [--kind task|commitment]... [--limit <n>] [--json]`: the open tasks and commitments, in
//   progress included, by due date, those without one last.
// - `sb brief [--date <date>] [--json]`: the open tasks and commitments overdue on the date, due on it and due in the 7
//   days after it; the tasks and commitments done and the decisions, log events, achievements and meetings dated
//   in the 7 days up to it; the number of open tasks and commitments. From the daily notes of those 7 days: the blocks of
//   the newest review the daily run wrote, its Health questions not yet answered, and the lines under each meeting
//   heading. With the crm consent, the managers and reports with no Log line in 14 days and the stakeholders with none in
//   30. The date is today by default. --json gives the brief as one object. Exit 0, 2 on a bad call or an error.
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { brief, briefText, type Entry, openItems, related, sync, timeline } from '@second-brain/index';
import { IsoDate, LineRecord } from '@second-brain/schema';
import { configHome, configuredVault } from './config.ts';

const kinds = LineRecord.options.map((option) => option.shape.kind.value) as string[];
const date = (value: unknown) => value === undefined || IsoDate.safeParse(value).success;
const count = (max: number) => (value: unknown) =>
  value === undefined || (/^[1-9]\d{0,3}$/.test(String(value)) && Number(value) <= max);

type Values = Record<string, string | string[] | boolean | undefined>;
// A command: its usage, options, the check of its call, and the query on the synced index in `home`.
type Query = {
  // The usage line, and the lines after it.
  usage: string;
  hint: string;
  positionals: number;
  options: ParseArgsOptionsConfig;
  valid: (values: Values) => boolean;
  query: (home: string, values: Values, positionals: string[]) => unknown;
  print: (result: never) => string[];
};

const entries = (list: Entry[]) => list.map((entry) => `${entry.note}:${entry.line} ${entry.id} ${entry.text}`);
const selection = (values: Values) => ({
  person: values.person as string | undefined, kinds: values.kind as string[] | undefined,
  since: values.since as string | undefined, until: values.until as string | undefined,
  limit: values.limit === undefined ? undefined : Number(values.limit),
});

const queries: Record<string, Query> = {
  related: {
    usage: 'sb related <note> [--depth <n>] [--json]',
    hint: 'a depth from 1 to 9',
    positionals: 1,
    options: { depth: { type: 'string', default: '1' } },
    valid: (values) => count(9)(values.depth),
    query: (home, values, [start]) => related(home, start, Number(values.depth)),
    print: (list: ReturnType<typeof related>) => list.map((node) =>
      `${node.depth} ${node.type === 'record' ? `${node.note}:${node.line} ${node.id} ${node.text}` : node.id}`),
  },
  timeline: {
    usage: 'sb timeline [--person <name>] [--kind <kind>]... [--since <date>] [--until <date>] [--limit <n>] [--json]',
    hint: `kinds: ${kinds.join(', ')}; dates as YYYY-MM-DD; a limit from 1 to 9999`,
    positionals: 0,
    options: {
      person: { type: 'string' }, kind: { type: 'string', multiple: true }, since: { type: 'string' },
      until: { type: 'string' }, limit: { type: 'string' },
    },
    valid: (values) => (values.kind as string[] | undefined ?? []).every((kind) => kinds.includes(kind)) &&
      date(values.since) && date(values.until) && count(9999)(values.limit),
    query: (home, values) => timeline(home, selection(values)),
    print: entries,
  },
  open: {
    usage: 'sb open [--person <name>] [--kind task|commitment]... [--limit <n>] [--json]',
    hint: 'a limit from 1 to 9999',
    positionals: 0,
    options: { person: { type: 'string' }, kind: { type: 'string', multiple: true }, limit: { type: 'string' } },
    valid: (values) => (values.kind as string[] | undefined ?? []).every((kind) => kind === 'task' || kind === 'commitment') &&
      count(9999)(values.limit),
    query: (home, values) => openItems(home, selection(values)),
    print: entries,
  },
  brief: {
    usage: 'sb brief [--date <date>] [--json]',
    hint: 'a date as YYYY-MM-DD',
    positionals: 0,
    options: { date: { type: 'string' } },
    valid: (values) => date(values.date),
    // Today in local time.
    query: (home, values) => brief(home, configuredVault(), values.date as string | undefined ??
      new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10)),
    print: (summary: ReturnType<typeof brief>) => [briefText(summary)],
  },
};

const command = (name: string, { usage, hint, positionals, options, valid, query, print }: Query) => (args: string[]): number => {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { ...options, json: { type: 'boolean' } } });
  } catch {
    parsed = undefined;
  }
  if (parsed === undefined || parsed.positionals.length !== positionals || !valid(parsed.values)) {
    console.error(`usage: ${usage}\n${hint}`);
    return 2;
  }
  let result;
  try {
    const home = configHome();
    sync(configuredVault(), home);
    result = query(home, parsed.values, parsed.positionals);
  } catch (error) {
    console.error(`sb ${name}: ${(error as Error).message}`);
    return 2;
  }
  const empty = Array.isArray(result) && result.length === 0;
  if (parsed.values.json) console.log(JSON.stringify(result));
  else if (empty) console.error(`sb ${name}: nothing found`);
  else for (const line of print(result as never)) console.log(line);
  return empty ? 1 : 0;
};

export const queryCommands = Object.entries(queries).map(([name, query]) => [name, command(name, query)] as const);

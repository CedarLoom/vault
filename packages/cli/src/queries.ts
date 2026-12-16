// `cvault open [--person <name>] [--kind task|commitment]... [--limit <n>] [--json]`: the open tasks and commitments, in
// progress included, by due date, those without one last, after a sync of the index in the config folder, which writes
// only index.sqlite there and nothing to the vault. A record prints as `<note>:<line> <id> <text>`; with --json the
// records as one JSON array of objects with id, kind, note, line, heading, text, state, occurred_on, due and
// completed_on. `--person` keeps the records that involve the person or link to them, and those in their note; the name
// resolves as a link does. `--kind` is repeatable. `--limit` keeps the first n, 9999 at most. Exit 0 with results, 1
// with none, 2 on a bad call or an error.
import { parseArgs } from 'node:util';
import { type Entry, openItems, sync } from '@vault/index';
import { configHome, configuredVault } from './config.ts';

const count = (max: number) => (value: unknown) =>
  value === undefined || (/^[1-9]\d{0,3}$/.test(String(value)) && Number(value) <= max);

const entries = (list: Entry[]) => list.map((entry) => `${entry.note}:${entry.line} ${entry.id} ${entry.text}`);

const usage = 'usage: cvault open [--person <name>] [--kind task|commitment]... [--limit <n>] [--json]\na limit from 1 to 9999';

function openCommand(args: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { person: { type: 'string' }, kind: { type: 'string', multiple: true }, limit: { type: 'string' }, json: { type: 'boolean' } },
    });
  } catch {
    parsed = undefined;
  }
  const kinds = parsed?.values.kind as string[] | undefined;
  if (parsed === undefined || parsed.positionals.length !== 0 ||
    !(kinds ?? []).every((kind) => kind === 'task' || kind === 'commitment') ||
    !count(9999)(parsed.values.limit)) {
    console.error(usage);
    return 2;
  }
  let result: Entry[];
  try {
    const home = configHome();
    sync(configuredVault(), home);
    result = openItems(home, {
      person: parsed.values.person as string | undefined,
      kinds,
      limit: parsed.values.limit === undefined ? undefined : Number(parsed.values.limit),
    });
  } catch (error) {
    console.error(`cvault open: ${(error as Error).message}`);
    return 2;
  }
  const empty = result.length === 0;
  if (parsed.values.json) console.log(JSON.stringify(result));
  else if (empty) console.error('cvault open: nothing found');
  else for (const line of entries(result)) console.log(line);
  return empty ? 1 : 0;
}

export const queryCommands: [string, (args: string[]) => number][] = [['open', openCommand]];

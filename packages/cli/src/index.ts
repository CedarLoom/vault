import { readFileSync } from 'node:fs';
import { addCommands } from './add.ts';
import { checkCommand } from './check.ts';
import { dailyCommands } from './daily.ts';
import { dashboardCommands } from './dashboard.ts';
import { forgetCommands } from './forget.ts';
import { get } from './get.ts';
import { inboxCommands } from './inbox.ts';
import { mcp } from './mcp.ts';
import { queryCommands } from './queries.ts';
import { rulesCommands } from './rules.ts';
import { search } from './search.ts';
import { session } from './session.ts';
import { setupCommands } from './setup.ts';
import { decisionCommand } from './supersede.ts';
import { toolsCommands } from './tools.ts';

type Command = (args: string[]) => number | Promise<number>;

// src/ and dist/ both sit one level below the package root.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

// The commands of `sb`, by name: a new command registers here.
const commands = new Map<string, Command>([
  ...addCommands, ...queryCommands, ...setupCommands, ...inboxCommands, ...rulesCommands, ...toolsCommands, ...dailyCommands, ...dashboardCommands, ...forgetCommands, ['check', checkCommand], ['decision', decisionCommand], ['get', get],
  ['mcp', (args) => mcp(args, version)], ['search', search], ['session', session],
]);

export async function run(argv: string[]): Promise<number> {
  const [name, ...args] = argv;
  if (name === '--version') {
    console.log(version);
    return 0;
  }
  const command = name === undefined ? undefined : commands.get(name);
  if (command === undefined) {
    console.error(`usage: sb --version | sb <command>\ncommands: ${[...commands.keys()].join(', ') || 'none'}`);
    return 1;
  }
  return command(args);
}

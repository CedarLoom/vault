import { readFileSync } from 'node:fs';
import { recordCommands } from './add.ts';
import { dailyCommands } from './daily.ts';
import { dashboardCommands } from './dashboard.ts';
import { forgetCommands } from './forget.ts';
import { doctor } from './doctor.ts';
import { evidence } from './evidence.ts';
import { get } from './get.ts';
import { healthCommands } from './health.ts';
import { importCommand } from './import.ts';
import { inboxCommands } from './inbox.ts';
import { mcp } from './mcp.ts';
import { migrate } from './migrate.ts';
import { queryCommands } from './queries.ts';
import { rulesCommands } from './rules.ts';
import { search } from './search.ts';
import { sectionCommands } from './section.ts';
import { session } from './session.ts';
import { setupCommands } from './setup.ts';
import { toolsCommands } from './tools.ts';
import { validate } from './validate.ts';

type Command = (args: string[]) => number | Promise<number>;

// src/ and dist/ both sit one level below the package root.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

// The commands of `sb`, by name: a new command registers here.
const commands = new Map<string, Command>([
  ...recordCommands, ...queryCommands, ...setupCommands, ...inboxCommands, ...rulesCommands, ...toolsCommands, ...healthCommands, ...dailyCommands, ...dashboardCommands, ...sectionCommands, ...forgetCommands, ['doctor', doctor], ['evidence', evidence], ['get', get],
  ['import', importCommand], ['mcp', (args) => mcp(args, version)], ['migrate', migrate], ['search', search], ['session', session], ['validate', validate],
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

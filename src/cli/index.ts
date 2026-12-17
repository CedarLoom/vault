import { readFileSync } from 'node:fs';
import { addCommands } from './add.ts';
import { checkCommand } from './check.ts';
import { dailyCommands } from './daily.ts';
import { forgetCommands } from './forget.ts';
import { get } from './get.ts';
import { inboxCommands } from './inbox.ts';
import { noteCommands } from './note.ts';
import { obsidianCommand } from './obsidian.ts';
import { rulesCommands } from './rules.ts';
import { search } from './search.ts';
import { session } from './session.ts';
import { sourceCommands } from './source.ts';
import { setupCommands } from './setup.ts';
import { decisionCommand } from './supersede.ts';

type Command = (args: string[]) => number | Promise<number>;

// src/cli/ and dist/cli/ both sit two levels below the package root.
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

// The commands of `cvault`, by name: a new command registers here.
const commands = new Map<string, Command>([
  ...addCommands, ...setupCommands, ...inboxCommands, ...rulesCommands, ...dailyCommands, ...forgetCommands, ...noteCommands, ...sourceCommands, ['check', checkCommand], ['decision', decisionCommand], ['get', get],
  ['obsidian', obsidianCommand], ['search', search], ['session', session],
]);

export async function run(argv: string[]): Promise<number> {
  const [name, ...args] = argv;
  if (name === '--version') {
    console.log(version);
    return 0;
  }
  const usage = `usage: cvault --version | cvault --help | cvault <command>\ncommands: ${[...commands.keys()].join(', ')}`;
  if (name === '--help' || name === '-h') {
    console.log(usage);
    return 0;
  }
  const command = name === undefined ? undefined : commands.get(name);
  if (command === undefined) {
    console.error(usage);
    return 1;
  }
  return command(args);
}

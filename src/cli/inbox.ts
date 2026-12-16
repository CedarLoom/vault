// The inbox command of `cvault`:
//   cvault inbox <project|general> <file|folder>...   copies the files into inbox/<project>/ or inbox/general/, prints each path
//   cvault inbox <project|general> --text             saves standard input there as <date>.md, prints its path
// It prints a line as soon as it is made, so a run cut short still shows what it did. An item that failed goes to
// stderr as `cvault inbox: <message>`, and the others go on: exit 1. Exit 2 on a bad call or an error that stops the run.
import { readFileSync } from 'node:fs';
import { ensureVault, saveInbox } from '../core/index.ts';
import { configFile, configuredVault } from './config.ts';

type Command = (args: string[]) => number;

// Prints each result, an Error to stderr; exit 1 when one failed, 2 when the run itself stops.
export function print(name: string, results: () => Iterable<string | Error>) {
  let status = 0;
  try {
    for (const result of results()) {
      if (result instanceof Error) {
        console.error(`cvault ${name}: ${result.message}`);
        status = 1;
      } else console.log(result);
    }
  } catch (error) {
    console.error(`cvault ${name}: ${(error as Error).message}`);
    return 2;
  }
  return status;
}

const inbox: Command = (args) => {
  const [folder, ...items] = args;
  const text = items.length === 1 && items[0] === '--text';
  if (folder === undefined || items.length === 0 || (!text && items.includes('--text'))) {
    console.error('usage: cvault inbox <project|general> <file|folder>... | cvault inbox <project|general> --text');
    return 2;
  }
  return print('inbox', () => saveInbox(ensureVault(configuredVault(), configFile()), folder, text ? { text: () => readFileSync(0) } : items));
};

export const inboxCommands: [string, Command][] = [['inbox', inbox]];

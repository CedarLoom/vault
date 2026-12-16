// `cvault forget <people note> [--yes]`: previews the forget of the person of the note, such as people/Sam Lee.md, in the
// configured vault (packages/core forget.ts) and prints it as JSON: the note it deletes, the rows that mention the
// person, the other files that name them and what stays outside the notes. It writes nothing. The same call with
// `--yes` deletes only the person note and prints the same JSON; the mentions stay for the user to remove by hand.
// After a forget with `--yes`, even a failed one, the search index syncs when there is one, so no row of it keeps the
// note's text. Exit 0 on success, 1 when the core refuses the forget or the note changed after it was read, 2 on a bad
// call, a failed index sync or another error.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ConflictError, forgetPerson, previewForget, ShapeError } from '@vault/core';
import { sync } from '@vault/index';
import { configHome, configuredVault } from './config.ts';

const usage = 'usage: cvault forget <people note> [--yes]';
const client = 'cvault';

async function forget(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { yes: { type: 'boolean' } } });
  } catch {
    parsed = undefined;
  }
  const person = parsed?.positionals.length === 1 ? parsed.positionals[0] : undefined;
  if (!parsed || person === undefined) {
    console.error(usage);
    return 2;
  }
  const { yes = false } = parsed.values;
  let result;
  let home: string | undefined;
  let vault: string | undefined;
  try {
    home = configHome();
    vault = configuredVault();
    result = yes ? await forgetPerson(home, vault, person, { client }) : await previewForget(home, vault, person, { client });
  } catch (error) {
    console.error(`cvault forget: ${(error as Error).message}`);
    synced(yes, home, vault);
    return error instanceof ShapeError || error instanceof ConflictError ? 1 : 2;
  }
  console.log(JSON.stringify(result));
  return synced(yes, home, vault) ? 0 : 2;
}

// After a forget, even one whose commit failed after the delete, the search index syncs when there is one, so no row
// of it keeps text the vault no longer holds. False when the sync fails.
function synced(yes: boolean, home: string | undefined, vault: string | undefined) {
  if (!yes || home === undefined || vault === undefined || !existsSync(join(home, 'index.sqlite'))) return true;
  try {
    sync(vault, home);
    return true;
  } catch (error) {
    console.error(`cvault forget: the search index did not sync, run cvault search to sync it: ${(error as Error).message}`);
    return false;
  }
}

export const forgetCommands: [string, (args: string[]) => Promise<number>][] = [['forget', forget]];

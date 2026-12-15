// `sb forget <people note> [--first-name] [--edits] [--token <token>]`: previews the forget of the person of the note,
// such as people/Sam Lee.md, in the configured vault (packages/core forget.ts) and prints it as JSON: the rows it
// deletes, edits and still needs a text for, the front matter rows it removes, what it keeps, the daily line, the
// counts, what stays outside the notes, and a confirmation token once no row needs a text. It writes nothing to the
// vault. `--edits` reads from standard input the new texts of rows that name others, as a JSON list of
// `{ "note", "line", "text" }`, `text` null to delete the row; `--first-name` takes the rows that name the person only by
// the first name or by a name another person note shares too. The same call with `--token <token>` forgets as that preview showed it, prints as JSON the counts
// and the daily line; a token works once. After a forget with a token, even a failed one, the search index syncs when
// there is one, so no row of it keeps the forgotten text. Exit 0 on success, 1 when the core refuses the forget, its
// token or a rule, 2 on a bad call, such as edits that are not JSON, a failed index sync or another error.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ConflictError, forgetPerson, localDate, previewForget, RuleError, ShapeError, TokenError } from '@second-brain/core';
import { sync } from '@second-brain/index';
import { configHome, configuredVault } from './config.ts';

const usage = 'usage: sb forget <people note> [--first-name] [--edits] [--token <token>] [< edits]';
const client = 'sb';

async function forget(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { 'first-name': { type: 'boolean' }, edits: { type: 'boolean' }, token: { type: 'string' } } });
  } catch {
    parsed = undefined;
  }
  if (!parsed || parsed.positionals.length !== 1) {
    console.error(usage);
    return 2;
  }
  const { 'first-name': firstName, edits, token } = parsed.values;
  let input;
  try {
    input = { person: parsed.positionals[0], date: localDate(), firstName: firstName === true, edits: edits ? JSON.parse(readFileSync(0, 'utf8')) : [] };
  } catch (error) {
    console.error(`sb forget: the edits are not JSON: ${(error as Error).message}`);
    return 2;
  }
  let result;
  let home: string | undefined;
  let vault: string | undefined;
  try {
    if (!Array.isArray(input.edits)) throw new ShapeError('the edits are a JSON list of { "note", "line", "text" }');
    home = configHome();
    vault = configuredVault();
    result = token === undefined ? await previewForget(home, vault, input, { client }) : await forgetPerson(home, vault, input, token, { client });
  } catch (error) {
    console.error(`sb forget: ${(error as Error).message}`);
    synced(token, home, vault);
    return error instanceof ShapeError || error instanceof RuleError || error instanceof TokenError || error instanceof ConflictError ? 1 : 2;
  }
  console.log(JSON.stringify(result));
  return synced(token, home, vault) ? 0 : 2;
}

// After a forget, even one that failed after some notes changed, the search index syncs when there is one, so no row
// of it keeps text the vault no longer holds. False when the sync fails.
function synced(token: string | undefined, home: string | undefined, vault: string | undefined) {
  if (token === undefined || home === undefined || vault === undefined || !existsSync(join(home, 'index.sqlite'))) return true;
  try {
    sync(vault, home);
    return true;
  } catch (error) {
    console.error(`sb forget: the search index did not sync, run sb search to sync it: ${(error as Error).message}`);
    return false;
  }
}

export const forgetCommands: [string, (args: string[]) => Promise<number>][] = [['forget', forget]];

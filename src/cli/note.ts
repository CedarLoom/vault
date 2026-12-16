// `cvault note add <path> --from <file|-> [--json]`: creates one new note in the configured vault through addNote of
// src/core, which checks its kind and front matter, screens it and commits it in one batch named `note`. `<path>` is
// the note's vault-relative `.md` path; `--from` names the file of its text, `-` for stdin, which must be UTF-8. It
// prints `created <path>`; with --json the core's result as JSON: `note`, `kind` and `ids`, the block ids the core gave
// the note's records. Exit 0 when the note was written, 1 when the core refuses its kind, text, an existing note or a
// rule, 2 on a bad call, a path the gateway refuses (outside the vault, through a link or into a refused folder) or
// another error.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { addNote, ConflictError, RuleError, ShapeError } from '../core/index.ts';
import { configHome, configuredVault, writer } from './config.ts';

const usage = 'usage: cvault note add <path> --from <file|-> [--json]';

async function note(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { from: { type: 'string' }, json: { type: 'boolean' } } });
  } catch {
    parsed = undefined;
  }
  const [verb, path, ...rest] = parsed?.positionals ?? [];
  const from = parsed?.values.from;
  if (verb !== 'add' || path === undefined || rest.length > 0 || from === undefined || from === '') {
    console.error(usage);
    return 2;
  }
  let result;
  try {
    const bytes = readFileSync(from === '-' ? 0 : from);
    let text;
    try {
      // Fatal: a replacement character would change the text the screen reads. A byte order mark stays, as given.
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new Error(`${from === '-' ? 'stdin' : from} is not valid UTF-8`);
    }
    result = await addNote(configHome(), configuredVault(), path, text, writer);
  } catch (error) {
    console.error(`cvault note add: ${(error as Error).message}`);
    return error instanceof ShapeError || error instanceof RuleError || error instanceof ConflictError ? 1 : 2;
  }
  if (parsed?.values.json) console.log(JSON.stringify(result));
  else console.log(`created ${result.note}`);
  return 0;
}

// The commands of this file, by name.
export const noteCommands = [['note', note]] as const;

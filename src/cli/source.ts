// `cvault source add <file> --to <folder>/[<sub>/]<name> [--json]`: adds the UTF-8 text of `<file>`, `-` for stdin, as
// a new file in a folder the vault's schema.json refuses writes to, such as sources/, through addSource of src/core,
// which screens it and commits it in one batch named `source`. The file read stays as it is. It prints `added <path>`;
// with --json `{ "source": <path> }`, the path as the vault names its folders. Exit 0 when the file was added, 1 when
// the core refuses it by a rule, a file that exists or a folder in another case, 2 on a bad call, a file that is not UTF-8 text, a path the gateway refuses (outside a refused folder,
// deeper than one folder, through a link) or another error.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { addSource, ConflictError, loadSchema, RuleError } from '../core/index.ts';
import { configHome, configuredVault, writer } from './config.ts';

const usage = 'usage: cvault source add <file|-> --to <folder>/[<sub>/]<name> [--json]';

async function source(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { to: { type: 'string' }, json: { type: 'boolean' } } });
  } catch {
    parsed = undefined;
  }
  const [verb, from, ...rest] = parsed?.positionals ?? [];
  const to = parsed?.values.to;
  if (verb !== 'add' || from === undefined || from === '' || rest.length > 0 || to === undefined || to === '') {
    console.error(usage);
    return 2;
  }
  let text;
  try {
    const bytes = readFileSync(from === '-' ? 0 : from);
    try {
      // Fatal: a replacement character would change the text the screen reads. A NUL marks a binary file.
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      if (text.includes('\0')) throw new Error('NUL');
    } catch {
      throw new Error(`${from === '-' ? 'stdin' : from} is not UTF-8 text`);
    }
  } catch (error) {
    console.error(`cvault source add: ${(error as Error).message}`);
    return 2;
  }
  try {
    const vault = configuredVault();
    const path = await addSource(loadSchema(vault), configHome(), vault, to, text, writer);
    console.log(parsed?.values.json ? JSON.stringify({ source: path }) : `added ${path}`);
    return 0;
  } catch (error) {
    console.error(`cvault source add: ${(error as Error).message}`);
    return error instanceof RuleError || error instanceof ConflictError ? 1 : 2;
  }
}

// The commands of this file, by name.
export const sourceCommands = [['source', source]] as const;

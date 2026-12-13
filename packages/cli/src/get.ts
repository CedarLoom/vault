// `sb get <id> [--json]`: finds the line record with the block id `<id>`, with or without its caret, in the notes of the
// configured vault, as packages/core reads them. It prints `<note>:<line> <line>`; with --json the note, the line
// number, the line as the note holds it and its record in the shape of packages/schema's LineRecord. A note the core
// cannot read, such as one that is not valid UTF-8, is skipped and named on stderr. It writes nothing. Exit 0 when
// found, 1 when no line holds the id, 2 on a bad call, an id two lines hold, or an error.
import { parseArgs } from 'node:util';
import { ConflictError, notePaths, parse, read, records } from '@second-brain/core';
import { BlockId } from '@second-brain/schema';
import { configuredVault } from './config.ts';

const usage = 'usage: sb get <id> [--json]';

export function get(args: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  } catch {
    parsed = undefined;
  }
  const id = parsed?.positionals.length === 1 ? parsed.positionals[0].replace(/^\^/, '') : undefined;
  if (id === undefined || !BlockId.safeParse(id).success) {
    console.error(usage);
    return 2;
  }
  let found;
  try {
    const vault = configuredVault();
    found = notePaths(vault).flatMap((note) => {
      let text;
      try {
        ({ text } = read(vault, note));
      } catch (error) {
        // As sb validate: a note that changed while it was read, or a file system error, fails the run.
        if (error instanceof ConflictError || (error as NodeJS.ErrnoException).code !== undefined) throw error;
        console.error(`sb get: skipped ${note}: ${(error as Error).message}`);
        return [];
      }
      const lines = text.split(/\r?\n/);
      return records(parse(text), note).filter(({ record }) => record.id === id)
        .map(({ line, record }) => ({ note, line, text: lines[line - 1], record }));
    });
  } catch (error) {
    console.error(`sb get: ${(error as Error).message}`);
    return 2;
  }
  if (found.length === 0) {
    console.error(`sb get: no line holds ^${id}`);
    return 1;
  }
  if (found.length > 1) {
    console.error(`sb get: ^${id} stands on more than one line: ${found.map((one) => `${one.note}:${one.line}`).join(', ')}`);
    return 2;
  }
  const [one] = found;
  console.log(parsed!.values.json ? JSON.stringify(one) : `${one.note}:${one.line} ${one.text}`);
  return 0;
}

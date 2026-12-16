// `cvault get [--json] [--] <id>`: finds the record for a search id, with an optional caret on block ids. It prints the note,
// line number and original line. JSON includes the parsed record. It writes nothing and reports skipped notes on stderr.
// Exit 0 when found, 1 when no line holds the id, 2 on a bad call or an error.
import { parseArgs } from 'node:util';
import { findIndexedItem } from '../index/index.ts';
import { configuredVault } from './config.ts';

const usage = 'usage: cvault get [--json] [--] <id>';

export function get(args: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  } catch {
    parsed = undefined;
  }
  const rawId = parsed?.positionals.length === 1 ? parsed.positionals[0] : undefined;
  const id = rawId?.replace(/^\^/, '');
  if (!parsed || id === undefined || !/^(?:[A-Za-z0-9-]+|h:[0-9a-f]{40})$/.test(id)) {
    console.error(usage);
    return 2;
  }
  let found;
  try {
    const result = findIndexedItem(configuredVault(), id);
    for (const { note, reason } of result.skipped) console.error(`cvault get: skipped ${note}: ${reason}`);
    found = result.found;
  } catch (error) {
    console.error(`cvault get: ${(error as Error).message}`);
    return 2;
  }
  if (found === undefined) {
    console.error(`cvault get: no line holds ^${id}`);
    return 1;
  }
  console.log(parsed.values.json ? JSON.stringify(found) : `${found.note}:${found.line} ${found.text}`);
  return 0;
}

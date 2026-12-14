// `sb task tick <id> [--date <date>]`: previews the tick of the task line with the block id `<id>`, with or without its
// caret, in the configured vault, and prints as JSON its note, line number, the line before and after, and a
// confirmation token. The date is the completion date the tick writes, by default today's local date. It writes nothing
// to the vault. `sb task tick <id> --token <token>`: ticks the line as that preview showed it, through packages/core,
// and prints as JSON the `id`, `note`, `line` and `text` of the ticked line; a token works once. Exit 0 on success, 1
// when the core refuses the tick by its line, a rule or the token, 2 on a bad call or another error.
import { parseArgs } from 'node:util';
import { previewTick, RuleError, ShapeError, tickTask, TokenError } from '@second-brain/core';
import { configHome, configuredVault } from './config.ts';

const usage = 'usage: sb task tick <id> [--date <YYYY-MM-DD>] | sb task tick <id> --token <token>';
const client = 'sb';

// Today's date in the local time zone.
function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0')).join('-');
}

export async function tickCommand(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { date: { type: 'string' }, token: { type: 'string' } }, tokens: true });
  } catch {
    parsed = undefined;
  }
  const names = parsed?.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : [])) ?? [];
  if (!parsed || parsed.positionals.length !== 1 || new Set(names).size !== names.length ||
    (parsed.values.date !== undefined && parsed.values.token !== undefined)) {
    console.error(usage);
    return 2;
  }
  const id = parsed.positionals[0].replace(/^\^/, '');
  const { date, token } = parsed.values;
  let result;
  try {
    const vault = configuredVault();
    result = token === undefined ? previewTick(configHome(), vault, id, date ?? today()) :
      await tickTask(configHome(), vault, id, token, { client });
  } catch (error) {
    console.error(`sb task tick: ${(error as Error).message}`);
    return error instanceof ShapeError || error instanceof RuleError || error instanceof TokenError ? 1 : 2;
  }
  console.log(JSON.stringify(result));
  return 0;
}

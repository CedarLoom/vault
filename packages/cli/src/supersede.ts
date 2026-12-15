// `sb decision supersede <id> --date <date> --text <text> --source <source> [--ref <ref>]`: previews the supersede of
// the decision line with the block id `<id>`, with or without its caret, in the configured vault, by a new decision of
// the options, and prints as JSON its note, the old line's number in the note now, the old line before and after, the
// new line as the batch writes it with its line number in the note after the write, and a confirmation token. It writes
// nothing to the vault. The same with `--token <token>` supersedes the line as that preview showed it, through
// packages/core, and prints as JSON the new line's `id`, `note`, `line` and `text` and the old line after the edit as
// `supersedes`, each line number in the note after the write; a token works once. Exit 0 on success, 1 when the core
// refuses the supersede by its line, a rule or the token, 2 on a bad call or another error.
import { parseArgs } from 'node:util';
import { previewSupersede, RuleError, ShapeError, supersedeDecision, TokenError } from '@second-brain/core';
import { joinDashValues } from './args.ts';
import { configHome, configuredVault } from './config.ts';

const usage = 'usage: sb decision supersede <id> --date <YYYY-MM-DD> --text <text> --source <source> [--ref <ref>] [--token <token>]';
const client = 'sb';

export async function supersedeCommand(args: string[]): Promise<number> {
  const string = { type: 'string' as const };
  let parsed;
  try {
    const options = { date: string, text: string, source: string, ref: string, token: string };
    const strings = new Set(Object.keys(options).map((name) => `--${name}`));
    parsed = parseArgs({ args: joinDashValues(args, strings), allowPositionals: true, tokens: true, options });
  } catch {
    parsed = undefined;
  }
  const names = parsed?.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : [])) ?? [];
  const { date, text, source, ref, token } = parsed?.values ?? {};
  if (!parsed || parsed.positionals.length !== 1 || new Set(names).size !== names.length ||
    date === undefined || text === undefined || source === undefined) {
    console.error(usage);
    return 2;
  }
  const id = parsed.positionals[0].replace(/^\^/, '');
  const input = { date, text, source, ...(ref !== undefined && { ref }) };
  let result;
  try {
    const vault = configuredVault();
    result = token === undefined ? await previewSupersede(configHome(), vault, id, input, { client }) :
      await supersedeDecision(configHome(), vault, id, token, input, { client });
  } catch (error) {
    console.error(`sb decision supersede: ${(error as Error).message}`);
    return error instanceof ShapeError || error instanceof RuleError || error instanceof TokenError ? 1 : 2;
  }
  console.log(JSON.stringify(result));
  return 0;
}

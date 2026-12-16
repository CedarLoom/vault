// `cvault decision supersede <id> --date <date> --text <text> --source <source> [--ref <ref>] [--owner <name>]`:
// previews the supersede of the decision line with the block id `<id>`, with or without its caret, in the configured
// vault, by a new decision of the options, and prints as JSON its note, the old line's number in the note now, the old
// line before and after, the new line as the batch writes it with its line number in the note after the write. It
// writes nothing. The same with `--yes` supersedes the line as the vault is when it runs, through packages/core, and
// prints as JSON the new line's `id`, `note`, `line` and `text` and the old line after the edit as `supersedes`, each
// line number in the note after the write. Exit 0 on success, 1 when the core refuses the supersede by its line, a rule
// or a change after it was read, 2 on a bad call or another error.
import { parseArgs } from 'node:util';
import { ConflictError, previewSupersede, RuleError, ShapeError, supersedeDecision } from '@vault/core';
import { joinDashValues } from './args.ts';
import { configHome, configuredVault, writer } from './config.ts';

const usage = 'usage: cvault decision supersede <id> --date <YYYY-MM-DD> --text <text> --source <source> [--ref <ref>] [--owner <name>] [--yes]';

async function supersedeCommand(args: string[]): Promise<number> {
  const string = { type: 'string' as const };
  let parsed;
  try {
    const options = { date: string, text: string, source: string, ref: string, owner: string, yes: { type: 'boolean' as const } };
    const strings = new Set(['--date', '--text', '--source', '--ref', '--owner']);
    parsed = parseArgs({ args: joinDashValues(args, strings), allowPositionals: true, tokens: true, options });
  } catch {
    parsed = undefined;
  }
  const names = parsed?.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : [])) ?? [];
  const { date, text, source, ref, owner, yes } = parsed?.values ?? {};
  const rawId = parsed?.positionals.length === 1 ? parsed.positionals[0] : undefined;
  if (!parsed || rawId === undefined || new Set(names).size !== names.length ||
    date === undefined || text === undefined || source === undefined) {
    console.error(usage);
    return 2;
  }
  const id = rawId.replace(/^\^/, '');
  const input = { date, text, source, ...(ref !== undefined && { ref }), ...(owner !== undefined && { owner }) };
  let result;
  try {
    const vault = configuredVault();
    result = yes ? await supersedeDecision(configHome(), vault, id, input, writer) :
      await previewSupersede(configHome(), vault, id, input, writer);
  } catch (error) {
    console.error(`cvault decision supersede: ${(error as Error).message}`);
    return error instanceof ShapeError || error instanceof RuleError || error instanceof ConflictError ? 1 : 2;
  }
  console.log(JSON.stringify(result));
  return 0;
}

// `cvault decision`: supersede is its one verb.
export const decisionCommand = (args: string[]) =>
  (args[0] === 'supersede' ? supersedeCommand(args.slice(1)) : (console.error(usage), 2));

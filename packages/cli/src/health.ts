// The health commands of `sb`, by the templates and tools.json of the plugin folder <dir>:
//   sb health --dir <dir>                          checks the configured vault and changes nothing: prints the result as
//                                                  one JSON line, one summary line, then one line per optional tool of
//                                                  tools.json, present or missing, as information only
//   sb answer <id> no --dir <dir>                  records the answer no to the Health question <id> in today's note
//   sb answer <id> yes --dir <dir>                 previews the changes of a yes: prints them as JSON with a token; writes nothing
//   sb answer <id> yes --dir <dir> --token <t>     makes the changes as that preview showed them and records the answer
//   sb undo <id>                                   previews the reversal of the changes with the id: prints it as JSON with a token
//   sb undo <id> --token <t>                       reverses them as that preview showed and records the answer no
// A token works once. Exit 0 on success, 1 when the core refuses by a rule or the token, 2 on a bad call or another error.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  answerNo, answerYes, check, localDate, previewAnswer, previewUndo, readManifest, RuleError, summary, TokenError, tools, undo,
} from '@second-brain/core';
import { configFile, configHome, loadConfig } from './config.ts';

const client = 'sb';

// The config, with a vault folder that exists: the health commands make no folder.
function configured() {
  const config = loadConfig();
  if (config === null) throw new Error(`no config at ${configFile()}; run: sb init --vault <path>`);
  if (!existsSync(config.vault)) throw new Error(`the vault folder ${config.vault} is missing`);
  return config;
}

// Runs the command's work and prints its lines; undefined is a bad call.
const command = (name: string, usage: string, options: Record<string, { type: 'string' }>, work: (positionals: string[], values: Record<string, string | undefined>) => Promise<string[] | undefined> | string[] | undefined) =>
  async (args: string[]) => {
    let parsed;
    try {
      parsed = parseArgs({ args, allowPositionals: true, options, tokens: true });
    } catch {
      parsed = undefined;
    }
    const names = parsed?.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : [])) ?? [];
    let out;
    try {
      out = parsed && new Set(names).size === names.length ? await work(parsed.positionals, parsed.values as Record<string, string | undefined>) : undefined;
    } catch (error) {
      console.error(`sb ${name}: ${(error as Error).message}`);
      return error instanceof RuleError || error instanceof TokenError ? 1 : 2;
    }
    if (out === undefined) {
      console.error(usage);
      return 2;
    }
    for (const line of out) console.log(line);
    return 0;
  };

const health = command('health', 'usage: sb health --dir <plugin folder>', { dir: { type: 'string' } }, (positionals, { dir }) => {
  if (positionals.length > 0 || dir === undefined) return undefined;
  const config = configured();
  const r = check(config.vault, config, join(dir, 'templates'));
  return [JSON.stringify(r), summary(r), ...tools(readManifest(dir)).map((t) => `Optional tool: ${t.name} ${t.present ? 'present' : `missing, install: ${t.install}`}`)];
});

const answer = command('answer', 'usage: sb answer <id> yes|no --dir <plugin folder> [--token <token>]', { dir: { type: 'string' }, token: { type: 'string' } },
  async (positionals, { dir, token }) => {
    const [id, value, ...rest] = positionals;
    if (rest.length > 0 || dir === undefined || id === undefined || (value !== 'yes' && value !== 'no') || (value === 'no' && token !== undefined)) return undefined;
    const config = configured();
    const templates = join(dir, 'templates');
    if (value === 'no') return answerNo(configHome(), config.vault, config, templates, id, localDate(), { client });
    if (token === undefined) return [JSON.stringify(previewAnswer(configHome(), config.vault, config, templates, id, localDate()))];
    return answerYes(configHome(), config.vault, config, templates, id, token, { client });
  });

const undoCommand = command('undo', 'usage: sb undo <id> [--token <token>]', { token: { type: 'string' } }, async (positionals, { token }) => {
  const [id, ...rest] = positionals;
  if (rest.length > 0 || id === undefined) return undefined;
  const { vault } = configured();
  if (token === undefined) return [JSON.stringify(previewUndo(configHome(), vault, id, localDate()))];
  return undo(configHome(), vault, id, token, { client });
});

export const healthCommands: [string, (args: string[]) => Promise<number>][] = [['health', health], ['answer', answer], ['undo', undoCommand]];

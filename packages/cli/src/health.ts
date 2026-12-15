// The health commands of `sb`, by the templates and tools.json of the plugin folder <dir>:
//   sb health --dir <dir>                          checks the configured vault and changes nothing: prints the result as
//                                                  one JSON line, one summary line, then one line per optional tool of
//                                                  tools.json, present or missing, as information only
//   sb answer <id> no --dir <dir>                  records the answer no to the Health question <id> in today's note
//   sb answer <id> yes --dir <dir>                 previews the changes of a yes: prints them as JSON; writes nothing
//   sb answer <id> yes --dir <dir> --yes           makes the changes, as the vault is then, and records the answer
//   sb undo <id>                                   previews the reversal of the changes with the id: prints it as JSON
//   sb undo <id> --yes                             reverses them, as the vault is then, and records the answer no
// Exit 0 on success, 1 when the core refuses by a rule or a change after it was read, 2 on a bad call or another error.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  answerNo, answerYes, check, ConflictError, localDate, previewAnswer, previewUndo, readManifest, RuleError, summary, tools, undo,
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
const command = (name: string, usage: string, options: Record<string, { type: 'string' | 'boolean' }>, work: (positionals: string[], values: Record<string, string | boolean | undefined>) => Promise<string[] | undefined> | string[] | undefined) =>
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
      out = parsed && new Set(names).size === names.length ? await work(parsed.positionals, parsed.values) : undefined;
    } catch (error) {
      console.error(`sb ${name}: ${(error as Error).message}`);
      return error instanceof RuleError || error instanceof ConflictError ? 1 : 2;
    }
    if (out === undefined) {
      console.error(usage);
      return 2;
    }
    for (const line of out) console.log(line);
    return 0;
  };

const health = command('health', 'usage: sb health --dir <plugin folder>', { dir: { type: 'string' } }, (positionals, { dir }) => {
  if (positionals.length > 0 || typeof dir !== 'string') return undefined;
  const config = configured();
  const r = check(config.vault, config, join(dir, 'templates'));
  return [JSON.stringify(r), summary(r), ...tools(readManifest(dir)).map((t) => `Optional tool: ${t.name} ${t.present ? 'present' : `missing, install: ${t.install}`}`)];
});

const answer = command('answer', 'usage: sb answer <id> yes|no --dir <plugin folder> [--yes]', { dir: { type: 'string' }, yes: { type: 'boolean' } },
  async (positionals, { dir, yes }) => {
    const [id, value, ...rest] = positionals;
    if (rest.length > 0 || typeof dir !== 'string' || id === undefined || (value !== 'yes' && value !== 'no') || (value === 'no' && yes)) return undefined;
    const config = configured();
    const templates = join(dir, 'templates');
    if (value === 'no') return answerNo(configHome(), config.vault, config, templates, id, localDate(), { client });
    if (!yes) return [JSON.stringify(previewAnswer(configHome(), config.vault, config, templates, id, localDate()))];
    return answerYes(configHome(), config.vault, config, templates, id, localDate(), { client });
  });

const undoCommand = command('undo', 'usage: sb undo <id> [--yes]', { yes: { type: 'boolean' } }, async (positionals, { yes }) => {
  const [id, ...rest] = positionals;
  if (rest.length > 0 || id === undefined) return undefined;
  const { vault } = configured();
  if (!yes) return [JSON.stringify(previewUndo(configHome(), vault, id, localDate()))];
  return undo(configHome(), vault, id, localDate(), { client });
});

export const healthCommands: [string, (args: string[]) => Promise<number>][] = [['health', health], ['answer', answer], ['undo', undoCommand]];

// The daily run's commands of `cvault`, on the configured vault:
//   cvault daily apply <plan.json> --dir <dir>   checks the plan whole, then adds its lines to the notes, each ending with its
//                                            source and, for a record, a block id, as one commit; adds each new project
//                                            note's Tasks embed to Home.md; moves each planned file to archive/<date>/;
//                                            runs the Health step; appends the review to daily/<date>.md. <dir> is the
//                                            plugin folder, for its templates.
//   cvault daily duplicates                      prints each inbox file whose content was filed before, or matches an earlier
//                                            file of the list, as the JSON ["<file>", "<file it matches>"]; changes nothing
//   cvault daily transcripts                     prints each inbox session pointer whose host gave no transcript path, with the
//                                            path its transcript is found at, as the JSON ["<file>", "<transcript>"]
//   cvault daily msg <file>                      prints the text of the Outlook mail inbox/<file>, a .msg, as UTF-16LE
// Exit 0 on success, 1 when a file was not checked or the core refused the plan by a rule, 2 on a bad call or an error.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { applyPlan, duplicates, ensureVault, localDate, msgText, RuleError, transcripts } from '@vault/core';
import { configFile, configHome, configuredVault } from './config.ts';
import { print } from './inbox.ts';

const client = 'cvault';
const usage = 'usage: cvault daily apply <plan.json> --dir <plugin folder> | cvault daily duplicates | ' +
  'cvault daily transcripts | cvault daily msg <file>';

function readPlan(file: string) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
}

async function daily(args: string[]) {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { dir: { type: 'string' } } });
  } catch {
    parsed = undefined;
  }
  const [action, file, ...rest] = parsed?.positionals ?? [];
  const dir = parsed?.values.dir;
  const bare = file === undefined && dir === undefined;
  const ok = parsed !== undefined && rest.length === 0;
  if (ok && (action === 'duplicates' || action === 'transcripts') && bare) {
    return print('daily', () => {
      const vault = ensureVault(configuredVault(), configFile());
      return action === 'duplicates' ? duplicates(configHome(), vault) : transcripts(vault);
    });
  }
  if (ok && action === 'msg' && file !== undefined && dir === undefined) {
    return print('daily', () => [msgText(ensureVault(configuredVault(), configFile()), file)]);
  }
  if (ok && action === 'apply' && file !== undefined && dir !== undefined) {
    try {
      const vault = ensureVault(configuredVault(), configFile());
      const plan = readPlan(file);
      for await (const line of applyPlan(configHome(), vault, join(dir, 'templates'), plan, localDate(), { client })) {
        if (line instanceof Error) console.error(`cvault daily: ${line.message}`);
        else console.log(line);
      }
      return 0;
    } catch (error) {
      console.error(`cvault daily: ${(error as Error).message}`);
      return error instanceof RuleError ? 1 : 2;
    }
  }
  console.error(usage);
  return 2;
}

export const dailyCommands: [string, (args: string[]) => Promise<number> | number][] = [['daily', daily]];

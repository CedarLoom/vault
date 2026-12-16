// Obsidian vault helpers, using obsidian/ of the plugin folder <dir>:
//   cvault obsidian open                     opens the vault in Obsidian, or Obsidian's vault list when it does not know the vault yet
//   cvault obsidian prepare --dir <dir>      adds Projects.base, People.base and Home.md at the top of the vault where they are
//                                        missing, and says when Bases is off
// Prints its result. Exit 0, 2 on a bad call or an error.
import { ensureVault, openVault, prepareVault } from '@vault/core';
import { configFile, configuredVault } from './config.ts';

const usage = 'usage: cvault obsidian open | cvault obsidian prepare --dir <plugin folder>';

export async function obsidianCommand(args: string[]): Promise<number> {
  let out: string | undefined;
  try {
    const [action, flag, dir, ...rest] = args;
    const withDir = flag === '--dir' && dir !== undefined && rest.length === 0;
    if (action === 'open' && args.length === 1) out = await openVault(ensureVault(configuredVault(), configFile()));
    else if (action === 'prepare' && withDir) out = prepareVault(ensureVault(configuredVault(), configFile()), dir);
  } catch (error) {
    console.error(`cvault obsidian: ${(error as Error).message}`);
    return 2;
  }
  if (out === undefined) {
    console.error(usage);
    return 2;
  }
  console.log(out);
  return 0;
}

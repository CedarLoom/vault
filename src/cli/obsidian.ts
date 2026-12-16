// `cvault obsidian prepare --dir <dir>`: copies every file of obsidian/ of the plugin folder <dir>, subfolders such as
// .obsidian/ included, to the same path in the vault where none is, and says when Bases is off. Prints one line per
// file, created or kept. Exit 0, 2 on a bad call or an error, such as a symbolic link in obsidian/ or on the way.
import { ensureVault, prepareVault } from '../core/index.ts';
import { configFile, configuredVault } from './config.ts';

const usage = 'usage: cvault obsidian prepare --dir <plugin folder>';

export function obsidianCommand(args: string[]): number {
  let out: string | undefined;
  try {
    const [action, flag, dir, ...rest] = args;
    if (action === 'prepare' && flag === '--dir' && dir !== undefined && rest.length === 0) {
      out = prepareVault(ensureVault(configuredVault(), configFile()), dir);
    }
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

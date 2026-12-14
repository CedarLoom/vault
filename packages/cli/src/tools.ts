// The optional tools and Obsidian, by tools.json and obsidian/ of the plugin folder <dir>:
//   sb tools --dir <dir>                 one line per tool: id, name, present or missing, how to install it, purpose; runs nothing
//   sb tools --dir <dir> install <id>    runs the tool's install command, then its verify command
//   sb obsidian open                     opens the vault in Obsidian, or Obsidian's vault list when it does not know the vault yet
//   sb obsidian prepare --dir <dir>      adds Projects.base, People.base and Home.md at the top of the vault where they are
//                                        missing, and says when Bases is off
//   sb obsidian plugins --dir <dir>      installs the community plugins tools.json pins, each checked by its SHA-256
// Each prints its result. Exit 0, 2 on a bad call or an error; a plugin that failed prints every line to stderr.
import { ensureVault, install, installPlugins, openVault, prepareVault, readManifest, tools } from '@second-brain/core';
import { configFile, configuredVault } from './config.ts';

// Runs the work, printing what it returns, or its error as `sb <name>: <message>` with exit 2; undefined is a bad call.
const command = (name: string, usage: string, work: (args: string[]) => Promise<string | undefined> | string | undefined) =>
  async (args: string[]) => {
    let out;
    try {
      out = await work(args);
    } catch (error) {
      console.error(`sb ${name}: ${(error as Error).message}`);
      return 2;
    }
    if (out === undefined) {
      console.error(usage);
      return 2;
    }
    console.log(out);
    return 0;
  };

const toolsCommand = command('tools', 'usage: sb tools --dir <plugin folder> [install <id>]', (args) => {
  const [flag, dir, action, id, ...rest] = args;
  if (flag !== '--dir' || dir === undefined || rest.length > 0 || (action !== undefined && (action !== 'install' || id === undefined))) return undefined;
  const manifest = readManifest(dir);
  if (action === 'install') return install(manifest, id);
  return tools(manifest).map((tool) => `${tool.id}\t${tool.name}\t${tool.present ? 'present' : 'missing'}\t${tool.install}\t${tool.purpose}`).join('\n');
});

const obsidian = command('obsidian', 'usage: sb obsidian open | sb obsidian prepare --dir <plugin folder> | sb obsidian plugins --dir <plugin folder>', (args) => {
  const [action, flag, dir, ...rest] = args;
  const withDir = flag === '--dir' && dir !== undefined && rest.length === 0;
  if (action === 'open' && args.length === 1) return openVault(ensureVault(configuredVault(), configFile()));
  if (action === 'prepare' && withDir) return prepareVault(ensureVault(configuredVault(), configFile()), dir);
  if (action === 'plugins' && withDir) return installPlugins(ensureVault(configuredVault(), configFile()), readManifest(dir));
  return undefined;
});

export const toolsCommands: [string, (args: string[]) => Promise<number>][] = [['tools', toolsCommand], ['obsidian', obsidian]];

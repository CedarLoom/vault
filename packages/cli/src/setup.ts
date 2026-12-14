// The setup commands of `sb`: the config folder ($SECOND_BRAIN_HOME) names exactly one vault.
//   sb init --vault <path> [--offline]   writes the config once, then creates the vault; --offline also sets offline
//   sb ensure [--online]                 creates what is missing of the configured vault and prints its path; --online
//                                        exits 1 while offline is on
//   sb offline on|off                    switches the web off or back on for the skills that use it
//   sb templates --dir <folder> [add <id>]   lists the template packs of the plugin's templates folder, or switches
//                                        one on
//   sb templates remove <id>             switches a pack off
// Each prints its result. Exit 0, 1 for `ensure --online` while offline is on, 2 on a bad call or an error.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkVaultPath, ensureVault } from '@second-brain/core';
import { configFile, configHome, configJson, loadConfig, updateConfig } from './config.ts';

type Command = (args: string[]) => number;

// Runs the command's work, printing what it returns, or its error as `sb <name>: <message>` with exit 2.
const command = (name: string, usage: string, work: (args: string[]) => string | number | undefined): Command => (args) => {
  let out;
  try {
    out = work(args);
  } catch (error) {
    console.error(`sb ${name}: ${(error as Error).message}`);
    return 2;
  }
  if (out === undefined) {
    console.error(usage);
    return 2;
  }
  if (typeof out === 'number') return out;
  console.log(out);
  return 0;
};

const configured = () => {
  const config = loadConfig();
  if (config === null) throw new Error(`no config at ${configFile()}; run: sb init --vault <path>`);
  return config;
};

const init = command('init', 'usage: sb init --vault <path> [--offline]', (args) => {
  const [flag, raw, ...rest] = args;
  const offline = rest.length === 1 && rest[0] === '--offline';
  if (flag !== '--vault' || raw === undefined || (rest.length > 0 && !offline)) return undefined;
  const vault = checkVaultPath(raw);
  const config = loadConfig();
  if (config !== null && config.vault !== vault) {
    throw new Error(`${configFile()} already names the vault ${config.vault}; set SECOND_BRAIN_HOME to another folder for a second brain`);
  }
  // The vault first: a vault that cannot be created leaves no config behind that names it.
  ensureVault(vault, configFile(), true);
  if (config === null) {
    mkdirSync(configHome(), { recursive: true });
    // offline in the same write, so no failed second write leaves the web on.
    writeFileSync(configFile(), configJson({ vault, thresholds: {}, templates: [], ...(offline && { offline: true }) }), { flag: 'wx' });
  } else if (offline) {
    updateConfig((data) => {
      data.offline = true;
    });
  }
  return vault;
});

const ensure = command('ensure', 'usage: sb ensure [--online]', (args) => {
  const online = args.length === 1 && args[0] === '--online';
  if (args.length > 0 && !online) return undefined;
  const config = configured();
  if (online && config.offline) {
    console.error(`sb ensure: offline is on in ${configFile()}, so this skill stops before any network call. To allow the web, run: sb offline off`);
    return 1;
  }
  return ensureVault(config.vault, configFile());
});

// Switches the web off (on) or back on (off) for the skills that use it: dig, the URL fetch of employer and the pull
// request search of career.
const offline = command('offline', 'usage: sb offline on|off', (args) => {
  if (args.length !== 1 || !['on', 'off'].includes(args[0])) return undefined;
  configured();
  return `offline ${updateConfig((data) => {
    data.offline = args[0] === 'on';
  }).offline ? 'on' : 'off'}`;
});

export type Pack = { id: string; title?: string; summary?: string; setup?: string };

// The pack files of the templates folder but core.md, each with the keys of its front matter, by id.
export function packs(dir: string): Pack[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md') && file !== 'core.md')
    .sort()
    .map((file) => {
      const front = readFileSync(join(dir, file), 'utf8').match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
      const keys = Object.fromEntries([...front.matchAll(/^([\w-]+):(.*)$/gm)].map(([, key, value]) => [key, value.trim()]));
      return { ...keys, id: file.slice(0, -'.md'.length) };
    });
}

// Lists the packs, or switches one on (add) or off (remove) in the config. Other config keys keep their values.
const templates = command('templates', 'usage: sb templates --dir <folder> [add <id>] | sb templates remove <id>', (args) => {
  const [first, second, action, id, ...rest] = args;
  const remove = first === 'remove' && second !== undefined && action === undefined;
  if (!remove && (first !== '--dir' || second === undefined || rest.length > 0 || (action !== undefined && (action !== 'add' || id === undefined)))) {
    return undefined;
  }
  const config = configured();
  const on = config.templates ?? [];
  const switched = (list: string[]) => (updateConfig((data) => {
    data.templates = list;
  }).templates as string[]).join('\n');
  if (remove) {
    if (!on.includes(second)) throw new Error(`template "${second}" is not on`);
    return switched(on.filter((t) => t !== second));
  }
  const all = packs(second);
  if (action === undefined) return all.map((p) => `${p.id}\t${p.title}\t${on.includes(p.id) ? 'on' : 'off'}\t${p.summary}`).join('\n');
  if (!all.some((p) => p.id === id)) throw new Error(`template "${id}" has no pack file in ${second}`);
  if (on.includes(id)) throw new Error(`template "${id}" is already on`);
  // The where pack answers from the session pointers alone.
  if (id === 'where' && config.sessions === 'off') throw new Error(`template "where" needs session pointers, and sessions is "off" in ${configFile()}`);
  return switched([...on, id]);
});

export const setupCommands: [string, Command][] = [['ensure', ensure], ['init', init], ['offline', offline], ['templates', templates]];

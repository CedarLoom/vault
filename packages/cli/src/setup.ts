// The setup commands of `sb`: the config folder ($SECOND_BRAIN_HOME) names exactly one vault.
//   sb init --vault <path> [--git] [--offline]   writes the config once, then creates the vault and, where it has
//                                        none, its git repository with a first commit of its notes; --git starts one
//                                        also inside another repository; --offline also sets offline
//   sb ensure [--online]                 creates what is missing of the configured vault and prints its path; --online
//                                        exits 1 while offline is on
//   sb offline on|off                    switches the web off or back on for the skills that use it
//   sb templates --dir <folder> [add <id>]   lists the template packs of the plugin's templates folder, or switches
//                                        one on; adding crm records today as its consent date unless one is set
//   sb templates remove <id>             switches a pack off; removing crm withdraws its consent date
// Each prints its result. Exit 0, 1 for `ensure --online` while offline is on, 2 on a bad call or an error.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkVaultPath, ensureVault, gitStatus, localDate, notePaths, packs, read, type Snapshot, startRepository,
} from '@second-brain/core';
import type { Config } from '@second-brain/schema';
import { configFile, configHome, configJson, loadConfig, updateConfig } from './config.ts';

type Command = (args: string[]) => Promise<number>;

// Runs the command's work, printing what it returns, or its error as `sb <name>: <message>` with exit 2.
const command = (name: string, usage: string, work: (args: string[]) => string | number | undefined | Promise<string | undefined>): Command => async (args) => {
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
  if (typeof out === 'number') return out;
  console.log(out);
  return 0;
};

const configured = () => {
  const config = loadConfig();
  if (config === null) throw new Error(`no config at ${configFile()}; run: sb init --vault <path>`);
  return config;
};

// Starts the vault's git repository with a first commit of its notes, where it has none and git can, and says what
// happened; a note that is no valid UTF-8 stays out and is named. Git stays optional: without it, sb writes no commits.
async function repository(vault: string, nested: boolean) {
  if (existsSync(join(vault, '.git'))) return 'git: the vault keeps its repository';
  const status = gitStatus(vault, nested);
  if (!status.ok) return `${status.reason}; the vault gets no commits until it has a repository${status.reason.startsWith('git: inside') ? ' (sb init --git)' : ''}`;
  const snapshots: Snapshot[] = [];
  const skipped: string[] = [];
  for (const path of notePaths(vault)) {
    try {
      snapshots.push(read(vault, path));
    } catch (error) {
      skipped.push(`${path} (${(error as Error).message})`);
    }
  }
  let sha;
  try {
    sha = await startRepository(configHome(), vault, snapshots, { client: 'sb' });
  } catch (error) {
    return `git: no repository started: ${(error as Error).message}`;
  }
  return `git: started the repository at ${sha}${skipped.length > 0 ? `, without the notes it could not read: ${skipped.join(', ')}` : ''}`;
}

const init = command('init', 'usage: sb init --vault <path> [--git] [--offline]', async (args) => {
  const [flag, raw, ...rest] = args;
  const offline = rest.includes('--offline');
  const nested = rest.includes('--git');
  if (flag !== '--vault' || raw === undefined || new Set(rest).size !== rest.length || rest.some((arg) => arg !== '--offline' && arg !== '--git')) return undefined;
  const vault = checkVaultPath(raw);
  const config = loadConfig();
  if (config !== null && config.vault !== vault) {
    throw new Error(`${configFile()} already names the vault ${config.vault}; set SECOND_BRAIN_HOME to another folder for a second brain`);
  }
  // The vault and its repository first: a vault that cannot be created leaves no config behind that names it.
  ensureVault(vault, configFile(), true);
  mkdirSync(configHome(), { recursive: true });
  // On stderr: stdout stays the vault path.
  console.error(await repository(vault, nested));
  if (config === null) {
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

// Lists the packs, or switches one on (add) or off (remove) in the config. Other config keys keep their values.
const templates = command('templates', 'usage: sb templates --dir <folder> [add <id>] | sb templates remove <id>', (args) => {
  const [first, second, action, id, ...rest] = args;
  const remove = first === 'remove' && second !== undefined && action === undefined;
  if (!remove && (first !== '--dir' || second === undefined || rest.length > 0 || (action !== undefined && (action !== 'add' || id === undefined)))) {
    return undefined;
  }
  const config = configured();
  // The switch checks and edits the config as updateConfig reads it, so a change another run made since `config` was
  // read stays and counts.
  const switched = (change: (data: Config, on: string[]) => void) => (updateConfig((data) => {
    change(data as Config, (data as Config).templates ?? []);
  }).templates as string[]).join('\n');
  if (remove) {
    return switched((data, on) => {
      if (!on.includes(second)) throw new Error(`template "${second}" is not on`);
      data.templates = on.filter((t) => t !== second);
      // Switching crm off withdraws its consent.
      if (second === 'crm') delete data.consent;
    });
  }
  const all = packs(second);
  if (action === undefined) {
    const on = config.templates ?? [];
    return all.map((p) => `${p.id}\t${p.title}\t${on.includes(p.id) ? 'on' : 'off'}\t${p.summary}`).join('\n');
  }
  if (!all.some((p) => p.id === id)) throw new Error(`template "${id}" has no pack file in ${second}`);
  return switched((data, on) => {
    // A crm pack switched on before consent dates were kept takes today's date.
    if (on.includes(id) && !(id === 'crm' && data.consent?.crm === undefined)) throw new Error(`template "${id}" is already on`);
    // The where pack answers from the session pointers alone.
    if (id === 'where' && data.sessions === 'off') throw new Error(`template "where" needs session pointers, and sessions is "off" in ${configFile()}`);
    data.templates = on.includes(id) ? on : [...on, id];
    // The crm pack is switched on after the user's yes to its person rules: that yes is the consent people notes need.
    if (id === 'crm') data.consent = { crm: localDate(), ...data.consent };
  });
});

export const setupCommands: [string, Command][] = [['ensure', ensure], ['init', init], ['offline', offline], ['templates', templates]];

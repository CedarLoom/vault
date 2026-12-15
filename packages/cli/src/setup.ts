// The setup commands of `sb`: the config folder ($SECOND_BRAIN_HOME) names exactly one vault.
//   sb init --vault <path> [--git] [--profile personal|shared|team]
//                                        writes the config once, then creates the vault and, where it has
//                                        none, its git repository with a first commit of its notes; --git starts one
//                                        also inside another repository; --profile sets the profile of a new config,
//                                        personal when left out, or changes it in a config that names the same vault,
//                                        whose stored profile a rerun without --profile keeps
//   sb ensure                            creates what is missing of the configured vault and prints its path
//   sb templates --dir <folder> [add <id>]   lists the template packs of the plugin's templates folder, or switches
//                                        one on
//   sb templates remove <id>             switches a pack off, also one without a pack file
//   sb starter --dir <plugin folder> [add <id> [<from>=<to>...]]
//                                        lists the starters of the plugin folder's starters/, one per line with its notes,
//                                        or creates the missing notes of one in the vault, a note or folder renamed by
//                                        each <from>=<to>
// Each prints its result. Exit 0, 2 on a bad call or an error.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  checkVaultPath, createStarter, ensureVault, gitStatus, notePaths, packs, privacyWarning, read, type Snapshot, startRepository,
  starters,
} from '@second-brain/core';
import { type Config, Profile } from '@second-brain/schema';
import { configFile, configHome, configJson, loadConfig, updateConfig } from './config.ts';

type Command = (args: string[]) => Promise<number>;

// Runs the command's work, printing what it returns, or its error as `sb <name>: <message>` with exit 2.
const command = (name: string, usage: string, work: (args: string[]) => string | undefined | Promise<string | undefined>): Command => async (args) => {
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

const init = command('init', 'usage: sb init --vault <path> [--git] [--profile personal|shared|team]', async (args) => {
  let values;
  try {
    let tokens;
    ({ values, tokens } = parseArgs({ args, tokens: true, options: { vault: { type: 'string' }, git: { type: 'boolean' }, profile: { type: 'string' } } }));
    // parseArgs keeps the last value of an option given twice: refuse it, so no value is lost.
    const names = tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : []));
    if (new Set(names).size !== names.length) return undefined;
  } catch {
    return undefined;
  }
  const profile = values.profile === undefined ? undefined : Profile.safeParse(values.profile).data;
  if (values.vault === undefined || (values.profile !== undefined && profile === undefined)) return undefined;
  const vault = checkVaultPath(values.vault);
  const config = loadConfig();
  if (config !== null && config.vault !== vault) {
    throw new Error(`${configFile()} already names the vault ${config.vault}; set SECOND_BRAIN_HOME to another folder for a second brain`);
  }
  // The vault and its repository first: a vault that cannot be created leaves no config behind that names it. A
  // profile change of a configured vault creates no vault: its folder may be moved or on a drive that is not mounted.
  ensureVault(vault, configFile(), config === null || profile === undefined);
  mkdirSync(configHome(), { recursive: true });
  // On stderr: stdout stays the vault path.
  console.error(await repository(vault, values.git === true));
  if (config === null) {
    writeFileSync(configFile(), configJson({ vault, profile: profile ?? 'personal', thresholds: {}, templates: [] }), { flag: 'wx' });
  } else if (profile !== undefined && profile !== (config.profile ?? 'personal')) {
    updateConfig((data) => {
      data.profile = profile;
    });
  }
  const warning = privacyWarning(vault);
  if (warning) console.error(warning);
  return vault;
});

const ensure = command('ensure', 'usage: sb ensure', (args) => {
  if (args.length > 0) return undefined;
  return ensureVault(configured().vault, configFile());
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
    });
  }
  const all = packs(second);
  if (action === undefined) {
    const on = config.templates ?? [];
    return all.map((p) => `${p.id}\t${p.title}\t${on.includes(p.id) ? 'on' : 'off'}\t${p.summary}`).join('\n');
  }
  if (!all.some((p) => p.id === id)) throw new Error(`template "${id}" has no pack file in ${second}`);
  return switched((data, on) => {
    if (on.includes(id)) throw new Error(`template "${id}" is already on`);
    data.templates = [...on, id];
  });
});

const starter = command('starter', 'usage: sb starter --dir <plugin folder> [add <id> [<from>=<to>...]]', async (args) => {
  const [flag, dir, action, id, ...names] = args;
  if (flag !== '--dir' || dir === undefined || (action !== undefined && (action !== 'add' || id === undefined))) return undefined;
  if (action === undefined) return starters(dir).map((entry) => `${entry.id}\t${entry.notes.join(', ')}`).join('\n');
  return await createStarter(configHome(), ensureVault(configured().vault, configFile()), dir, id, names, { client: 'sb' });
});

export const setupCommands: [string, Command][] = [['ensure', ensure], ['init', init], ['starter', starter], ['templates', templates]];

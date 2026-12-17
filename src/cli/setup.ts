// The setup commands of `cvault`: the config folder ($CVAULT_HOME) names exactly one vault.
//   cvault init --vault <path> [--schema <file>] [--git] [--profile personal|shared|team]
//                                        writes the config once, then creates the vault, its schema.json from the
//                                        file when it has none, the folders and root files the schema names that are
//                                        missing, and, where it has none, its git repository with a
//                                        first commit of its notes, schema.json and .gitignore; the .gitignore
//                                        keeps inbox/, archive/ and skipped.log out of git (core ignoreRaw); without --schema the vault must
//                                        hold a schema.json; --git starts one also inside another repository;
//                                        --profile sets the profile of a new config, personal when left out, or
//                                        changes it in a config that names the same vault, whose stored profile a
//                                        rerun without --profile keeps
//   cvault ensure [--schema <file>]          creates what is missing of the configured vault: its schema.json from the
//                                        file, then the folders and root files the schema names and the .gitignore
//                                        lines; prints its path
//   cvault starter --dir <plugin folder> [add <id>]
//                                        lists the starters of the plugin folder's starters/, one per line with its notes,
//                                        or creates the missing notes of one in the vault
// Each prints its result. Exit 0, 2 on a bad call or an error.
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  checkVaultPath, createSchema, createStarter, ensureVault, gitStatus, ignoreRaw, loadSchema, notePaths, parseSchema,
  privacyWarning, read, type Snapshot, startRepository, starters, vaultFolder,
} from '../core/index.ts';
import { Profile } from '../schema/index.ts';
import { configFile, configHome, configJson, loadConfig, updateConfig, writer } from './config.ts';

type Command = (args: string[]) => Promise<number>;

// Runs the command's work, printing what it returns, or its error as `cvault <name>: <message>` with exit 2.
const command = (name: string, usage: string, work: (args: string[]) => string | undefined | Promise<string | undefined>): Command => async (args) => {
  let out;
  try {
    out = await work(args);
  } catch (error) {
    console.error(`cvault ${name}: ${(error as Error).message}`);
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
  if (config === null) throw new Error(`no config at ${configFile()}; run: cvault init --vault <path>`);
  return config;
};

// Starts the vault's git repository with a first commit of its notes, where it has none and git can, and says what
// happened; a note that is no valid UTF-8 stays out and is named. Git stays optional: without it, cvault writes no commits.
async function repository(vault: string, nested: boolean) {
  if (existsSync(join(vault, '.git'))) return 'git: the vault keeps its repository';
  const status = gitStatus(vault, nested);
  if (!status.ok) return `${status.reason}; the vault gets no commits until it has a repository${status.reason.startsWith('git: inside') ? ' (cvault init --git)' : ''}`;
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
    sha = await startRepository(configHome(), vault, snapshots, { client: 'cvault' });
  } catch (error) {
    return `git: no repository started: ${(error as Error).message}`;
  }
  return `git: started the repository at ${sha}${skipped.length > 0 ? `, without the notes it could not read: ${skipped.join(', ')}` : ''}`;
}

const init = command('init', 'usage: cvault init --vault <path> [--schema <file>] [--git] [--profile personal|shared|team]', async (args) => {
  let values;
  try {
    let tokens;
    ({ values, tokens } = parseArgs({ args, tokens: true, options: { vault: { type: 'string' }, schema: { type: 'string' }, git: { type: 'boolean' }, profile: { type: 'string' } } }));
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
    throw new Error(`${configFile()} already names the vault ${config.vault}; set CVAULT_HOME to another folder for a second vault`);
  }
  // Validate --schema before creating any vault or config folder. Without --schema, a non-profile-change init checks
  // schema.json before creating the vault; a profile change checks that the configured vault still exists first.
  if (values.schema !== undefined) {
    parseSchema(readFileSync(values.schema, 'utf8'), values.schema);
    if (lstatSync(join(vault, 'schema.json'), { throwIfNoEntry: false }) !== undefined) loadSchema(vault);
  } else if (config === null || profile === undefined) loadSchema(vault);
  // The vault and its repository first: a vault that cannot be created leaves no config behind that names it. A
  // profile change of a configured vault creates no vault: its folder may be moved or on a drive that is not mounted.
  vaultFolder(vault, configFile(), config === null || profile === undefined);
  mkdirSync(configHome(), { recursive: true });
  // Before the repository, so its first commit holds them; ensureVault confirms a pre-existing schema.json is valid too.
  if (values.schema !== undefined) await createSchema(configHome(), vault, values.schema, { client: 'cvault' });
  ensureVault(vault, configFile());
  // On stderr: stdout stays the vault path. A new repository's first commit holds the .gitignore; an existing one gets
  // it after the config is written, so a team vault commits it only on its review branch.
  const ignore = async () => {
    const line = await ignoreRaw(configHome(), vault, { client: 'cvault' });
    if (line) console.error(line);
  };
  const fresh = !existsSync(join(vault, '.git'));
  if (fresh) await ignore();
  console.error(await repository(vault, values.git === true));
  if (config === null) {
    writeFileSync(configFile(), configJson({ vault, profile: profile ?? 'personal' }), { flag: 'wx' });
  } else if (profile !== undefined && profile !== (config.profile ?? 'personal')) {
    updateConfig((data) => {
      data.profile = profile;
    });
  }
  if (!fresh) await ignore();
  const warning = privacyWarning(vault);
  if (warning) console.error(warning);
  return vault;
});

const ensure = command('ensure', 'usage: cvault ensure [--schema <file>]', async (args) => {
  const [flag, file, ...rest] = args;
  if (args.length > 0 && (flag !== '--schema' || file === undefined || rest.length > 0)) return undefined;
  if (file !== undefined) parseSchema(readFileSync(file, 'utf8'), file);
  const vault = vaultFolder(configured().vault, configFile());
  if (file !== undefined) await createSchema(configHome(), vault, file, { client: 'cvault' });
  ensureVault(vault, configFile());
  const ignore = await ignoreRaw(configHome(), vault, { client: 'cvault' });
  if (ignore) console.error(ignore);
  return vault;
});

const starter = command('starter', 'usage: cvault starter --dir <plugin folder> [add <id>]', async (args) => {
  const [flag, dir, action, id, ...rest] = args;
  if (flag !== '--dir' || dir === undefined || rest.length > 0 || (action !== undefined && (action !== 'add' || id === undefined))) return undefined;
  if (action === undefined) return starters(dir).map((entry) => `${entry.id}\t${entry.notes.join(', ')}`).join('\n');
  if (id === undefined) return undefined;
  return await createStarter(configHome(), ensureVault(configured().vault, configFile()), dir, id, writer);
});

export const setupCommands: [string, Command][] = [['ensure', ensure], ['init', init], ['starter', starter]];

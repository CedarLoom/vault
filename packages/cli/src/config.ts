// The config folder ($SECOND_BRAIN_HOME) and the vault its config.json names, for the commands of `sb`.
import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { checkVaultPath } from '@second-brain/core';
import { Config } from '@second-brain/schema';

// A schema issue as one text: what failed, the path of the failing part and the message.
export function issueText(what: string, issue: { path: PropertyKey[]; message: string }) {
  const where = [what, issue.path.map(String).join('.')].filter(Boolean).join(' ');
  return where === '' ? issue.message : `${where}: ${issue.message}`;
}

// $SECOND_BRAIN_HOME, else ~/.config/second-brain. A relative config folder is refused.
export function configHome() {
  const home = process.env.SECOND_BRAIN_HOME || join(homedir(), '.config', 'second-brain');
  if (!isAbsolute(home)) throw new Error(`SECOND_BRAIN_HOME must be an absolute path: ${home}`);
  return home;
}

export const configFile = () => join(configHome(), 'config.json');

// $SECOND_BRAIN_HOME/config.json as the schema checks it, without checking the vault path on disk, or null when missing.
export function readConfig(): Config | null {
  const file = configFile();
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`${file}: ${(error as Error).message}`);
  }
  const config = Config.safeParse(data);
  if (!config.success) throw new Error(`${file}: ${issueText('', config.error.issues[0])}`);
  return config.data;
}

// Checks the vault path of a parsed config and returns the config with its resolved vault path.
export function resolveVault(config: Config): Config {
  try {
    return { ...config, vault: checkVaultPath(config.vault) };
  } catch (error) {
    throw new Error(`${configFile()}: ${(error as Error).message}`);
  }
}

// $SECOND_BRAIN_HOME/config.json as the schema checks it, with its vault as an absolute path that checkVaultPath allows,
// or null when there is no config.
export function loadConfig() {
  const config = readConfig();
  return config === null ? null : resolveVault(config);
}

// The vault that $SECOND_BRAIN_HOME/config.json names.
export function configuredVault() {
  const config = loadConfig();
  if (config === null) throw new Error(`no config at ${configFile()}; run: sb init --vault <path>`);
  return config.vault;
}

// The text of config.json that updateConfig writes for its keys.
export const configJson = (data: Record<string, unknown>) => `${JSON.stringify(data, null, 2)}\n`;

// Rewrites $SECOND_BRAIN_HOME/config.json with `change` applied to its keys as stored; the other keys keep their values.
// `backup`, when given, names a file of the config folder that first takes the config's bytes, created only where no file is, with
// the config's mode. The config is written through its real path, so a symlinked config stays a symlink, by a temporary
// file of its mode and a rename, after a check that it did not change since it was read. The config as read and as
// changed must pass the schema. Returns the keys as written.
// Known limit: config writes take no lock, so a write by another run between that check and the rename is lost.
export function updateConfig(change: (data: Record<string, unknown>) => void, backup?: string) {
  const file = realpathSync(join(configHome(), 'config.json'));
  // One descriptor gives the stat and the bytes, so both describe the same file.
  const fd = openSync(file, 'r');
  let before, raw;
  try {
    before = fstatSync(fd);
    raw = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  const data = JSON.parse(raw);
  // Checked as read and as changed: another run may have changed the config since the caller read it.
  const check = () => {
    const checked = Config.safeParse(data);
    if (!checked.success) throw new Error(`${file}: ${issueText('', checked.error.issues[0])}`);
  };
  check();
  change(data);
  check();
  const mode = before.mode & 0o777;
  if (backup !== undefined) {
    try {
      writeFileSync(join(configHome(), backup), raw, { flag: 'wx', mode });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`${join(configHome(), backup)} exists: move it away first`);
      throw error;
    }
  }
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  let out;
  try {
    out = openSync(temp, 'wx', mode);
    try {
      writeFileSync(out, configJson(data));
    } finally {
      closeSync(out);
    }
    const now = lstatSync(file);
    if (now.ino !== before.ino || now.size !== before.size || now.mtimeMs !== before.mtimeMs) {
      throw new Error(`${file} changed while it was written; run the command again`);
    }
    renameSync(temp, file);
  } catch (error) {
    // The config stayed as it was, so its backup goes: a backup left behind would refuse the next run.
    if (backup !== undefined) rmSync(join(configHome(), backup), { force: true });
    // Only a temporary file this run made: a name another process took stays.
    if (out !== undefined) rmSync(temp, { force: true });
    throw error;
  }
  return data;
}

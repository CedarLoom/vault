// The config folder ($SECOND_BRAIN_HOME) and the vault its config.json names, for the commands of `cvault`.
import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { checkVaultPath, type Options, readConfig as readCoreConfig } from '@vault/core';
import { Config, issueText } from '@vault/schema';

// $SECOND_BRAIN_HOME, else ~/.config/second-brain. A relative config folder is refused.
export function configHome() {
  const home = process.env.SECOND_BRAIN_HOME || join(homedir(), '.config', 'second-brain');
  if (!isAbsolute(home)) throw new Error(`SECOND_BRAIN_HOME must be an absolute path: ${home}`);
  return home;
}

export const configFile = () => join(configHome(), 'config.json');

// $SECOND_BRAIN_HOME/config.json as the schema checks it, without checking the vault path on disk, or null when missing.
export const readConfig = () => readCoreConfig(configHome());

// The options of a write by cvault. A shared vault's pull or push the gateway could not make goes to stderr; the write
// stands, its commits stay local and the next write's push takes them along.
export const writer: Options = {
  client: 'cvault',
  onEvent: (event) => {
    if (event.type === 'sync.failed') process.stderr.write(`cvault: the ${event.step} of the shared vault failed, so its commits stay local: ${event.reason}\n`);
  },
};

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
  if (config === null) throw new Error(`no config at ${configFile()}; run: cvault init --vault <path>`);
  return config.vault;
}

// The text of config.json that updateConfig writes for its keys.
export const configJson = (data: Record<string, unknown>) => `${JSON.stringify(data, null, 2)}\n`;

// Rewrites $SECOND_BRAIN_HOME/config.json with `change` applied to its keys as stored; the other keys keep their values.
// The config is written through its real path, so a symlinked config stays a symlink, by a temporary file of its mode
// and a rename, after a check that it did not change since it was read. The config as read and as changed must pass
// the schema. Returns the keys as written.
// Known limit: config writes take no lock, so a write by another run between that check and the rename is lost.
export function updateConfig(change: (data: Record<string, unknown>) => void) {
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
    if (!checked.success) {
      const first = checked.error.issues[0];
      throw new Error(`${file}: ${first ? issueText('', first) : checked.error.message}`);
    }
  };
  check();
  change(data);
  check();
  const mode = before.mode & 0o777;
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
    // Only a temporary file this run made: a name another process took stays.
    if (out !== undefined) rmSync(temp, { force: true });
    throw error;
  }
  return data;
}

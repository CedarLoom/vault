// The vault in Obsidian. Obsidian's own files outside the vault are read, never written. In the vault, each step only
// creates a file that is missing: a file that exists is kept as it is and named in the output.
import { spawn } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMissing } from './vault.ts';

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// Obsidian's list of the vaults it knows (obsidian.json in its app data folder), as resolved paths. A list it cannot
// read counts as empty: the vault list is then the safe way in.
function knownVaults() {
  const home = homedir();
  const files = process.platform === 'darwin' ?
    [join(home, 'Library/Application Support/obsidian/obsidian.json')] :
    [
      join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'obsidian/obsidian.json'),
      join(home, '.var/app/md.obsidian.Obsidian/config/obsidian/obsidian.json'),
      join(home, 'snap/obsidian/current/.config/obsidian/obsidian.json'),
    ];
  const paths: string[] = [];
  for (const file of files) {
    try {
      const vaults = Object.values(JSON.parse(readFileSync(file, 'utf8'))?.vaults ?? {}) as { path?: unknown }[];
      for (const vault of vaults) if (typeof vault?.path === 'string') paths.push(resolve(vault.path));
    } catch {
      // Missing, unreadable or half-written.
    }
  }
  return paths;
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

// Opens the vault in Obsidian. Its obsidian://open URI opens only a vault Obsidian knows, by the path it stored; for
// another folder Obsidian shows an error, so that gets the vault list, where the user opens the folder once.
export async function openVault(vault: string) {
  const known = knownVaults().find((path) => real(path) === real(vault));
  const step = `In Obsidian, choose Open folder as vault and pick ${vault}`;
  if (process.platform !== 'darwin' && process.platform !== 'linux') return `${step}.`;
  const uri = known ? `obsidian://open?path=${encodeURIComponent(known)}` : 'obsidian://choose-vault';
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  // Detached: outside a desktop environment xdg-open may run Obsidian in the foreground until it quits.
  const child = spawn(opener, [uri], { detached: true, stdio: 'ignore' });
  await new Promise((ok, fail) => child.once('spawn', ok).once('error', (error) => fail(new Error(`${opener} ${uri} failed: ${error.message}`))));
  child.unref();
  return known ? `opened ${vault} in Obsidian` : `opened Obsidian's vault list. ${step}; Obsidian then knows the vault.`;
}

// The JSON of a file, or null when it is missing or does not parse.
function readJson(path: string) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError || code(error) === 'ENOENT') return null;
    throw error;
  }
}

// Adds the views Projects.base and People.base and the home note Home.md of the plugin folder's obsidian/ at the top
// of the vault, only where they are missing, and says when Bases is off. Obsidian switches Bases on by default, also
// where core-plugins.json lacks it, so only an explicit off is the user's.
export function prepareVault(vault: string, dir: string) {
  const lines = [];
  for (const name of ['Projects.base', 'People.base', 'Home.md']) {
    lines.push(`${createMissing(join(vault, name), readFileSync(join(dir, 'obsidian', name))) ? 'created' : 'kept'} ${name}`);
  }
  if (readJson(join(vault, '.obsidian/core-plugins.json'))?.bases === false) {
    lines.push('Bases is off in .obsidian/core-plugins.json: switch it on under Settings > Core plugins');
  }
  return lines.join('\n');
}

// The vault in Obsidian. Obsidian's own files outside the vault are read, never written. In the vault, each step only
// creates a file that is missing: a file that exists is kept as it is and named in the output.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Manifest, Plugin } from './tools.ts';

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

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

// Writes the file only when it is missing; returns whether it did.
function createMissing(path: string, data: string | Buffer) {
  try {
    writeFileSync(path, data, { flag: 'wx' });
    return true;
  } catch (error) {
    if (code(error) !== 'EEXIST') throw error;
    return false;
  }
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

// Each asset of the plugin, downloaded in full and checked against its pinned SHA-256 before anything is written.
async function download(plugin: Plugin) {
  const files: Record<string, string | Buffer> = {};
  for (const [name, { url, sha256 }] of Object.entries(plugin.assets)) {
    const fail = (why: string) => new Error(`${url}: ${why}; nothing written for ${plugin.name}`);
    let data;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw fail(`HTTP ${response.status}`);
      data = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      const { message, cause } = error as Error & { cause?: { message?: string } };
      throw message.startsWith(url) ? error : fail(cause?.message ?? message);
    }
    const sum = createHash('sha256').update(data).digest('hex');
    if (sum !== sha256) throw fail(`SHA-256 ${sum} is not the pinned ${sha256}`);
    files[name] = data;
  }
  return files;
}

const exists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error;
    return false;
  }
};

// Installs a plugin into its missing folder: written in full outside plugins/, which Obsidian scans, then renamed into
// place, so Obsidian never loads a part. Returns whether it did; a folder that appeared meanwhile is kept.
async function installPlugin(plugin: Plugin, vault: string, target: string) {
  const files = await download(plugin);
  if (plugin.data) files['data.json'] = json(plugin.data);
  const stage = mkdtempSync(join(vault, '.obsidian/.install-'));
  try {
    for (const [name, data] of Object.entries(files)) writeFileSync(join(stage, name), data, { flag: 'wx' });
    chmodSync(stage, 0o755);
    if (exists(target)) return false;
    renameSync(stage, target);
    return true;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// Installs each plugin tools.json pins for Obsidian whose folder is missing, with its settings, and switches on those
// it installs. A plugin folder that is there is kept with its settings, even where it has none: Tasks without data.json
// runs on its emoji format, which the user may rely on. A plugin that fails is named and the others go on; the step then
// throws with every line.
export async function installPlugins(vault: string, manifest: Manifest) {
  const dir = join(vault, '.obsidian/plugins');
  mkdirSync(dir, { recursive: true });
  const obsidian = Object.hasOwn(manifest, 'obsidian') ? manifest.obsidian : undefined;
  if (!obsidian) throw new Error('no obsidian entry in tools.json');
  const pinned = obsidian.plugins ?? [];
  const lines = [];
  const installed = [];
  let failed = false;
  for (const plugin of pinned) {
    const target = join(dir, plugin.id);
    try {
      if (!exists(target) && (await installPlugin(plugin, vault, target))) {
        installed.push(plugin);
        lines.push(`installed ${plugin.name} ${plugin.version} in .obsidian/plugins/${plugin.id}${plugin.data ? ` with ${JSON.stringify(plugin.data)}` : ''}`);
        continue;
      }
    } catch (error) {
      failed = true;
      lines.push(`failed: ${(error as Error).message}`);
      continue;
    }
    lines.push(`kept .obsidian/plugins/${plugin.id}: ${plugin.name} is already there`);
    const data = plugin.data;
    if (!data) continue;
    const have = readJson(join(target, 'data.json'));
    const off = Object.keys(data).filter((key) => have?.[key] !== data[key]);
    if (off.length) {
      const why = off.map((key) => `${key} is ${have?.[key] === undefined ? 'not set, so the default' : JSON.stringify(have[key])}, not ${JSON.stringify(data[key])}`);
      lines.push(`kept the ${plugin.name} settings: ${why.join(', ')}; change it in the ${plugin.name} settings`);
    }
  }
  const list = join(vault, '.obsidian/community-plugins.json');
  if (installed.length && createMissing(list, json(installed.map((plugin) => plugin.id)))) {
    lines.push(`created .obsidian/community-plugins.json: ${installed.map((plugin) => plugin.name).join(' and ')} on`);
  }
  const on = readJson(list);
  const off = pinned.filter((plugin) => exists(join(dir, plugin.id)) && !(Array.isArray(on) && on.includes(plugin.id)));
  if (off.length) lines.push(`switch on ${off.map((plugin) => plugin.name).join(' and ')} under Settings > Community plugins`);
  if (failed) throw new Error(lines.join('\n'));
  return lines.join('\n');
}

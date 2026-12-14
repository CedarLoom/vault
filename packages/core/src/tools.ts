// The optional tools of the plugin's tools.json: none is required, and the vault works without them. Listing runs
// nothing; install runs the tool's install command, then its verify command, only after the user's yes.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

// How a tool is found, installed and verified on one platform; each command an argv run without a shell.
type Platform = { detect: { paths: string[]; commands: string[] }; install: string[]; verify: string[] };
// A community plugin of Obsidian, pinned by version and by the SHA-256 of each asset, with the settings it starts with.
export type Plugin = {
  id: string; name: string; version: string; assets: Record<string, { url: string; sha256: string }>;
  data?: Record<string, unknown>;
};
export type Tool = { name: string; purpose: string; download: string; plugins?: Plugin[] } & Partial<Record<NodeJS.Platform, Platform>>;
export type Manifest = Record<string, Tool>;

// tools.json of the plugin folder `dir`.
export const readManifest = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8'));

const expand = (path: string) => (path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);

// Whether an executable of that name is on the PATH.
const onPath = (name: string) =>
  (process.env.PATH ?? '').split(delimiter).filter(Boolean).some((dir) => {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });

// Each tool with whether it is present, and how to install it here: the command, or the download link where this
// platform has none or its installer is not on the PATH.
export function tools(manifest: Manifest) {
  return Object.entries(manifest).map(([id, tool]) => {
    const platform = tool[process.platform];
    const present = !!platform &&
      (platform.detect.paths.some((path) => existsSync(expand(path))) || platform.detect.commands.some(onPath));
    const install = platform && onPath(platform.install[0]) ? platform.install.join(' ') : tool.download;
    return { id, name: tool.name, purpose: tool.purpose, present, install };
  });
}

// Runs the tool's install command without a shell, then its verify command; throws when either fails.
export function install(manifest: Manifest, id: string) {
  const tool = Object.hasOwn(manifest, id) ? manifest[id] : undefined;
  if (!tool) throw new Error(`no tool "${id}" in tools.json`);
  const platform = tool[process.platform];
  if (!platform || !onPath(platform.install[0])) throw new Error(`no install command for ${tool.name} here; download it from ${tool.download}`);
  for (const argv of [platform.install, platform.verify]) {
    const run = spawnSync(argv[0], argv.slice(1), { stdio: ['ignore', 'inherit', 'inherit'] });
    if (run.status !== 0) throw new Error(`${argv.join(' ')} failed${run.error ? `: ${run.error.message}` : ` with exit code ${run.status}`}`);
  }
  return `installed ${tool.name}`;
}

// The vault folder: where it may lie, its starter folders and files, and the session pointers the hooks leave in its
// inbox/. Each write here creates what is missing and overwrites nothing.
import { type Dirent, existsSync, mkdirSync, readdirSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const vaultFolders = ['inbox', 'archive', 'projects', 'people', 'daily', 'research'];
export const vaultFiles: Record<string, string> = {
  'goals.md': '# Goals\n\nWhat you want to achieve at work, and who should see it.\n',
  'rules.md': '# Rules\n\nWhat may and may not go into this vault, under your employer\'s rules.\n\n## Employer rules\n\n## Your rules\n',
};

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// ~ and ~/... as below the home folder; any other path as written.
export const expandHome = (path: string) => (path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path);

// The path with symlinks resolved as far as it exists, so a link into ~/Documents counts as ~/Documents.
export function realPath(path: string): string {
  const rest: string[] = [];
  let hops = 0;
  for (let dir = path; ;) {
    try {
      return join(realpathSync(dir), ...rest.reverse());
    } catch (error) {
      if (code(error) !== 'ENOENT' || dir === dirname(dir)) throw error;
      // A dangling symlink: follow it to where its target would be.
      let target = null;
      try {
        target = readlinkSync(dir);
      } catch (err) {
        if (code(err) !== 'ENOENT' && code(err) !== 'EINVAL') throw err;
      }
      if (target !== null) {
        if (++hops > 40) {
          throw Object.assign(new Error(`ELOOP: too many symbolic links encountered, realPath '${path}'`), { code: 'ELOOP' });
        }
        dir = resolve(dirname(dir), target);
        continue;
      }
      rest.push(relative(dirname(dir), dir));
      dir = dirname(dir);
    }
  }
}

// On macOS, folds a path to NFC lowercase with /System/Volumes/Data stripped, so comparisons match what APFS and its
// firmlinks treat as the same folder.
// shortcut: compares case-insensitively as APFS does by default (~/documents is ~/Documents); on a case-sensitive volume
// a folder such as ~/documents gets a needless privacy warning, and the home check folds case too.
const fold = (path: string) => (process.platform === 'darwin'
  ? path.normalize('NFC').toLowerCase().replace(/^\/system\/volumes\/data(?=\/|$)/, '') || sep
  : path);

// The path with symlinks resolved and, on macOS, folded for case, NFC and /System/Volumes/Data.
const pathKey = (path: string) => fold(realPath(path));

const atOrAbove = (dir: string, target: string) => {
  const up = relative(dir, target);
  return up.split(sep)[0] !== '..' && !isAbsolute(up);
};

// The absolute path of the vault, or an error with the reason it is refused: a relative path, the home folder or one
// above it.
export function checkVaultPath(raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('the vault path must be a non-empty string');
  const path = expandHome(raw.trim());
  if (!isAbsolute(path)) throw new Error(`the vault path must be absolute or start with ~/: ${raw}`);
  const vault = resolve(path);
  const home = resolve(homedir());
  const real = pathKey(vault);
  if (atOrAbove(real, pathKey(home)) || atOrAbove(fold(vault), fold(home)) || atOrAbove(real, pathKey(dirname(home)))) {
    throw new Error(`the vault must be a folder of its own, not your home folder or one above it: ${raw}`);
  }
  return vault;
}

// On macOS, the warning for a vault under ~/Desktop or ~/Documents, which works in a session but not in a scheduled
// run (docs/agents/macos-privacy.md); else undefined.
export function privacyWarning(path: string) {
  if (process.platform !== 'darwin') return undefined;
  const real = pathKey(resolve(expandHome(path)));
  for (const name of ['Desktop', 'Documents']) {
    const blocked = pathKey(join(homedir(), name));
    if (real === blocked || real.startsWith(blocked + sep)) {
      return `the vault is under ~/${name}: macOS privacy protection blocks scheduled jobs there, so a scheduled daily run could not read or write it`;
    }
  }
  return undefined;
}

// Creates the vault's missing folders and starter files; never overwrites one that exists. Only `create` makes the vault
// folder itself: a missing one may be moved or unmounted, and an empty copy would split the notes. `config` is the
// config file that names the vault, for the message. Returns the vault.
export function ensureVault(vault: string, config: string, create = false) {
  if (!create && !existsSync(vault)) {
    throw new Error(`the vault folder ${vault} is missing: it may be moved or on a drive that is not mounted. Fix the path in ${config}, or run sb init with it to create an empty vault there`);
  }
  for (const folder of vaultFolders) mkdirSync(join(vault, folder), { recursive: true });
  for (const [name, text] of Object.entries(vaultFiles)) {
    try {
      writeFileSync(join(vault, name), text, { flag: 'wx' });
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
    }
  }
  return vault;
}

// A session id and a host name go into file names, so they may hold no path.
export const isSessionId = (id: unknown): id is string => typeof id === 'string' && /^[\w.-]+$/.test(id) && !/^\.+$/.test(id);
export const isHost = (host: unknown): host is string => typeof host === 'string' && /^[a-z0-9-]+$/.test(host);

export type Session = { host: string; sessionId: string; transcriptPath?: unknown; cwd?: unknown };

// Writes the session's pointer as a new file in inbox/ of an existing vault, with what is missing of the vault created
// first, and returns its path. The pointer names the session and its transcript; it copies nothing from it.
export function writePointer(vault: string, config: string, { host, sessionId, transcriptPath, cwd }: Session) {
  if (!isHost(host)) throw new Error(`unusable host: ${JSON.stringify(host)}`);
  if (!isSessionId(sessionId)) throw new Error(`unusable session id: ${JSON.stringify(sessionId)}`);
  const inbox = join(ensureVault(vault, config), 'inbox');
  const ended = new Date().toISOString();
  const pointer = {
    agent: host,
    project: (typeof cwd === 'string' && basename(cwd)) || null,
    session_id: sessionId,
    transcript_path: (typeof transcriptPath === 'string' && transcriptPath) || null,
    ended_at: ended,
  };
  const file = join(inbox, `session-${ended.replace(/[:.]/g, '-')}-${host}-${sessionId}.json`);
  writeFileSync(file, `${JSON.stringify(pointer, null, 2)}\n`, { flag: 'wx' });
  return file;
}

// A host's folder, from its variable when set, else from the home folder.
function hostDir(variable: string, fallback: string) {
  const dir = process.env[variable];
  if (dir && !isAbsolute(dir)) throw new Error(`${variable} must be an absolute path: ${dir}`);
  return dir || join(homedir(), fallback);
}

// The transcript of a session whose host gave no path, where the host keeps it, or null. Names are compared whole,
// never as a pattern. Claude Code: <config>/projects/<folder>/<id>.jsonl. Codex:
// <home>/sessions/<y>/<m>/<d>/rollout-<time>-<id>.jsonl, or archived_sessions/.
export function findTranscript(host: unknown, id: unknown): string | null {
  if (!isSessionId(id)) return null;
  // The entries of a folder that pass keep, as sorted paths. A folder that is not there, or that this user cannot read,
  // holds no transcript the daily run could read.
  const entries = (dir: string, keep: (entry: Dirent) => boolean) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter(keep).map((entry) => join(dir, entry.name)).sort();
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(code(error) ?? '')) return [];
      throw error;
    }
  };
  const list = (dir: string) => entries(dir, (entry) => entry.isDirectory());
  const files = (dir: string, match: (name: string) => boolean) => entries(dir, (entry) => entry.isFile() && match(entry.name));
  if (host === 'claude-code') {
    return list(join(hostDir('CLAUDE_CONFIG_DIR', '.claude'), 'projects')).flatMap((dir) => files(dir, (name) => name === `${id}.jsonl`))[0] ?? null;
  }
  if (host === 'codex') {
    const root = hostDir('CODEX_HOME', '.codex');
    const days = list(join(root, 'sessions')).flatMap(list).flatMap(list);
    const rollout = (name: string) => name.match(/^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(.+)\.jsonl$/)?.[1] === id;
    return [...days, join(root, 'archived_sessions')].flatMap((dir) => files(dir, rollout))[0] ?? null;
  }
  return null;
}

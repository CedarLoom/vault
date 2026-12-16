// The vault folder: where it may lie, the folders and files its schema names, and the session pointers the hooks leave
// in its inbox/. Each write here creates what is missing and overwrites nothing.
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { locateNew, type NoteWrite, type Options, writeNotes } from './gateway.ts';
import { loadSchema } from './schema.ts';

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// Writes the file only when it is missing; returns whether it did.
export function createMissing(path: string, data: string | Buffer) {
  try {
    writeFileSync(path, data, { flag: 'wx' });
    return true;
  } catch (error) {
    if (code(error) !== 'EEXIST') throw error;
    return false;
  }
}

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

// The vault folder, which must exist: a missing one may be moved or unmounted, and an empty copy would split the notes.
// Only `create` makes it. `config` is the config file that names the vault, for the message. Returns the vault.
export function vaultFolder(vault: string, config: string, create = false) {
  if (create) mkdirSync(vault, { recursive: true });
  else if (!existsSync(vault)) {
    throw new Error(`the vault folder ${vault} is missing: it may be moved or on a drive that is not mounted. Fix the path in ${config}, or run cvault init with it to create an empty vault there`);
  }
  return vault;
}

// Creates the folders and root files the vault's schema.json names that are missing; never overwrites one that exists.
// Returns the vault.
export function ensureVault(vault: string, config: string) {
  const schema = loadSchema(vaultFolder(vault, config));
  for (const folder of schema.folders) mkdirSync(join(vault, folder), { recursive: true });
  for (const [name, text] of Object.entries(schema.files)) createMissing(join(vault, name), text);
  return vault;
}

// The starters of the plugin folder `dir`: each folder of its starters/, by id, with the paths of its notes, sorted.
export function starters(dir: string) {
  const root = join(dir, 'starters');
  return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
    .map((id) => ({
      id,
      notes: (readdirSync(join(root, id), { recursive: true }) as string[]).filter((path) => path.endsWith('.md')).map((path) => path.split(sep).join('/')).sort(),
    }));
}

// Creates the notes of the starter `id` of the plugin folder `dir` that are missing in the vault, in one `starter` batch
// of the write gateway (writeNotes), and returns one line per note, created or kept, with its path as it lands on disk.
// `home` is the config folder. Every path is checked before the batch: a note goes into no raw folder (inbox/,
// archive/), no folder the schema creates or refuses and no dot folder, also through a symbolic link, lies inside the vault, has
// folders only on its way, and lands where no root file of the schema or of the plugin folder's obsidian/ does.
export async function createStarter(home: string, vault: string, dir: string, id: string, options: Options) {
  const starter = starters(dir).find((entry) => entry.id === id);
  if (starter === undefined) throw new Error(`no starter "${id}" in ${join(dir, 'starters')}`);
  // shortcut: folds case as APFS does by default, so Inbox/ is refused also on a case-sensitive volume; fold by volume
  // when a user needs such a folder.
  const schema = loadSchema(vault);
  // A starter note in a folder of the schema would become a note of its kind, such as a project note.
  const fixed = ['inbox', 'archive', ...schema.folders, ...schema.refused].map((name) => name.toLowerCase());
  // The root files of the schema and of the plugin folder's obsidian/, which cvault obsidian prepare adds, are taken.
  const obsidian = existsSync(join(dir, 'obsidian')) ? readdirSync(join(dir, 'obsidian')) : [];
  const taken = new Set([...Object.keys(schema.files), ...obsidian].map((name) => name.toLowerCase()));
  const plan = starter.notes.map((path) => {
    const parts = path.split('/');
    const refused = new Error(`not a note path inside the vault and outside its raw, schema and refused folders: ${path}`);
    if (/[\\\0]/.test(path) || parts.some((part) => part === '' || part.startsWith('.')) ||
      fixed.includes((parts[0] ?? '').toLowerCase())) throw refused;
    // The real folders, so a symbolic link into such a folder or a dot folder is refused too; throws for a file on the way.
    const { root, folder, missing, name } = locateNew(vault, path);
    const real = relative(root, join(folder, ...missing, name)).split(sep);
    if (fixed.includes((real[0] ?? '').toLowerCase()) || real.some((part) => part.startsWith('.'))) throw refused;
    const landed = real.join('/');
    if (taken.has(landed.toLowerCase())) throw new Error(`${path} lands on ${landed}, a root file of the schema or of obsidian/, or another note of the starter`);
    taken.add(landed.toLowerCase());
    const exists = missing.length === 0 && lstatSync(join(folder, name), { throwIfNoEntry: false }) !== undefined;
    return { landed, exists, text: readFileSync(join(dir, 'starters', id, path), 'utf8') };
  });
  const writes = plan.filter((note) => !note.exists).map(({ landed, text }): NoteWrite => ({ note: landed, kind: 'create', text }));
  const { changed } = await writeNotes(schema, home, vault, 'starter', writes, options);
  return plan.map(({ landed }) => `${changed.includes(landed) ? 'created' : 'kept'} ${landed}`).join('\n');
}

// A session id and a host name go into file names, so they may hold no path.
export const isSessionId = (id: unknown): id is string => typeof id === 'string' && /^[\w.-]+$/.test(id) && !/^\.+$/.test(id);
export const isHost = (host: unknown): host is string => typeof host === 'string' && /^[a-z0-9-]+$/.test(host);

export type Session = { host: string; sessionId: string; transcriptPath?: unknown; cwd?: unknown };

// Writes the session's pointer as a new file in inbox/ of an existing vault, created when missing, and returns its path. The pointer names the session and its transcript; it copies nothing from it.
export function writePointer(vault: string, config: string, { host, sessionId, transcriptPath, cwd }: Session) {
  if (!isHost(host)) throw new Error(`unusable host: ${JSON.stringify(host)}`);
  if (!isSessionId(sessionId)) throw new Error(`unusable session id: ${JSON.stringify(sessionId)}`);
  const inbox = join(vaultFolder(vault, config), 'inbox');
  mkdirSync(inbox, { recursive: true });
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

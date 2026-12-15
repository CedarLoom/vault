// The vault's inbox/: items the user hands over (saveInbox), files the exports folder of another assistant holds
// (fileExports), and the file moves and copies both make. Nothing here overwrites or deletes a vault file: a taken name
// gets -1, -2 and so on.
import {
  closeSync, constants, copyFileSync, existsSync, fchmodSync, fstatSync, futimesSync, linkSync, lstatSync, mkdirSync,
  mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, type Stats, statSync, unlinkSync,
  utimesSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { checkVaultPath, realPath } from './vault.ts';

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// The local date of a time as YYYY-MM-DD, by default today.
export const localDate = (time = Date.now()) =>
  new Date(time - new Date(time).getTimezoneOffset() * 60000).toISOString().slice(0, 10);

// Copies the file to a name that must be free, with its modification time; a failed copy leaves no partial file.
function copyInto(src: string, dest: string) {
  copyFileSync(src, dest, constants.COPYFILE_EXCL);
  try {
    const { atime, mtime } = statSync(src);
    utimesSync(dest, atime, mtime);
  } catch (error) {
    unlinkSync(dest);
    throw error;
  }
}

// Moves a regular file into the folder without overwriting anything there: a taken name gets -1, -2 and so on. Returns
// the new path. A hard link, or on a volume without them (exFAT, FAT) an exclusive copy, fails on a taken name where
// rename replaces it, so a concurrent move that takes the name first keeps its file. A failed removal of the source
// takes the new name back.
export function moveInto(src: string, dir: string, name = basename(src)) {
  const ext = extname(name);
  mkdirSync(dir, { recursive: true });
  let link = true;
  for (let n = 0; ; n++) {
    const dest = join(dir, n ? `${basename(name, ext)}-${n}${ext}` : name);
    try {
      if (link) linkSync(src, dest);
      else copyInto(src, dest);
    } catch (error) {
      if (code(error) === 'EEXIST') continue;
      if (!link || (code(error) !== 'ENOTSUP' && code(error) !== 'EPERM')) throw error;
      link = false;
      n--;
      continue;
    }
    try {
      unlinkSync(src);
    } catch (error) {
      unlinkSync(dest);
      throw error;
    }
    return dest;
  }
}

type Like = { mode: number; atime: Date; mtime: Date };

// Writes the data to a file that must be new, with the mode and times of `like` when given; a write that fails halfway
// leaves no short file.
export function writeNew(dest: string, data: string | Buffer, like?: Like | Stats) {
  const fd = openSync(dest, 'wx', like ? like.mode & 0o777 : 0o666);
  try {
    writeFileSync(fd, data);
    // The open's mode passes the umask, so the copy never opens wider; fchmod then sets the original's mode exactly.
    if (like) {
      fchmodSync(fd, like.mode & 0o777);
      futimesSync(fd, like.atime, like.mtime);
    }
  } catch (error) {
    unlinkSync(dest);
    throw error;
  } finally {
    closeSync(fd);
  }
}

// Whether an inbox folder is skipped/ or general/, in any case: macOS volumes fold case, so inbox/Skipped/ is the same
// folder there.
export const isSkipped = (name: string) => name.toLowerCase() === 'skipped';
export const isGeneral = (name: string) => name.toLowerCase() === 'general';
// Whether a name is refused as an inbox folder: no name, a path, a dot-name, skipped/, or general/ in another case.
const badFolder = (folder: string) =>
  !folder || /[/\\]/.test(folder) || folder.startsWith('.') || isSkipped(folder) || (isGeneral(folder) && folder !== 'general');

// The files the screen and the daily run read, as paths relative to inbox/: the regular files at its top and in each
// real subfolder one level down (a project folder or general/), but not in skipped/ or a dot-folder. Symbolic links
// are left out.
export function inboxFiles(vault: string) {
  const inbox = join(vault, 'inbox');
  const entries = readdirSync(inbox, { withFileTypes: true });
  const sub = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !isSkipped(entry.name));
  return [
    ...entries.filter((entry) => entry.isFile()).map((entry) => entry.name),
    ...sub.flatMap((dir) => readdirSync(join(inbox, dir.name), { withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => `${dir.name}/${entry.name}`)),
  ];
}

// The text of an Outlook mail, a .msg file that inboxFiles lists, read as UTF-16LE: its sender, date, subject and body
// stand among the strings of its binary parts. inbox/ and the file's folder must be real folders, not links, and the
// file is opened without following a link and checked on the open file, so no other file is read than the one listed.
export function msgText(vault: string, file: string) {
  const folders = ['inbox', ...(file.includes('/') ? [join('inbox', file.slice(0, file.indexOf('/')))] : [])];
  if (!/\.msg$/i.test(file) || !folders.every((dir) => lstatSync(join(vault, dir), { throwIfNoEntry: false })?.isDirectory()) ||
    !inboxFiles(vault).includes(file)) {
    throw new Error(`no .msg file of inbox/ or one of its folders: ${file}`);
  }
  const fd = openSync(join(vault, 'inbox', file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`no .msg file of inbox/ or one of its folders: ${file}`);
    return readFileSync(fd).toString('utf16le');
  } finally {
    closeSync(fd);
  }
}

// The .md files of the vault folder `dir` and its folders, regular or not, as paths relative to it with /, in path
// order. Dot entries are left out and a symbolic link to a folder is not entered, so no read leaves the vault. A
// subfolder that cannot be read goes to `skipped` with its error code; an unreadable `dir` throws.
export function mdFiles(vault: string, dir: string, skipped: { path: string; code: string }[] = []) {
  const out: { path: string; file: boolean }[] = [];
  const walk = (sub: string) => {
    let entries;
    try {
      entries = readdirSync(join(vault, dir, sub), { withFileTypes: true });
    } catch (error) {
      if (!sub) throw error;
      skipped.push({ path: sub, code: (error as NodeJS.ErrnoException).code ?? (error as Error).message });
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const path = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.md')) out.push({ path, file: entry.isFile() });
    }
  };
  walk('');
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

// Whether the note's front matter sets merged_into: a merge of the health check folded it into the note it names. A
// note that cannot be read counts as not merged.
export function mergedAway(file: string) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  return /^merged_into:/m.test(text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? '');
}

const nfc = (text: string) => text.normalize('NFC');

// The notes in projects/ shaped as project notes, merged or not: a flat <name>.md, or <name>/<name>.md of a folder
// project.
export const projectShaped = (vault: string) => mdFiles(vault, 'projects')
  .filter(({ path, file }) => {
    const [first, second, ...rest] = path.split('/');
    return file && !rest.length && (second === undefined || nfc(second) === nfc(`${first}.md`));
  })
  .map((note) => note.path);

// The project notes as paths in projects/: those shaped so, but a merged note, and a folder project's note beside a
// flat note of the same name, which the health check reports as a pair. A folder project's other notes belong to it.
export function projectNotes(vault: string) {
  const live = projectShaped(vault).filter((path) => !mergedAway(join(vault, 'projects', path)));
  return live.filter((path) => !path.includes('/') || !live.some((other) => nfc(other) === nfc(`${path.split('/')[0]}.md`)));
}

// The path among the paths whose file name is the name with .md, exactly or else up to Unicode normalization, the
// shortest first; undefined when none.
export function named(paths: string[], name: string) {
  const pick = (same: (a: string, b: string) => boolean) =>
    paths.filter((path) => same(basename(path, '.md'), name)).sort((a, b) => a.length - b.length)[0];
  return pick((a, b) => a === b) ?? pick((a, b) => nfc(a) === nfc(b));
}

// The project note's path in projects/ as stored, else a merged note's, so a name with only a merged note gets no
// second note; undefined when none.
const projectNote = (vault: string, name: string) => named(projectNotes(vault), name) ?? named(projectShaped(vault), name);

// Writes one item into the inbox folder under the name; a folder that is not a real folder throws, so no item goes on.
function save(vault: string, dir: string, name: string, write: (temp: string) => void) {
  mkdirSync(dir, { recursive: true });
  if (!lstatSync(dir).isDirectory()) throw new Error(`not a folder: ${dir}`);
  // Written in full in a dot-folder that the screen and the daily run do not read, then moved in, so they never read a part.
  const stage = mkdtempSync(join(vault, 'inbox', '.incoming-'));
  try {
    const temp = join(stage, name);
    write(temp);
    return moveInto(temp, dir);
  } catch (error) {
    return error as Error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// Saves handed-over items as new files in inbox/<folder>/ of the vault: a copy of each file with its name and
// modification time, or the bytes `text` reads, after the folder checks, as <date>.md. A folder adds its regular files one level deep, by name; dot-files,
// symbolic links and subfolders in it are left out. A taken name gets -1, -2 and so on; nothing is overwritten and the
// originals stay where they are. A project folder needs its project note in projects/, so no folder is made for a
// project without one. Yields each saved path, or the Error of an item that failed, so the rest go on; a bad inbox
// folder throws before any copy.
export function* saveInbox(vault: string, folder: string, items: string[] | { text: () => Buffer }): Generator<string | Error> {
  if (badFolder(folder)) throw new Error(`the inbox folder must be general or a project name: ${folder}`);
  // The note's name as stored, so the folder is named as the note is.
  const note = folder === 'general' ? null : projectNote(vault, folder);
  if (note === undefined) throw new Error(`no project note projects/${folder}.md or projects/${folder}/${folder}.md: save into general instead`);
  const dir = join(vault, 'inbox', note ? basename(note, '.md') : folder);
  if (!Array.isArray(items)) {
    const text = items.text();
    if (!text.length) throw new Error('no text on standard input');
    yield save(vault, dir, `${localDate()}.md`, (temp) => writeNew(temp, text));
    return;
  }
  for (const src of items) {
    let files;
    try {
      if (!existsSync(src)) throw new Error(`no such file or folder: ${src}`);
      if (!statSync(src).isDirectory()) files = [src];
      else {
        files = readdirSync(src, { withFileTypes: true })
          .filter((entry) => entry.isFile() && !entry.name.startsWith('.')).map((entry) => join(src, entry.name)).sort();
        if (!files.length) throw new Error(`no files in folder: ${src}`);
      }
    } catch (error) {
      yield error as Error;
      continue;
    }
    for (const file of files) {
      try {
        if (!statSync(file).isFile()) throw new Error(`not a regular file: ${file}`);
        // The native call returns the path as stored, so a path in another letter case on macOS still counts as in the vault.
        if (relative(realpathSync.native(vault), realpathSync.native(file)).split(sep)[0] !== '..') {
          throw new Error(`already in the vault: ${file}`);
        }
      } catch (error) {
        yield error as Error;
        continue;
      }
      yield save(vault, dir, basename(file), (temp) => copyInto(file, temp));
    }
  }
}

// The exports folder, refused as a vault path is, and where it holds the vault or the config folder or lies in one: a
// topic folder could then be a vault folder, and its notes would move.
function checkExports(raw: string, vault: string, home: string) {
  const dir = checkVaultPath(raw, 'exports folder');
  // Compared as the macOS check of checkVaultPath compares, since the volume folds letter case there.
  const key = (path: string) => (process.platform === 'darwin' ? realPath(path).normalize('NFC').toLowerCase() : realPath(path));
  const [exports, user, ...others] = [dir, homedir(), vault, home].map(key);
  // checkVaultPath compares the path as written, so a symbolic link to the home folder or to / passes it.
  const up = relative(exports, user);
  if (!up.startsWith('..') && !isAbsolute(up)) {
    throw new Error(`the exports folder must be a folder of its own, not your home folder or one above it: ${raw}`);
  }
  if (others.some((other) => exports === other || exports.startsWith(other + sep) || other.startsWith(exports + sep))) {
    throw new Error(`the exports folder may not hold the vault or the config folder, or lie in one: ${raw}`);
  }
  return dir;
}

// A file of an exports topic is filed once it is unchanged this long, so a file still being written waits for the next run.
const settledMs = 60000;
const q = JSON.stringify;
const control = /[\0-\x1f\x7f]/;
// A control character would split a printed line, and the daily plan refuses it; the plan trims a leading space away.
const badTopic = (name: string) => control.test(name) || /^\s/.test(name);
const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

// Files the exports folder `raw`, which another assistant writes, into the vault; `home` is the config folder. Each .md
// or .txt file of exports/<topic>/ is saved as a new file in inbox/<topic>/ when the topic has a project note, else in
// inbox/general/, then moved to exports/_done/<topic>/. Last, topics.txt there lists the project names. Whoever writes
// the folder is not trusted: each step runs in a working directory pinned to the real folder it checked, so a folder
// swapped for a symbolic link redirects nothing, and nothing there is deleted or overwritten but topics.txt and a moved
// original. Yields one line per file, or the Error of a file that stays, so the rest go on; a refused or missing exports
// folder throws.
export function* fileExports(vault: string, raw: string, home: string, now = Date.now()): Generator<string | Error> {
  const root = checkExports(raw, vault, home);
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`the exports folder ${root} is missing or not a folder: it may be moved or on a drive that is not mounted`);
  }
  const cwd = process.cwd();
  try {
    const topics = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name.toLowerCase() !== '_done');
    for (const topic of topics.map((entry) => entry.name).sort()) {
      const from = join(root, topic);
      if (badTopic(topic)) {
        yield `left ${q(from)}`;
        continue;
      }
      try {
        process.chdir(root);
        const at = enter(topic);
        const note = badFolder(topic) ? undefined : projectNote(vault, topic);
        const dir = join(vault, 'inbox', note ? basename(note, '.md') : 'general');
        const files = readdirSync('.', { withFileTypes: true })
          .filter((entry) => !entry.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : 1));
        for (const entry of files) {
          const src = join(from, entry.name);
          if (!entry.isFile() || !/\.(md|txt)$/i.test(entry.name) || control.test(entry.name)) {
            yield `left ${q(src)}`;
            continue;
          }
          process.chdir(root);
          if (!sameFile(enter(topic), at)) throw new Error(`${q(from)} changed while filed`);
          try {
            yield fileExport(vault, root, topic, at, entry.name, dir, now);
          } catch (error) {
            yield new Error(`${q(src)} stays: ${(error as Error).message}`);
          }
        }
      } catch (error) {
        yield error as Error;
      }
    }
  } finally {
    process.chdir(cwd);
  }
  yield `wrote ${q(writeTopics(root, vault))}`;
}

// Enters the folder of the working directory by its name, made first when asked, and returns its stats. A symbolic
// link there, or one swapped in between the check and the entry, throws; once entered, the working directory stays that
// folder.
function enter(name: string, make = false) {
  if (make) {
    try {
      mkdirSync(name);
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
    }
  }
  const stats = lstatSync(name);
  if (!stats.isDirectory()) throw new Error(`not a folder: ${name}`);
  process.chdir(name);
  if (!sameFile(lstatSync('.'), stats)) throw new Error(`${name} changed while filed`);
  return stats;
}

// Files one exports file of the topic folder the working directory holds: a copy into the inbox folder, a copy of the
// same bytes into _done/<topic>/ under a free name, then the original is removed while it is the file read, unchanged.
// The original goes last, so a failed step leaves it, and the copy that the next run makes is archived unread as a
// duplicate.
function fileExport(vault: string, root: string, topic: string, at: Stats, name: string, dir: string, now: number) {
  const src = join(root, topic, name);
  // No symbolic link, and no FIFO that would block the open.
  const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let stats;
  let data;
  try {
    stats = fstatSync(fd);
    // A second link could be a vault note, which its copy in _done/ would show to the writer.
    if (!stats.isFile() || stats.nlink !== 1) throw new Error('not a regular file with one link');
    if (now - stats.mtimeMs < settledMs) return `left ${q(src)}: changed within the last minute`;
    data = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  if (data.length !== stats.size) throw new Error('changed while read');
  // The plugin's mode, not the writer's; the times stay.
  const like = { mode: 0o600, atime: stats.atime, mtime: stats.mtime };
  // _done/<topic>/ is entered before the inbox copy, so a symbolic link there leaves the inbox as it is.
  process.chdir(root);
  enter('_done', true);
  enter(topic, true);
  const dest = save(vault, dir, name, (temp) => writeNew(temp, data, like));
  if (dest instanceof Error) throw dest;
  try {
    const kept = writeFree(name, data, like);
    process.chdir(root);
    if (!sameFile(enter(topic), at)) throw new Error('the topic folder changed while filed');
    const after = lstatSync(name);
    if (!sameFile(after, stats) || after.size !== stats.size || after.mtimeMs !== stats.mtimeMs) throw new Error('changed while filed');
    unlinkSync(name);
    return `copied ${q(src)} to ${q(dest)}, moved it to ${q(join(root, '_done', topic, kept))}`;
  } catch (error) {
    throw new Error(`copied to ${q(dest)}, not moved: ${(error as Error).message}`);
  }
}

// Writes the data as a new file of the working directory under the name, or with -1, -2 and so on when it is taken.
function writeFree(name: string, data: Buffer, like: Like) {
  const ext = extname(name);
  for (let n = 0; ; n++) {
    const free = n ? `${basename(name, ext)}-${n}${ext}` : name;
    try {
      writeNew(free, data, like);
      return free;
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
    }
  }
}

// Writes the project names, one per line, to topics.txt in the exports folder, through a new temporary file and a
// rename, so a reader never sees half a list and no planted file is written through. Returns its path.
function writeTopics(root: string, vault: string) {
  const names = projectNotes(vault)
    .map((note) => basename(note, '.md'))
    .filter((name) => !badFolder(name) && !isGeneral(name) && name.toLowerCase() !== '_done' && !badTopic(name))
    .sort();
  const file = join(root, 'topics.txt');
  const temp = join(root, `.topics.txt.${process.pid}.${Date.now()}.tmp`);
  writeNew(temp, names.map((name) => `${name}\n`).join(''));
  try {
    renameSync(temp, file);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
  return file;
}

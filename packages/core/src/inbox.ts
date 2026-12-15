// The vault's inbox/: items the user hands over (saveInbox), the files the screen and the daily run read, and the file
// moves and copies they make. Nothing here overwrites or deletes a vault file: a taken name gets -1, -2 and so on.
import {
  closeSync, constants, copyFileSync, existsSync, fchmodSync, fstatSync, futimesSync, linkSync, lstatSync, mkdirSync,
  mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, type Stats, statSync, unlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join, relative, sep } from 'node:path';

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

// Writes the data to a file that must be new, with the mode and times of `like` when given; a write that fails halfway
// leaves no short file.
function writeNew(dest: string, data: string | Buffer, like?: Stats) {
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

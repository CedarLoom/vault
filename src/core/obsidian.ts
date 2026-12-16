// The vault in Obsidian: copies the files of a product's obsidian/ folder, such as its Bases views, Canvas files and
// `.obsidian/` settings, into the vault where they are missing. A file that exists is kept as it is and named in the
// output; no setting is merged into a file the user has.
import { closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// The JSON of a file, or null when it is missing or does not parse.
function readJson(path: string) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError || code(error) === 'ENOENT') return null;
    throw error;
  }
}

// The regular files under `<dir>/obsidian/`, subfolders and dot entries included, as paths relative to it with `/`, in
// code unit order; none when the folder is missing. Throws for a symbolic link or any entry that is no file or folder.
export function obsidianFiles(dir: string) {
  const top = join(dir, 'obsidian');
  if (lstatSync(top, { throwIfNoEntry: false }) === undefined) return [];
  const files: string[] = [];
  const walk = (rel: string) => {
    const at = rel === '' ? top : join(top, rel);
    const stat = lstatSync(at);
    if (stat.isDirectory()) {
      for (const name of readdirSync(at)) walk(rel === '' ? name : `${rel}/${name}`);
    } else if (stat.isFile()) files.push(rel);
    else throw new Error(`obsidian/${rel} is a symbolic link or no regular file: ${top} may hold only files and folders`);
  };
  walk('');
  return files.sort();
}

// Copies every regular file under `<dir>/obsidian/` to the same path in the vault where none is, and says when Bases is
// off. Obsidian switches Bases on by default, also where core-plugins.json lacks it, so only an explicit off is the
// user's. Every path is checked before the first copy: a symbolic link, or an entry that is no folder, on the way in
// the vault, or a symbolic link at the file's own path, refuses the whole run. Folders are made one by one and each file
// by an exclusive create that follows no link, so a file that appears in between is kept, never overwritten. Known
// limit: another program that swaps a folder for a link between the check and the copy is followed. Throws when
// `<dir>` has no obsidian/ folder.
export function prepareVault(vault: string, dir: string) {
  const root = realpathSync(vault);
  if (!lstatSync(join(dir, 'obsidian'), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`no obsidian/ folder in ${dir}`);
  const files = obsidianFiles(dir);
  for (const rel of files) {
    const parts = rel.split('/');
    let at = root;
    for (const [i, part] of parts.entries()) {
      at = join(at, part);
      const stat = lstatSync(at, { throwIfNoEntry: false });
      if (stat === undefined) break;
      const shown = parts.slice(0, i + 1).join('/');
      if (stat.isSymbolicLink()) throw new Error(`${shown} in the vault is a symbolic link: nothing was copied`);
      if (i < parts.length - 1 && !stat.isDirectory()) throw new Error(`${shown} in the vault is no folder: nothing was copied`);
    }
  }
  const lines = [];
  for (const rel of files) {
    const parts = rel.split('/');
    let at = root;
    for (const part of parts.slice(0, -1)) {
      at = join(at, part);
      try {
        mkdirSync(at);
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
      }
    }
    let fd;
    try {
      fd = openSync(join(root, rel), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o666);
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
      lines.push(`kept ${rel}`);
      continue;
    }
    try {
      writeFileSync(fd, readFileSync(join(dir, 'obsidian', ...parts)));
    } finally {
      closeSync(fd);
    }
    lines.push(`created ${rel}`);
  }
  if (readJson(join(root, '.obsidian/core-plugins.json'))?.bases === false) {
    lines.push('Bases is off in .obsidian/core-plugins.json: switch it on under Settings > Core plugins');
  }
  return lines.join('\n');
}

// The vault in Obsidian: copies the files of a product's obsidian/ folder, such as its Bases views, Canvas files and
// `.obsidian/` settings, into the vault where they are missing. A file that exists is kept as it is and named in the
// output; no setting is merged into a file the user has.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFiles, type Options } from './gateway.ts';
import { loadSchema } from './schema.ts';

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
const fold = (name: string) => name.normalize('NFC').toLowerCase();

// The JSON of a file, or null when it is missing or does not parse.
function readJson(path: string) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError || code(error) === 'ENOENT') return null;
    throw error;
  }
}

// The entries under `<dir>/obsidian/` that are no folder, subfolders included, as paths relative to it with `/`, in code
// unit order; none when it is no folder. A dot entry is left out, such as .DS_Store or .git, but .obsidian at its top,
// Obsidian's config folder (https://obsidian.md/help/configuration-folder).
export function obsidianFiles(dir: string) {
  const top = join(dir, 'obsidian');
  const files: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(rel === '' ? top : join(top, rel), { withFileTypes: true })) {
      // A top .obsidian that is no folder, such as a link, is listed, so the copy refuses it.
      if (entry.name.startsWith('.') && !(rel === '' && entry.name === '.obsidian')) continue;
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else files.push(path);
    }
  };
  if (lstatSync(top, { throwIfNoEntry: false })?.isDirectory()) walk('');
  return files.sort();
}

// The bytes of a regular file, opened without following a link, so a link swapped in after the listing is refused too.
function readRegular(path: string, shown: string) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (code(error) === 'ELOOP') throw new Error(`${shown} is a symbolic link: obsidian/ may hold only files and folders`);
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${shown} is no regular file: obsidian/ may hold only files and folders`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

// Copies every file of obsidian/ of the product folder `dir` (obsidianFiles) to the same path in the vault where none
// is, and says when Bases is off. Obsidian switches Bases on by default, also where core-plugins.json lacks it, so only
// an explicit off is the user's. Before the first copy, every source is read, and must be a regular file, and every
// path checked: one in inbox/, archive/ or a folder of the vault's schema, a symbolic link or no folder on the way
// in the vault, or a folder at the file's own path refuses the whole run. Folders are made one by one and each file by
// an exclusive create that follows no link, so an existing file, or a link, at its path is kept and never written
// through. A copy that fails removes its file and names the files the run created before it. The copies run under the
// vault lock and the files created are committed in one commit, `<client>: obsidian presets in <paths>`, none when it
// created none (gateway.ts createFiles); a team vault off its review branch refuses before any copy. `home` is the
// config folder. Known limit: another program that swaps a folder for a link between the check and the copy is
// followed. Throws when `dir` has no obsidian/ folder.
export async function prepareVault(home: string, vault: string, dir: string, options: Pick<Options, 'client' | 'wait' | 'gitTimeout'>) {
  const root = realpathSync(vault);
  if (!lstatSync(join(dir, 'obsidian'), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`no obsidian/ folder in ${dir}: it must be a folder, not a link`);
  }
  // A file in a folder of the schema would become a note of its kind outside the write gateway; starters seed those.
  const schema = loadSchema(vault);
  const refused = new Set(['inbox', 'archive', ...schema.folders, ...schema.refused].map(fold));
  const plan = obsidianFiles(dir).map((rel) => {
    const parts = rel.split('/');
    if (parts.length > 1 && refused.has(fold(parts[0] ?? ''))) {
      throw new Error(`obsidian/${rel} would land in ${parts[0]}/, a raw folder or a folder of the schema: nothing was copied`);
    }
    let at = root;
    for (const [i, part] of parts.entries()) {
      at = join(at, part);
      const stat = lstatSync(at, { throwIfNoEntry: false });
      if (stat === undefined) break;
      const shown = parts.slice(0, i + 1).join('/');
      const last = i === parts.length - 1;
      if (!last && stat.isSymbolicLink()) throw new Error(`${shown} in the vault is a symbolic link: nothing was copied`);
      if (!last && !stat.isDirectory()) throw new Error(`${shown} in the vault is no folder: nothing was copied`);
      if (last && stat.isDirectory()) throw new Error(`${shown} in the vault is a folder: nothing was copied`);
    }
    return { rel, parts, bytes: readRegular(join(dir, 'obsidian', ...parts), `obsidian/${rel}`) };
  });
  const lines: string[] = [];
  const created: string[] = [];
  const missing = (at: string) => plan.filter(({ parts }) => lstatSync(join(at, ...parts), { throwIfNoEntry: false }) === undefined).map(({ rel }) => rel);
  const copy = () => {
    for (const { rel, parts, bytes } of plan) {
      const file = join(root, ...parts);
      let fd;
      try {
        let at = root;
        for (const part of parts.slice(0, -1)) {
          at = join(at, part);
          try {
            mkdirSync(at);
          } catch (error) {
            if (code(error) !== 'EEXIST') throw error;
          }
        }
        try {
          fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o666);
        } catch (error) {
          if (code(error) !== 'EEXIST') throw error;
          lines.push(`kept ${rel}`);
          continue;
        }
        try {
          writeFileSync(fd, bytes);
        } catch (error) {
          closeSync(fd);
          fd = undefined;
          rmSync(file, { force: true });
          throw error;
        }
      } catch (error) {
        throw new Error(`${rel}: ${(error as Error).message}; created before it: ${created.join(', ') || 'none'}`, { cause: error });
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
      created.push(rel);
      lines.push(`created ${rel}`);
    }
    return created;
  };
  await createFiles(home, vault, missing, 'obsidian', (paths) => `${options.client}: obsidian presets in ${paths.join(', ')}`, options, copy);
  if (readJson(join(root, '.obsidian/core-plugins.json'))?.bases === false) {
    lines.push('Bases is off in .obsidian/core-plugins.json: switch it on under Settings > Core plugins');
  }
  return lines.join('\n');
}

// The names of the person notes in the forgettable folder of the vault's schema, such as people/, as forget.ts compares
// them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from './note.ts';
import { notePaths } from './paths.ts';

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// What stands between the parts of a name: blanks, underscores and the %20 of a link target, as in a no-break space,
// Riya_Patel or people/Riya%20Patel.md.
const blanks = String.raw`(?:[\s_]|%20)+`;
// A name as it is compared: in Unicode NFC, lowercase, with each run of blanks as one space and none around it.
export const key = (name: string) => name.normalize('NFC').toLowerCase().replace(new RegExp(blanks, 'g'), ' ').trim();
// The names as whole words, longest first, so a full name wins over an alias inside it.
export const words = (names: string[], flags: string) => {
  const sorted = [...names].sort((a, b) => b.length - a.length);
  const escaped = sorted.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', blanks));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{N}])`, flags);
};
// The text with each run of percent escapes decoded, as in a link target such as people/Riya%20Patel.md.
export const decode = (text: string) => text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
  try {
    return decodeURIComponent(run);
  } catch {
    return run;
  }
});

// Each person note of `folder`, such as people/: its path, and its name and aliases folded by `key`, without an empty one.
export function personNotes(root: string, folder: string) {
  let paths;
  try {
    paths = notePaths(root, folder);
  } catch (error) {
    if (code(error) === 'ENOENT') return [];
    throw error;
  }
  return paths.map((path) => {
    const name = path.slice(0, -'.md'.length).split('/').at(-1)!;
    const front = parse(readFileSync(join(root, path), 'utf8')).front;
    // Its aliases are unknown, so one of them could reach the vault. The path could name the person.
    if (front && 'error' in front) throw new Error(`a note in ${folder}/ has broken front matter: run cvault check --dir <plugin folder>`);
    const aliases = [front?.data.aliases].flat().filter((alias): alias is string => typeof alias === 'string');
    const names = [name, ...aliases].map(key).filter((each) => each.trim() !== '');
    return { path, names };
  });
}

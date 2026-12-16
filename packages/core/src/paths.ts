// The notes of a vault and their kinds, by templates/core.md and packages/schema.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// The kind of a note by its top folder. A project folder, projects/<name>/, holds its project note <name>.md; its
// other notes, such as designs, are plain notes.
const folderKinds = new Map([
  ['people', 'person'], ['orgs', 'organization'], ['research', 'research'],
  ['daily', 'daily'], ['poc', 'poc'], ['career', 'career'], ['views', 'view'],
]);
const rootKinds = new Map([['goals.md', 'goals'], ['rules.md', 'rules']]);

// The vault's Markdown files by vault-relative path, in code unit order. Raw material in inbox/ and archive/, hidden
// files and folders such as .git and .obsidian, and symbolic links are no notes: no file outside the vault is read.
export function notePaths(vault: string, dir = ''): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(join(vault, dir), { withFileTypes: true })) {
    const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && !(dir === '' && (entry.name === 'inbox' || entry.name === 'archive'))) {
      paths.push(...notePaths(vault, path));
    } else if (entry.isFile() && entry.name.endsWith('.md')) paths.push(path);
  }
  return paths.sort();
}

export function noteKind(path: string) {
  const parts = path.slice(0, -'.md'.length).split('/');
  const top = parts[0] ?? '';
  if (top === 'projects' && (parts.length === 2 || (parts.length === 3 && parts[1] === parts[2]))) return 'project';
  return (parts.length === 1 ? rootKinds.get(path) : folderKinds.get(top)) ?? 'note';
}

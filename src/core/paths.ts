// The notes of a vault. Their kinds come from the vault's schema (schema.ts noteKindOf).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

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

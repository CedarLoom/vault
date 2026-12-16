// The vault in Obsidian: each step only creates a file that is missing; a file that exists is kept as it is and named in
// the output.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissing } from './vault.ts';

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

// Adds the views Projects.base and People.base and the home note Home.md of the plugin folder's obsidian/ at the top
// of the vault, only where they are missing, and says when Bases is off. Obsidian switches Bases on by default, also
// where core-plugins.json lacks it, so only an explicit off is the user's.
export function prepareVault(vault: string, dir: string) {
  const lines = [];
  for (const name of ['Projects.base', 'People.base', 'Home.md']) {
    lines.push(`${createMissing(join(vault, name), readFileSync(join(dir, 'obsidian', name))) ? 'created' : 'kept'} ${name}`);
  }
  if (readJson(join(vault, '.obsidian/core-plugins.json'))?.bases === false) {
    lines.push('Bases is off in .obsidian/core-plugins.json: switch it on under Settings > Core plugins');
  }
  return lines.join('\n');
}

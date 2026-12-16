// Second-brain's schema from the plugin's schema.json, as the tests that pass a schema use it, and the file copied into
// a scratch vault, as setup writes it, for the code that loads it from the vault.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSchema } from '../../src/core/schema.ts';
import { ensureVault } from '../../src/core/vault.ts';

export const schemaFile = fileURLToPath(new URL('../fixtures/product/schema.json', import.meta.url));
export const brain = parseSchema(readFileSync(schemaFile, 'utf8'), schemaFile);
export const withSchema = (vault: string) => copyFileSync(schemaFile, join(vault, 'schema.json'));
// A new vault at `vault` with the schema and the folders and files it names.
export function newVault(vault: string) {
  mkdirSync(vault, { recursive: true });
  withSchema(vault);
  return ensureVault(vault, 'config.json');
}

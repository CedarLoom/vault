// The config folder's config.json, which the CLI reads for its vault and the write gateway for the vault's profile.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Config, issueText } from '../schema/index.ts';

// <home>/config.json as the schema checks it, without checking the vault path on disk, or null when missing.
export function readConfig(home: string): Config | null {
  const file = join(home, 'config.json');
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`${file}: ${(error as Error).message}`);
  }
  const config = Config.safeParse(data);
  if (!config.success) {
    const first = config.error.issues[0];
    throw new Error(`${file}: ${first ? issueText('', first) : config.error.message}`);
  }
  return config.data;
}

// The profile of the vault the config folder `home` names: personal without a config or a profile key.
export const profileOf = (home: string) => readConfig(home)?.profile ?? 'personal';

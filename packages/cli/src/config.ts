// The config folder ($SECOND_BRAIN_HOME) and the vault its config.json names, for the commands of `sb`.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { Config } from '@second-brain/schema';

// A schema issue as one text: what failed, the path of the failing part and the message.
export function issueText(what: string, issue: { path: PropertyKey[]; message: string }) {
  const where = [what, issue.path.map(String).join('.')].filter(Boolean).join(' ');
  return where === '' ? issue.message : `${where}: ${issue.message}`;
}

// $SECOND_BRAIN_HOME, else ~/.config/second-brain. A relative config folder is refused, as scripts/vault.mjs refuses it.
export function configHome() {
  const home = process.env.SECOND_BRAIN_HOME || join(homedir(), '.config', 'second-brain');
  if (!isAbsolute(home)) throw new Error(`SECOND_BRAIN_HOME must be an absolute path: ${home}`);
  return home;
}

// The vault that $SECOND_BRAIN_HOME/config.json names.
// It refuses what scripts/vault.mjs refuses: a relative config folder, and the home folder or one above it as the vault.
export function configuredVault() {
  const file = join(configHome(), 'config.json');
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
  const config = Config.safeParse(data);
  if (!config.success) throw new Error(`${file}: ${issueText('', config.error.issues[0])}`);
  const raw = config.data.vault;
  const vault = resolve(raw === '~' || raw.startsWith('~/') ? join(homedir(), raw.slice(1)) : raw);
  const up = relative(vault, homedir());
  if (!up.startsWith('..') && !isAbsolute(up)) {
    throw new Error(`${file}: the vault must be a folder of its own, not your home folder or one above it: ${raw}`);
  }
  return vault;
}

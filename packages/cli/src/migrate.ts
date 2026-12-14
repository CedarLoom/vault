// `sb migrate vault [--dry-run]`: prepares the vault that $SECOND_BRAIN_HOME/config.json names for the core, through
// packages/core, by docs/architecture/migration-plan.md §3 M1, in this order:
// 1. A backup archive of the vault folder as it is, `.git` included, and of config.json, by `tar -czf`, at
//    $SECOND_BRAIN_HOME/backups/migrate-<UTC time>.tar.gz with mode 0600. A tar that fails ends the run.
// 2. A git repository after the user's yes, when the vault has none. Its first commit holds the notes about to get
//    block ids, as they are (startRepository).
// 3. A block id on each agent line of a record that has none, one commit per note (addIds). Every other line stays.
// 4. `schema_version` in config.json, after a copy of it to config.json.m1.bak, once every note the people policy
//    allows has its ids.
// A note the people policy refuses keeps its lines and is listed. With nothing left to do, it writes nothing, no
// backup either, so a second run changes nothing. With --dry-run it prints the diff and writes nothing; the real run
// draws its block ids anew. Exit 0 when the vault is migrated, 1 when a note is not, 2 on a bad call or an error.
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { type Added, addIds, ConflictError, notePaths, read, RuleError, type Snapshot, startRepository } from '@second-brain/core';
import { vaultSchemaVersion } from '@second-brain/schema';
import { configHome, configJson, configuredVault, updateConfig } from './config.ts';

const usage = 'usage: sb migrate vault [--dry-run]';
// The writer the commits and audit lines name, so the migration's commits can be found and reverted.
const client = 'migrate';

const inside = (path: string, root: string) => path === root || path.startsWith(root + sep);

// One line of the user on stdin after the question on stderr: yes for `y` or `yes` in any case; no for any other
// answer and for the end of input.
async function ask(question: string) {
  process.stderr.write(question);
  const lines = createInterface({ input: process.stdin });
  try {
    const answer = await new Promise<string>((resolve) => {
      lines.once('line', resolve);
      lines.once('close', () => resolve(''));
    });
    return /^\s*y(?:es)?\s*$/i.test(answer);
  } finally {
    lines.close();
  }
}

// Writes the backup archive of the vault folder and config.json, each by its real path, to a new file of the
// config folder's backups/ folder, which must lie outside the vault, and returns its path. A tar that fails, such as
// on a file that changed while it was read, removes the archive and throws.
function backup(home: string, root: string) {
  const folder = join(home, 'backups');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (inside(realpathSync(folder), root)) throw new Error(`${folder} lies inside the vault`);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('.', '-');
  const file = join(folder, `migrate-${stamp}.tar.gz`);
  const config = realpathSync(join(home, 'config.json'));
  const fd = openSync(file, 'wx', 0o600);
  let result;
  try {
    result = spawnSync('tar', ['-czf', '-', '-C', dirname(root), basename(root), '-C', dirname(config), basename(config)], {
      stdio: ['ignore', fd, 'pipe'], encoding: 'utf8',
    });
  } finally {
    closeSync(fd);
  }
  if (result.error || result.status !== 0) {
    rmSync(file, { force: true });
    throw new Error(`the backup failed, so nothing changed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return file;
}

// The lines of `before` and `after` as a diff: ` `, `-` or `+` and the line, by their longest common run of lines.
function diff(before: string, after: string) {
  const a = before.split('\n');
  const b = after.split('\n');
  const common = a.map(() => new Array<number>(b.length + 1).fill(0));
  common.push(new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) out.push(` ${a[i++]}`), j++;
    else if (j < b.length && (i === a.length || common[i][j + 1] >= common[i + 1][j])) out.push(`+${b[j++]}`);
    else out.push(`-${a[i++]}`);
  }
  return out;
}

// The diff of a note's ids: one hunk per line, its trailing blanks shown, its line ending not.
function noteDiff({ path, text }: Snapshot, added: Added[]) {
  const lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return [`--- a/${path}`, `+++ b/${path}`, ...added.flatMap(({ line, text: after }) => {
    const before = lines[line - 1].replace(/\r?\n$/, '');
    return [`@@ -${line} +${line} @@`, `-${before}`, `+${after}${/[ \t]*$/.exec(before)![0]}`];
  })];
}

export async function migrate(args: string[]): Promise<number> {
  const [what, ...rest] = args;
  const dryRun = rest.length === 1 && rest[0] === '--dry-run';
  if (what !== 'vault' || (rest.length > 0 && !dryRun)) {
    console.error(usage);
    return 2;
  }
  try {
    return await migrateVault(dryRun);
  } catch (error) {
    console.error(`sb migrate: ${(error as Error).message}`);
    return 2;
  }
}

async function migrateVault(dryRun: boolean) {
  const home = configHome();
  const vault = configuredVault();
  const root = realpathSync(vault);
  if (inside(realpathSync(home), root)) throw new Error(`the config folder ${home} lies inside the vault`);
  const configFile = join(home, 'config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown>;
  const version = config.schema_version as number | undefined;
  if (version !== undefined && version > vaultSchemaVersion) {
    throw new Error(`${configFile}: schema_version ${version} is newer than this sb, which knows ${vaultSchemaVersion}`);
  }
  const setVersion = version !== vaultSchemaVersion;
  // Each note's ids by a dry run of the core, which checks the people policy and the note as the run will. `left`
  // holds the notes that keep lines without ids: refused by the people policy, or failed, such as a note that is no
  // UTF-8. The run plans again after the question and the backup, which may take long enough for a note to change.
  let changes: { snapshot: Snapshot; added: Added[] }[] = [];
  let left: { line: string; refused: boolean }[] = [];
  const leave = (path: string, error: unknown) =>
    left.push({ line: `${path}: not migrated: ${(error as Error).message}`, refused: error instanceof RuleError });
  const plan = async () => {
    changes = [];
    left = [];
    for (const path of notePaths(vault)) {
      try {
        const snapshot = read(vault, path);
        const added = await addIds(home, snapshot, { client, dryRun: true });
        if (added.length > 0) changes.push({ snapshot, added });
      } catch (error) {
        leave(path, error);
      }
    }
  };
  await plan();
  const report = () => left.forEach(({ line }) => console.log(line));
  const hasGit = existsSync(join(root, '.git'));
  if (dryRun) {
    for (const { snapshot, added } of changes) console.log(noteDiff(snapshot, added).join('\n'));
    if (setVersion) {
      const before = readFileSync(configFile, 'utf8');
      console.log([`--- a/${configFile}`, `+++ b/${configFile}`, ...diff(before, configJson({ ...config, schema_version: vaultSchemaVersion }))].join('\n'));
    }
    if (!hasGit) console.log(`git: ${vault} has no repository; the run asks before it starts one`);
    report();
    if (changes.length === 0 && !setVersion && hasGit) console.log('nothing to migrate');
    else console.log(`dry run: nothing written; the run first writes a backup archive to ${join(home, 'backups')}`);
    return left.length > 0 ? 1 : 0;
  }
  const startGit = !hasGit && await ask(`${vault} has no git repository. Start one, with a commit per migrated note? [y/N] `);
  if (changes.length === 0 && !setVersion && !startGit) {
    report();
    console.log('nothing to migrate');
    return left.length > 0 ? 1 : 0;
  }
  console.log(`backup: ${backup(home, root)}`);
  await plan();
  if (startGit) {
    const sha = await startRepository(home, vault, changes.map(({ snapshot }) => snapshot), { client });
    console.log(`git: started a repository in ${vault}, first commit ${sha}`);
  } else if (!hasGit) console.log('git: no repository, so the block ids land without commits');
  // A note that changed since it was read stays for the next run. Any other error ends the run.
  for (const { snapshot } of changes) {
    try {
      const added = await addIds(home, snapshot, { client });
      console.log(`${snapshot.path}: ${added.length} block ids`);
    } catch (error) {
      if (!(error instanceof ConflictError || error instanceof RuleError)) throw error;
      leave(snapshot.path, error);
    }
  }
  if (setVersion && left.every(({ refused }) => refused)) {
    updateConfig((data) => {
      data.schema_version = vaultSchemaVersion;
    }, 'config.json.m1.bak');
    console.log(`config: schema_version ${vaultSchemaVersion}, the config before in ${join(home, 'config.json.m1.bak')}`);
  }
  report();
  return left.length > 0 ? 1 : 0;
}

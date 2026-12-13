import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const golden = fileURLToPath(new URL('../../../test/golden/track-record/', import.meta.url));

// A scratch HOME per test that holds the config folder, the vault and the track-record folder: no test reaches the
// real config, vault or track-record folder.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => {
  chmodSync(dir, 0o755);
  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    chmodSync(join(dir, path), statSync(join(dir, path)).isDirectory() ? 0o755 : 0o644);
  }
  rmSync(dir, { recursive: true, force: true });
}));

// A HOME with the track-record folder of the golden case `seed` at ~/track-record, an empty vault holding the daily
// notes of `days`, and a config folder naming the vault.
function home(seed: string, days: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'sb-import-'));
  scratch.push(dir);
  cpSync(join(golden, seed, 'track-record'), join(dir, 'track-record'), { recursive: true });
  mkdirSync(join(dir, 'vault', 'daily'), { recursive: true });
  for (const day of days) writeFileSync(join(dir, 'vault', 'daily', `${day}.md`), `# ${day}\n`);
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  return dir;
}

function run(dir: string, args: string[] = []) {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  return spawnSync(process.execPath, [sb, 'import', 'track-record', ...args], { env, encoding: 'utf8' });
}

// Every file and folder below `dir`, hidden ones too, with each file's bytes and modification time.
const tree = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort().map((path) => {
  const stat = statSync(join(dir, path));
  return stat.isDirectory() ? [path] : [path, readFileSync(join(dir, path)).toString('base64'), stat.mtimeMs];
});

const note = (dir: string, day: string) =>
  readFileSync(join(dir, 'vault', 'daily', `${day}.md`), 'utf8').replace(/ \^a[0-9a-z]{6}$/gm, ' ^id');

// The wins of the golden case seed, in its month files' order, as achievement lines without their block ids.
const days = ['2026-03-10', '2026-08-12', '2026-10-02', '2026-10-21'];
const lines = [
  '- 2026-03-10 Added the checkout error page [type:: win] [kind:: delivery] [effect:: abandoned checkouts after a ' +
    'payment error fell from 9 to 6 percent] [part:: built the page and the retry button] [seen:: my manager] ' +
    '[criterion:: Technical impact] (source: track-record import wins/2026-03.md)',
  '- 2026-08-12 Took over the CI pipeline for the payments teams [type:: win] [kind:: delivery] [effect:: cut the CI ' +
    'build time from 22 to 9 minutes] [part:: split the test suite and added caching] [seen:: my manager] ' +
    '[criterion:: Technical impact] (source: track-record import wins/2026-08.md)',
  '- 2026-10-02 Moved payment retries to a queue [type:: win] [kind:: delivery] [effect:: failed payment retries ' +
    'dropped from about 400 to 30 a week] [part:: designed the queue and wrote the migration] [seen:: the director of ' +
    'engineering] [criterion:: Technical impact] (source: track-record import wins/2026-10.md)',
  '- 2026-10-21 Onboarded two new hires [type:: win] [kind:: collaboration] [part:: paired with both in their first ' +
    'week] [seen:: my manager] [criterion:: Collaboration] (source: track-record import wins/2026-10.md)',
];
const entries = ['wins/2026-03.md:1', 'wins/2026-08.md:1', 'wins/2026-10.md:1', 'wins/2026-10.md:10'];

test('import wins: the three month files of the golden case seed import as hardcoded lines', () => {
  const dir = home('case', days);
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout.replace(/ \^a[0-9a-z]{6}$/gm, ' ^id')).toBe([
    ...entries.map((at, i) => `${at} imported into daily/${days[i]}.md:5 ^id`), 'imported 4, in the vault 0, not imported 0', '',
  ].join('\n'));
  days.forEach((day, i) => expect(note(dir, day)).toBe(`# ${day}\n\n## Wins\n\n${lines[i]} ^id\n`));
  const audit = readFileSync(join(dir, 'config', 'audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(audit.map(({ client, op, commit, uncommitted }) => ({ client, op, commit, uncommitted }))).toEqual(
    days.map(() => ({ client: 'track-record-import', op: 'append', commit: null, uncommitted: 'no-repository' })),
  );
});

test('import dry run: under a read-only home it lists the lines and writes nothing', () => {
  const dir = home('case', days);
  const before = tree(dir);
  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    chmodSync(join(dir, path), statSync(join(dir, path)).isDirectory() ? 0o555 : 0o444);
  }
  chmodSync(dir, 0o555);
  const result = run(dir, ['--dry-run']);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout).toBe([
    ...entries.map((at, i) => `${at} would import into daily/${days[i]}.md: ${lines[i]}`),
    'would import 4, in the vault 0, not imported 0', '',
  ].join('\n'));
  expect(tree(dir)).toEqual(before);
});

test('import twice: a second run imports 0 and changes nothing', () => {
  const dir = home('case', days);
  expect(run(dir).status).toBe(0);
  const before = tree(dir);
  const again = run(dir);
  expect([again.stderr, again.status]).toEqual(['', 0]);
  expect(again.stdout).toBe([
    ...entries.map((at, i) => `${at} in the vault at daily/${days[i]}.md:5`), 'imported 0, in the vault 4, not imported 0', '',
  ].join('\n'));
  expect(tree(dir)).toEqual(before);
});

test('source untouched: the track-record folder is byte-identical after import', () => {
  const dir = home('case', days);
  // Another folder than ~/track-record, by --home: the import reads the folder it names.
  const source = join(dir, 'elsewhere');
  cpSync(join(dir, 'track-record'), source, { recursive: true });
  rmSync(join(dir, 'track-record'), { recursive: true });
  const before = tree(source);
  const result = run(dir, ['--home', source]);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout).toContain('imported 4, in the vault 0, not imported 0');
  expect(tree(source)).toEqual(before);
});

test('import skips wins the vault holds and reports praise and a missing note', () => {
  // The log-vault seed: projects/platform.md holds both of its wins. Its vault replaces the empty one.
  const dir = home('log-vault');
  rmSync(join(dir, 'vault'), { recursive: true });
  cpSync(join(golden, 'log-vault', 'vault'), join(dir, 'vault'), { recursive: true });
  cpSync(join(golden, 'brag', 'track-record', 'wins', '2026-07.md'), join(dir, 'track-record', 'wins', '2026-07.md'));
  const before = tree(join(dir, 'vault'));
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 1]);
  expect(result.stdout).toBe([
    'wins/2026-07.md:1 not imported: the vault has no note daily/2026-07-08.md',
    'wins/2026-07.md:10 not imported: Type praise: the import writes win lines only',
    'wins/2026-11.md:1 in the vault at projects/platform.md:5',
    'wins/2026-11.md:8 in the vault at projects/platform.md:6',
    'imported 0, in the vault 2, not imported 2', '',
  ].join('\n'));
  expect(tree(join(dir, 'vault'))).toEqual(before);
});

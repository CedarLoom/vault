import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));

// A scratch HOME per test that holds the config folder, the vault and a git config: no test reaches the real ones.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// The notes of the vault before the migration, and after it with each new block id as `^<prefix>xxxxxx`.
const notes: Record<string, [string, string]> = {
  'projects/web/web.md': [
    '---\nstatus: active\n---\n# Web\n\n## Tasks\n\n' +
    '- [ ] Ship the page (source: chat)\n' +
    '- [ ] My own line\n' +
    '- [ ] Kept (source: chat) ^keep-1\n' +
    '  - moved to 2026-12-10 (source: chat)\n' +
    '- [x] Ticked in Obsidian (source: chat) [completion:: 2026-12-02]\n' +
    '- [ ] With a due date (source: mail 2026-11-30 "Plan (v2)") \u{1F4C5} 2026-12-20\n' +
    '\n## Notes\n\n- A line outside a record (source: chat)\n\n' +
    '```\n- [ ] An example (source: chat)\n```\n\n## Commitments\n\n```\n- [ ] Fenced (source: chat)\n```\n' +
    '- [ ] Send the draft [owe:: [[Anna]]] (source: chat)',
    '---\nstatus: active\n---\n# Web\n\n## Tasks\n\n' +
    '- [ ] Ship the page (source: chat) ^txxxxxx\n' +
    '- [ ] My own line\n' +
    '- [ ] Kept (source: chat) ^keep-1\n' +
    '  - moved to 2026-12-10 (source: chat)\n' +
    '- [x] Ticked in Obsidian (source: chat) [completion:: 2026-12-02] ^txxxxxx\n' +
    '- [ ] With a due date (source: mail 2026-11-30 "Plan (v2)") \u{1F4C5} 2026-12-20 ^txxxxxx\n' +
    '\n## Notes\n\n- A line outside a record (source: chat)\n\n' +
    '```\n- [ ] An example (source: chat)\n```\n\n## Commitments\n\n```\n- [ ] Fenced (source: chat)\n```\n' +
    '- [ ] Send the draft [owe:: [[Anna]]] (source: chat) ^cxxxxxx',
  ],
  'daily/2026-12-01.md': [
    '# 2026-12-01\r\n\r\n## Log\r\n\r\n- 2026-12-01 Logged it (source: chat)  \r\n- 2026-12-01 Typed by hand\r\n' +
    '\r\n## Meetings\r\n\r\n### 10:00 Planning\r\n',
    '# 2026-12-01\r\n\r\n## Log\r\n\r\n- 2026-12-01 Logged it (source: chat) ^lxxxxxx  \r\n- 2026-12-01 Typed by hand\r\n' +
    '\r\n## Meetings\r\n\r\n### 10:00 Planning\r\n',
  ],
  'projects/plain.md': ['# Plain\n\n## Log\n\n- 2026-12-01 Typed by hand\n', '# Plain\n\n## Log\n\n- 2026-12-01 Typed by hand\n'],
};
const migrated = ['daily/2026-12-01.md', 'projects/web/web.md'];

function home(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sb-migrate-'));
  scratch.push(dir);
  for (const [path, [text]] of Object.entries(notes)) {
    mkdirSync(join(dir, 'vault', path, '..'), { recursive: true });
    writeFileSync(join(dir, 'vault', path), text);
  }
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault'), ...extra }));
  writeFileSync(join(dir, '.gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n');
  return dir;
}

function run(dir: string, args: string[] = [], input = '') {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config'), GIT_CONFIG_NOSYSTEM: '1' };
  return spawnSync(process.execPath, [sb, 'migrate', 'vault', ...args], { env, input, encoding: 'utf8' });
}

function git(dir: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd: join(dir, 'vault'), encoding: 'utf8', env: { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' } });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

// Every file and folder below `dir`, hidden ones too, with each file's bytes and modification time.
const tree = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort().map((path) => {
  const stat = statSync(join(dir, path));
  return stat.isDirectory() ? [path] : [path, readFileSync(join(dir, path)).toString('base64'), stat.mtimeMs];
});
const note = (dir: string, path: string) => readFileSync(join(dir, 'vault', path), 'utf8');
const placeholders = (text: string) => text.replace(/ \^([tcl])[0-9a-z]{6}(?=[ \t]*\r?$)/gm, ' ^$1xxxxxx');
const backups = (dir: string) => readdirSync(join(dir, 'config', 'backups'));

test('migrate dry run writes nothing and prints the diff', () => {
  const dir = home();
  const before = tree(dir);
  const result = run(dir, ['--dry-run'], 'y\n');
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(tree(dir)).toEqual(before);
  expect(placeholders(result.stdout)).toContain('--- a/daily/2026-12-01.md\n+++ b/daily/2026-12-01.md\n@@ -5 +5 @@\n' +
    '-- 2026-12-01 Logged it (source: chat)  \n+- 2026-12-01 Logged it (source: chat) ^lxxxxxx  \n');
  expect(placeholders(result.stdout)).toContain('@@ -8 +8 @@\n-- [ ] Ship the page (source: chat)\n+- [ ] Ship the page (source: chat) ^txxxxxx\n');
  expect(result.stdout).toContain(`+  "schema_version": 1\n`);
  expect(result.stdout).toContain(`git: ${join(dir, 'vault')} has no repository; the run asks before it starts one\n`);
});

test('ids on agent lines only: each agent line of a record gets an id, every other byte stays', () => {
  const dir = home();
  const result = run(dir);
  expect(result.stderr).toContain('has no git repository. Start one');
  expect(result.status).toBe(0);
  for (const [path, [, after]] of Object.entries(notes)) expect(placeholders(note(dir, path))).toBe(after);
  const ids = migrated.flatMap((path) => Array.from(note(dir, path).matchAll(/ \^([tcl][0-9a-z]{6})\b/g), (match) => match[1]));
  expect(new Set(ids).size).toBe(5);
  expect(JSON.parse(readFileSync(join(dir, 'config', 'config.json'), 'utf8'))).toEqual({ vault: join(dir, 'vault'), schema_version: 1 });
  expect(readFileSync(join(dir, 'config', 'config.json.m1.bak'), 'utf8')).toBe(JSON.stringify({ vault: join(dir, 'vault') }));
});

test('migrate skips a people note the people policy refuses and still sets the version', () => {
  const dir = home();
  const person = '# Sam\n\n## Log\n\n- 2026-12-01 Prefers mail (source: chat)\n';
  mkdirSync(join(dir, 'vault', 'people'));
  writeFileSync(join(dir, 'vault', 'people', 'sam.md'), person);
  const result = run(dir);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('people/sam.md: not migrated: refused: a people note takes lines only while the crm pack is on');
  expect(note(dir, 'people/sam.md')).toBe(person);
  expect(JSON.parse(readFileSync(join(dir, 'config', 'audit.jsonl'), 'utf8').split('\n')[0])).toMatchObject({ op: 'ids' });
  expect(readFileSync(join(dir, 'config', 'audit.jsonl'), 'utf8')).not.toContain('blocked');
  expect(JSON.parse(readFileSync(join(dir, 'config', 'config.json'), 'utf8')).schema_version).toBe(1);
});

test('migrate backup: an archive of the vault and config.json as they were lands outside the vault first', () => {
  const dir = home();
  const config = readFileSync(join(dir, 'config', 'config.json'));
  const result = run(dir);
  expect(result.status).toBe(0);
  const [archive] = backups(dir);
  expect(archive).toMatch(/^migrate-\d{8}T\d{6}-\d{3}Z\.tar\.gz$/);
  const file = join(dir, 'config', 'backups', archive);
  expect(result.stdout).toContain(`backup: ${file}\n`);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, 'config', 'backups')).mode & 0o777).toBe(0o700);
  const out = join(dir, 'restored');
  mkdirSync(out);
  expect(spawnSync('tar', ['-xzf', file, '-C', out]).status).toBe(0);
  expect(readdirSync(out).sort()).toEqual(['config.json', 'vault']);
  expect(readFileSync(join(out, 'config.json'))).toEqual(config);
  for (const [path, [text]] of Object.entries(notes)) expect(readFileSync(join(out, 'vault', path), 'utf8')).toBe(text);
});

test('migrate commit: without a yes no repository starts and the ids land without commits', () => {
  const dir = home();
  expect(run(dir, [], 'n\n').status).toBe(0);
  expect(readdirSync(join(dir, 'vault'))).toEqual(['daily', 'projects']);
  expect(placeholders(note(dir, 'daily/2026-12-01.md'))).toBe(notes['daily/2026-12-01.md'][1]);
  const audit = readFileSync(join(dir, 'config', 'audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(audit.map(({ commit, uncommitted }) => [commit, uncommitted])).toEqual([[null, 'no-repository'], [null, 'no-repository']]);
});

test('migrate commit: a yes starts a repository whose commits hold only migrated paths, and a second run changes nothing', () => {
  const dir = home();
  const result = run(dir, [], 'y\n');
  expect(result.status).toBe(0);
  const commits = git(dir, 'log', '--reverse', '--format=%H %s').trim().split('\n').map((line) => line.split(' '));
  expect(commits).toHaveLength(3);
  const files = (sha: string) => git(dir, 'show', '--format=', '--name-only', sha).trim().split('\n');
  expect(files(commits[0][0])).toEqual(migrated);
  for (const path of migrated) expect(git(dir, 'show', `${commits[0][0]}:${path}`)).toBe(notes[path][0]);
  expect(commits.slice(1).map(([sha]) => files(sha))).toEqual(migrated.map((path) => [path]));
  expect(commits.slice(1).map(([, client, op]) => `${client} ${op}`)).toEqual(['migrate: id', 'migrate: id']);
  expect(git(dir, 'status', '--porcelain')).toBe('?? projects/plain.md\n');
  const before = tree(dir);
  const again = run(dir, [], 'y\n');
  expect(again.stdout).toBe('nothing to migrate\n');
  expect(again.status).toBe(0);
  expect(tree(dir)).toEqual(before);
  expect(backups(dir)).toHaveLength(1);
});

test('migrate commit: a yes with no note to change still gives the repository a first commit, holding no file', () => {
  const dir = home();
  for (const path of migrated) rmSync(join(dir, 'vault', path));
  const result = run(dir, [], 'y\n');
  expect(result.status).toBe(0);
  expect(git(dir, 'log', '--format=%s').trim()).toBe('migrate: start the repository with 0 notes');
  expect(git(dir, 'ls-tree', '-r', '--name-only', 'HEAD')).toBe('');
  expect(git(dir, 'status', '--porcelain')).toBe('?? projects/\n');
});

test('migrate commit: a yes without a git identity starts no repository and changes no note', () => {
  const dir = home();
  writeFileSync(join(dir, '.gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  const result = run(dir, [], 'y\n');
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('no email was given');
  expect(readdirSync(join(dir, 'vault'))).toEqual(['daily', 'projects']);
  for (const [path, [text]] of Object.entries(notes)) expect(note(dir, path)).toBe(text);
});

test('migrate commit: in an existing repository the commits keep the user\'s other changes out', () => {
  const dir = home();
  writeFileSync(join(dir, 'vault', 'staged.md'), 'first\n');
  git(dir, 'init', '-q');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'start');
  const start = git(dir, 'rev-parse', 'HEAD').trim();
  writeFileSync(join(dir, 'vault', 'projects', 'plain.md'), `${notes['projects/plain.md'][0]}- 2026-12-02 Not yet committed\n`);
  writeFileSync(join(dir, 'vault', 'staged.md'), 'second\n');
  git(dir, 'add', 'staged.md');
  const result = run(dir);
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  const commits = git(dir, 'log', '--format=%H', `${start}..HEAD`).trim().split('\n');
  expect(commits.map((sha) => git(dir, 'show', '--format=', '--name-only', sha).trim()).sort()).toEqual(migrated);
  for (const path of migrated) expect(git(dir, 'show', `HEAD:${path}`)).toBe(note(dir, path));
  expect(git(dir, 'status', '--porcelain')).toBe(' M projects/plain.md\nM  staged.md\n');
});

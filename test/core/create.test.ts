import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { writeNotes } from '../../src/core/gateway.ts';
import { ConflictError } from '../../src/core/index.ts';
import { brain } from './shipped.ts';

// A scratch config folder and vault per test, and a git identity and config of their own: never the real ones.
let dir: string;
let vault: string;
let home: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'create-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  mkdirSync(vault);
  mkdirSync(home);
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function git(...args: string[]) {
  const result = spawnSync('git', args, { cwd: vault, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}
function repository(files: Record<string, string> = { 'goals.md': '# Goals\n' }) {
  git('init', '-q', '-b', 'main');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(vault, path, '..'), { recursive: true });
    writeFileSync(join(vault, path), text);
  }
  git('add', '.');
  git('commit', '-q', '-m', 'start');
}

// A new note of `text` at `path` by the create write of a batch of several notes.
const create = (path: string, text: string, dryRun?: true) =>
  writeNotes(brain, home, vault, 'plan', [{ note: path, kind: 'create', text }], { client: 'cli', dryRun });

test('create: a new note in new folders, one commit named for the op and its path, and nothing in the config folder', async () => {
  repository();
  await create('projects/cases/2026-10.md', '# Case\n');
  expect(readFileSync(join(vault, 'projects/cases/2026-10.md'), 'utf8')).toBe('# Case\n');
  expect(git('log', '-1', '--format=%s').trim()).toBe('cli: plan in projects/cases/2026-10.md');
  expect(readdirSync(home)).toEqual([]);
  expect(git('show', '--format=', '--name-status', 'HEAD').trim()).toBe('A\tprojects/cases/2026-10.md');
  expect(git('status', '--porcelain').trim()).toBe('');
});

// A file system that ignores case, such as APFS by default: only there can a folder's name differ from its name on disk.
const ignoresCase = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'case-'));
  try {
    writeFileSync(join(probe, 'a.md'), '');
    return existsSync(join(probe, 'A.md'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

test.skipIf(!ignoresCase)('create: a folder of another case on disk is committed by its name on disk', async () => {
  repository({ 'Projects/notes.md': 'notes\n' });
  await create('projects/digests/x.md', 'x\n');
  expect(git('ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n')).toEqual(['Projects/digests/x.md', 'Projects/notes.md']);
});

test('create: a new note gets mode 0644', async () => {
  await create('projects/digests/2026-10.md', '# October\n');
  expect(statSync(join(vault, 'projects/digests/2026-10.md')).mode & 0o777).toBe(0o644);
});

test('create: a note at the path with other text stays byte for byte, and nothing is written', async () => {
  mkdirSync(join(vault, 'projects'));
  writeFileSync(join(vault, 'projects/x.md'), 'mine\n');
  await expect(create('projects/x.md', 'new\n')).rejects.toThrow(ConflictError);
  expect(readFileSync(join(vault, 'projects/x.md'), 'utf8')).toBe('mine\n');
  expect(readdirSync(home)).toEqual([]);
});

test('create: a folder linked outside the vault is refused and nothing is written there', async () => {
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(vault, 'projects'));
  await expect(create('projects/x.md', 'new\n')).rejects.toThrow('projects/x.md lies outside the vault');
  expect(existsSync(join(outside, 'x.md'))).toBe(false);
});

test('create dry run: no folder, file or commit', async () => {
  await create('projects/digests/2026-10.md', '# October\n', true);
  expect(existsSync(join(vault, 'projects'))).toBe(false);
  expect(readdirSync(home)).toEqual([]);
});

test('a note batch gives each record a block id and names its line, also with CRLF line endings', async () => {
  const text = '---\r\nsource: chat\r\n---\r\n## Decisions\r\n\r\n- 2026-12-16 Use Y [status:: accepted] (source: chat)\r\n';
  const { added } = await writeNotes(brain, home, vault, 'note', [{ note: 'research/crlf.md', kind: 'create', text }], { client: 'cli' });
  const id = added[0]?.id ?? '';
  expect(id).toMatch(/^d[0-9a-z]{6}$/);
  expect(added).toEqual([{ id, note: 'research/crlf.md', line: 6, text: `- 2026-12-16 Use Y [status:: accepted] (source: chat) ^${id}` }]);
  expect(readFileSync(join(vault, 'research', 'crlf.md'), 'utf8')).toBe(text.replace('(source: chat)\r\n', `(source: chat) ^${id}\r\n`));
});

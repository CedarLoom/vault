import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { create, fill } from '../src/gateway.ts';
import { addDerived, ConflictError, read, setReviewCriteria, ShapeError } from '../src/index.ts';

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
const audit = () => readFileSync(join(home, 'audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const journal = () => join(home, 'audit.pending');

test('create: a new note in new folders, one commit and an audit line without its path', async () => {
  repository();
  await create(home, vault, 'career/cases/2026-10.md', '# Case\n', { client: 'cli' });
  expect(readFileSync(join(vault, 'career/cases/2026-10.md'), 'utf8')).toBe('# Case\n');
  const [record] = audit();
  expect(Object.keys(record).sort()).toEqual(['at', 'client', 'commit', 'op']);
  expect(record.op).toBe('create');
  expect(git('log', '-1', '--format=%H %s').trim()).toBe(`${record.commit} cli: create career/cases/2026-10.md`);
  expect(git('show', '--format=', '--name-status', 'HEAD').trim()).toBe('A\tcareer/cases/2026-10.md');
  expect(git('status', '--porcelain').trim()).toBe('');
});

test('create private: mode 0600 and no commit, so git holds no copy readable by others', async () => {
  repository();
  await create(home, vault, 'career/cases/2026-10-prep.md', '# Prep\n', { client: 'cli', private: true });
  expect(statSync(join(vault, 'career/cases/2026-10-prep.md')).mode & 0o777).toBe(0o600);
  expect(audit()[0]).toMatchObject({ op: 'create', commit: null, uncommitted: 'private' });
  expect(git('log', '--format=%s').trim()).toBe('start');
  expect(git('status', '--porcelain', '--untracked-files=all').trim()).toBe('?? career/cases/2026-10-prep.md');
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
  repository({ 'Career/notes.md': 'notes\n' });
  await create(home, vault, 'career/digests/x.md', 'x\n', { client: 'cli' });
  expect(git('ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n')).toEqual(['Career/digests/x.md', 'Career/notes.md']);
});

test('create: a note that is not private gets mode 0644', async () => {
  await create(home, vault, 'career/digests/2026-10.md', '# October\n', { client: 'cli' });
  expect(statSync(join(vault, 'career/digests/2026-10.md')).mode & 0o777).toBe(0o644);
  expect(audit()[0]).toMatchObject({ op: 'create', commit: null, uncommitted: 'no-repository' });
});

test('create with no first commit: an empty start commit, then the create\'s commit', async () => {
  git('init', '-q', '-b', 'main');
  await create(home, vault, 'career/digests/2026-10.md', '# October\n', { client: 'cli' });
  expect(readFileSync(join(vault, 'career/digests/2026-10.md'), 'utf8')).toBe('# October\n');
  expect(git('log', '--format=%s').trim().split('\n')).toEqual(['cli: create career/digests/2026-10.md', 'cli: start the history']);
  expect(audit()[0]).toMatchObject({ op: 'create', commit: git('rev-parse', 'HEAD').trim() });
});

test('create: a file at the path stays byte for byte, and nothing is logged', async () => {
  mkdirSync(join(vault, 'career'));
  writeFileSync(join(vault, 'career/x.md'), 'mine\n');
  await expect(create(home, vault, 'career/x.md', 'new\n', { client: 'cli' })).rejects.toThrow(ConflictError);
  expect(readFileSync(join(vault, 'career/x.md'), 'utf8')).toBe('mine\n');
  expect(existsSync(join(home, 'audit.jsonl'))).toBe(false);
});

test('create: a folder linked outside the vault is refused and nothing is written there', async () => {
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(vault, 'career'));
  await expect(create(home, vault, 'career/x.md', 'new\n', { client: 'cli' })).rejects.toThrow('career/x.md lies outside the vault');
  expect(existsSync(join(outside, 'x.md'))).toBe(false);
});

test('create: a path an ignore rule matches gets no commit and stays unstaged', async () => {
  repository({ '.gitignore': 'career/cases/*-prep.md\n' });
  await create(home, vault, 'career/cases/2026-10-prep.md', '# Prep\n', { client: 'cli' });
  expect(audit()[0]).toMatchObject({ op: 'create', commit: null, uncommitted: 'ignored' });
  expect(git('log', '--format=%s').trim()).toBe('start');
  expect(git('ls-files', 'career').trim()).toBe('');
});

test('create dry run: no folder, file, audit line or commit', async () => {
  await create(home, vault, 'career/digests/2026-10.md', '# October\n', { client: 'cli', dryRun: true });
  expect(existsSync(join(vault, 'career'))).toBe(false);
  expect(existsSync(join(home, 'audit.jsonl'))).toBe(false);
});

test('journal: a pending create whose bytes a note holds is logged without a commit', async () => {
  mkdirSync(join(vault, 'career'));
  writeFileSync(join(vault, 'career/x.md'), 'written\n');
  // The SHA-256 of the note's path, a NUL and its bytes.
  const hash = createHash('sha256').update('career/x.md\0written\n').digest('hex');
  writeFileSync(journal(), JSON.stringify({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'create', head: null, uncommitted: 'no-repository', written: hash } }));
  await create(home, vault, 'career/y.md', 'next\n', { client: 'cli' });
  expect(audit()[0]).toEqual({ at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'create', commit: null, uncommitted: 'no-repository' });
  expect(audit()[1]).toMatchObject({ op: 'create' });
  expect(existsSync(journal())).toBe(false);
});

test('journal: a pending create found in no commit and no file refuses the next write and stays', async () => {
  const pending = { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'create', head: null, uncommitted: 'no-repository', written: '0'.repeat(64) };
  writeFileSync(journal(), JSON.stringify({ pending }));
  await expect(create(home, vault, 'career/y.md', 'next\n', { client: 'cli' })).rejects.toThrow('holds the bytes of its write');
  expect(existsSync(join(vault, 'career/y.md'))).toBe(false);
  expect(JSON.parse(readFileSync(journal(), 'utf8'))).toEqual({ pending });
});

test('journal: the same bytes at another path do not count as the pending create', async () => {
  mkdirSync(join(vault, 'career'));
  writeFileSync(join(vault, 'career/other.md'), 'written\n');
  const hash = createHash('sha256').update('career/x.md\0written\n').digest('hex');
  writeFileSync(journal(), JSON.stringify({ pending: { at: '2026-12-12T09:00:00.000Z', client: 'cli', op: 'create', head: null, uncommitted: 'no-repository', written: hash } }));
  await expect(create(home, vault, 'career/y.md', 'next\n', { client: 'cli' })).rejects.toThrow('note write is unknown');
});

test('fill: an empty section takes the lines after its blank line; every other line stays', async () => {
  const text = '# Goals\n\n## Review criteria\n\n## Audience\n\n- Maria\n';
  writeFileSync(join(vault, 'goals.md'), text);
  const { line } = await fill(home, read(vault, 'goals.md'), 'Review criteria', ['### Levels', 'Current: II'], { client: 'cli' });
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe('# Goals\n\n## Review criteria\n\n### Levels\nCurrent: II\n\n## Audience\n\n- Maria\n');
  expect(line).toBe(5);
  expect(audit()[0]).toMatchObject({ op: 'fill', commit: null });
});

test('fill: a note without the heading gets it at its end', async () => {
  writeFileSync(join(vault, 'goals.md'), '# Goals\n\n## Goals\n\n- Ship');
  const { line } = await fill(home, read(vault, 'goals.md'), 'Review criteria', ['### Scale', '- Meets'], { client: 'cli' });
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe('# Goals\n\n## Goals\n\n- Ship\n\n## Review criteria\n\n### Scale\n- Meets\n');
  expect(line).toBe(9);
});

test.each([
  ['a line', '## Review criteria\n\nCurrent: I\n'],
  ['a subsection', '## Review criteria\n\n### Scale\n\n## Audience\n'],
  ['a second section of that heading', '## Review criteria\n\n## Audience\n\n## Review criteria\n- x\n'],
])('fill: a section that holds %s is refused and the note stays', async (_, text) => {
  writeFileSync(join(vault, 'goals.md'), text);
  await expect(fill(home, read(vault, 'goals.md'), 'Review criteria', ['### Levels', 'Current: II'], { client: 'cli' }))
    .rejects.toThrow(ConflictError);
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe(text);
  expect(existsSync(join(home, 'audit.jsonl'))).toBe(false);
});

test.each([['## Other'], ['```'], ['---'], ['===']])('fill: the line %s, which would end or break the section, is refused', async (bad) => {
  writeFileSync(join(vault, 'goals.md'), '## Review criteria\n');
  await expect(fill(home, read(vault, 'goals.md'), 'Review criteria', ['### Levels', bad, 'Current: II'], { client: 'cli' }))
    .rejects.toThrow('would end or break the section');
});

test('fill: refuses a heading with a lone surrogate', async () => {
  const existing = '# Goals\n\n## Review\uFFFD\n\nExisting\n';
  writeFileSync(join(vault, 'goals.md'), existing);
  await expect(fill(home, read(vault, 'goals.md'), 'Review\ud800', ['### Levels', 'Current: II'], { client: 'cli' }))
    .rejects.toThrow(/lone surrogate/);
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe(existing);
  expect(existsSync(join(home, 'audit.jsonl'))).toBe(false);
});

test('derived: a path outside career/ and views/, or linked into inbox/, is a ShapeError', async () => {
  mkdirSync(join(vault, 'inbox'));
  symlinkSync(join(vault, 'inbox'), join(vault, 'career'));
  for (const path of ['projects/x.md', 'career/x.md', 'x.md']) {
    await expect(addDerived(home, vault, { path, body: 'x\n', derivedFrom: 'track-record import' }, { client: 'cli' }))
      .rejects.toThrow(ShapeError);
  }
  expect(existsSync(join(vault, 'inbox/x.md'))).toBe(false);
});

test('derived: a symbolic link at the path is a ConflictError and stays', async () => {
  mkdirSync(join(vault, 'career'));
  writeFileSync(join(dir, 'target.md'), 'secret\n');
  symlinkSync(join(dir, 'target.md'), join(vault, 'career/x.md'));
  await expect(addDerived(home, vault, { path: 'career/x.md', body: 'x\n', derivedFrom: 'track-record import' }, { client: 'cli' }))
    .rejects.toThrow(ConflictError);
  expect(readFileSync(join(dir, 'target.md'), 'utf8')).toBe('secret\n');
});

test('derived roles: a note whose bytes equal the text as rewritten is skipped; one that holds the names is a ConflictError', async () => {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault: '/vault', people: 'roles' }));
  mkdirSync(join(vault, 'people'));
  writeFileSync(join(vault, 'people/Riya Patel.md'), '---\nrelation: manager\n---\n');
  const input = { path: 'career/brag.md', body: 'Shipped with Riya Patel\n', derivedFrom: 'track-record import' };
  const written = '---\nderived_from: track-record import\n---\nShipped with management\n';
  expect(await addDerived(home, vault, input, { client: 'cli' })).toEqual({ note: 'career/brag.md' });
  expect(readFileSync(join(vault, 'career/brag.md'), 'utf8')).toBe(written);
  expect(await addDerived(home, vault, input, { client: 'cli' })).toEqual({ note: 'career/brag.md', skipped: 'duplicate' });
  writeFileSync(join(vault, 'career/brag.md'), '---\nderived_from: track-record import\n---\nShipped with Riya Patel\n');
  await expect(addDerived(home, vault, input, { client: 'cli' })).rejects.toThrow(ConflictError);
  expect(audit()).toHaveLength(1);
});

test('roles: a create keeps each line ending, and a name wrapped across one refuses a create or fill', async () => {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault: '/vault', people: 'roles' }));
  mkdirSync(join(vault, 'people/team'), { recursive: true });
  writeFileSync(join(vault, 'people/team/Sam Lee.md'), '');
  writeFileSync(join(vault, 'goals.md'), '# Goals\n');
  await create(home, vault, 'career/wrap.md', 'Worked with\nSam Lee\r\n', { client: 'cli' });
  expect(readFileSync(join(vault, 'career/wrap.md'), 'utf8')).toBe('Worked with\nteam\r\n');
  await expect(create(home, vault, 'career/name.md', 'Worked with Sam\nLee Ann\n', { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: a name' });
  await expect(fill(home, read(vault, 'goals.md'), 'Notes', ['Met Sam', 'Lee today'], { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: a name' });
  // A name that wraps out of a list line too.
  await expect(create(home, vault, 'career/list.md', '- Worked with Sam\nLee Ann\n', { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: a name' });
  await expect(fill(home, read(vault, 'goals.md'), 'Notes', ['- Met Sam ', 'Lee today'], { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: a name' });
  expect(existsSync(join(vault, 'career/name.md'))).toBe(false);
  expect(existsSync(join(vault, 'career/list.md'))).toBe(false);
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe('# Goals\n');
  expect(audit().map((line) => line.blocked)).toEqual([undefined, ...Array(4).fill('people: a name')]);
});

test('roles: criteria set again reads the criteria it wrote as the same', async () => {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault: '/vault', people: 'roles' }));
  mkdirSync(join(vault, 'people'));
  writeFileSync(join(vault, 'people/Riya Patel.md'), '---\nrelation: manager\n---\n');
  writeFileSync(join(vault, 'goals.md'), '# Goals\n');
  const criteria = {
    levels: { current: 'L4' }, scale: [], reviewDates: [], sources: [],
    criteria: [{ name: 'Leadership like Riya Patel', current: 'mentor like Riya Patel' }],
  };
  const first = await setReviewCriteria(home, read(vault, 'goals.md'), criteria, { client: 'cli' });
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toContain('- Leadership like management: at L4: mentor like management\n');
  const again = await setReviewCriteria(home, read(vault, 'goals.md'), criteria, { client: 'cli' });
  expect(again.items).toEqual(first.items.map((item) => ({ ...item, state: 'same' })));
});

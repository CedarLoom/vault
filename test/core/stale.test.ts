import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { check, parseSchema } from '../../src/core/index.ts';

// A scratch vault with its own repository, and a git identity and config of their own. Its schema gives project, org
// and research notes staleDays 90, and person notes none.
const kind = (folder: string, staleDays?: number) => ({ path: `^${folder}/[^/]+\\.md$`, ...(staleDays && { staleDays }) });
const schemaOf = (days?: number) => parseSchema(JSON.stringify({
  type: 'test',
  version: 2,
  kinds: {},
  views: {},
  notes: { project: kind('projects', days), org: kind('orgs', days), research: kind('research', days), person: kind('people') },
}), 'schema.json');
const schema = schemaOf(90);
let dir: string;
let vault: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'stale-')));
  vault = join(dir, 'vault');
  for (const folder of ['projects', 'orgs', 'research', 'people']) mkdirSync(join(vault, folder), { recursive: true });
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  git('init', '-q', '-b', 'main');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function git(...args: string[]) {
  const result = spawnSync('git', args, { cwd: vault, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
}
// Commits the notes, each with its text, at noon of `date`.
function commitAt(date: string, ...paths: string[]) {
  for (const path of paths) writeFileSync(join(vault, path), `# ${path}\n\n${date}\n`);
  git('add', ...paths);
  vi.stubEnv('GIT_COMMITTER_DATE', `${date}T12:00:00`);
  vi.stubEnv('GIT_AUTHOR_DATE', `${date}T12:00:00`);
  git('commit', '-q', '-m', `notes of ${date}`);
}
// The note-stale findings of a check on 2026-12-16.
const stale = (one = schema) =>
  check(vault, one, { date: '2026-12-16' }).findings
    .filter((f) => f.check === 'note-stale').map((f) => `${f.path} ${f.check} ${f.detail}`);

function vaultOfDates() {
  commitAt('2026-08-01', 'projects/old.md', 'orgs/acme.md', 'research/llm.md', 'people/riya.md', 'projects/edited.md', 'old.md');
  // 90 days before 2026-12-16, then 89.
  commitAt('2026-09-17', 'projects/edge.md');
  commitAt('2026-09-18', 'projects/fresh.md');
  // A later commit of an old note makes it fresh.
  commitAt('2026-08-02', 'research/later.md');
  commitAt('2026-12-01', 'research/later.md');
  writeFileSync(join(vault, 'projects/edited.md'), '# edited\n\nmine\n');
  writeFileSync(join(vault, 'projects/new.md'), '# new\n');
}

test('stale report: staleDays reports each note of its kind last committed that many days ago or more', () => {
  vaultOfDates();
  expect(stale().sort()).toEqual([
    'orgs/acme.md note-stale 2026-08-01',
    'projects/edge.md note-stale 2026-09-17',
    'projects/old.md note-stale 2026-08-01',
    'research/llm.md note-stale 2026-08-01',
  ]);
});

test('stale report: a schema without staleDays gets no stale finding and runs no note-stale check', () => {
  vaultOfDates();
  const report = check(vault, schemaOf(), { date: '2026-12-16' });
  expect([stale(schemaOf()), report.counts['note-stale'], report.notChecked]).toEqual([[], undefined, []]);
});

test('stale report: a vault without a repository, as git is optional, runs no note-stale check', () => {
  rmSync(join(vault, '.git'), { recursive: true });
  writeFileSync(join(vault, 'projects/old.md'), '# old\n');
  const report = check(vault, schema, { date: '2026-12-16' });
  expect(report.findings.filter((f) => f.check === 'note-stale')).toEqual([]);
  expect(report.notChecked).toEqual([]);
  expect(report.counts['note-stale']).toBeUndefined();
});

test('stale report: a note taken out of git and ignored, and a branch without a commit, give no stale finding', () => {
  const team = () => check(vault, schema, { date: '2026-12-16' });
  writeFileSync(join(vault, 'projects/kept.md'), '# kept\n');
  expect([team().findings.filter((f) => f.check === 'note-stale'), team().counts['note-stale'], team().notChecked]).toEqual([[], 0, []]);
  commitAt('2026-08-01', 'projects/gone.md');
  git('rm', '-q', '--cached', 'projects/gone.md');
  writeFileSync(join(vault, '.gitignore'), 'projects/gone.md\n');
  git('add', '.gitignore');
  git('commit', '-q', '-m', 'forget gone');
  expect(team().findings.filter((f) => f.check === 'note-stale')).toEqual([]);
});

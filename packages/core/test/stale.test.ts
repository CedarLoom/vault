import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { check } from '../src/index.ts';

// A scratch vault with its own repository, a templates folder with core.md, and a git identity and config of their own.
const repo = fileURLToPath(new URL('../../../', import.meta.url));
let dir: string;
let vault: string;
let templates: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'stale-')));
  vault = join(dir, 'vault');
  templates = join(dir, 'templates');
  mkdirSync(templates);
  cpSync(join(repo, 'test/fixtures/product/templates/core.md'), join(templates, 'core.md'));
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
// The note-stale findings of a check on 2026-12-16 in a vault of `profile`.
const stale = (profile?: 'personal' | 'shared' | 'team') =>
  check(vault, templates, { date: '2026-12-16', all: true, ...(profile && { profile }) }).findings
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

test('stale report: a team vault reports each project, org and research note last committed 90 days ago or more', () => {
  vaultOfDates();
  expect(stale('team').sort()).toEqual([
    'orgs/acme.md note-stale 2026-08-01',
    'projects/edge.md note-stale 2026-09-17',
    'projects/old.md note-stale 2026-08-01',
    'research/llm.md note-stale 2026-08-01',
  ]);
});

test('stale report personal: personal and shared vaults, and a vault without a profile, get no stale finding', () => {
  vaultOfDates();
  expect([stale('personal'), stale('shared'), stale()]).toEqual([[], [], []]);
});

test('stale report: a team vault without a repository says the check did not run', () => {
  rmSync(join(vault, '.git'), { recursive: true });
  writeFileSync(join(vault, 'projects/old.md'), '# old\n');
  const report = check(vault, templates, { date: '2026-12-16', all: true, profile: 'team' });
  expect(report.findings.filter((f) => f.check === 'note-stale')).toEqual([]);
  expect(report.notChecked).toContain('note-stale (not a git repository)');
  expect(report.counts['note-stale']).toBeUndefined();
});

test('stale report: a note taken out of git and ignored, and a branch without a commit, give no stale finding', () => {
  const team = () => check(vault, templates, { date: '2026-12-16', all: true, profile: 'team' });
  writeFileSync(join(vault, 'projects/kept.md'), '# kept\n');
  expect([team().findings.filter((f) => f.check === 'note-stale'), team().counts['note-stale'], team().notChecked]).toEqual([[], 0, []]);
  commitAt('2026-08-01', 'projects/gone.md');
  git('rm', '-q', '--cached', 'projects/gone.md');
  writeFileSync(join(vault, '.gitignore'), 'projects/gone.md\n');
  git('add', '.gitignore');
  git('commit', '-q', '-m', 'forget gone');
  expect(team().findings.filter((f) => f.check === 'note-stale')).toEqual([]);
});

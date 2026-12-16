import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LineRecord } from '@vault/schema';
import { type Addition, append, check, read, records, type VaultEvent } from '../src/index.ts';
import { parse } from '../src/note.ts';
import { brain } from './shipped.ts';

// A scratch config folder, team vault, bare remote and second clone per test, with a git identity and config of their own.
const repo = fileURLToPath(new URL('../../../', import.meta.url));
let dir: string;
let vault: string;
let home: string;
let remote: string;
let other: string;
const path = 'projects/billing.md';
const plain = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n';
const log: Addition = { kind: 'log', text: '- 2026-12-12 Sent the invoices (source: chat)' };

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}
const profile = (name: string) => writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, profile: name }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'team-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  remote = join(dir, 'remote.git');
  other = join(dir, 'other');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(vault, path), plain);
  writeFileSync(join(vault, 'other.md'), 'other\n');
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(vault, 'init', '-q', '-b', 'main');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'start');
  git(vault, 'remote', 'add', 'origin', remote);
  git(vault, 'push', '-q', '-u', 'origin', 'main');
  git(vault, 'remote', 'set-head', 'origin', 'main');
  git(dir, 'clone', '-q', remote, other);
  profile('team');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function write() {
  const events: VaultEvent[] = [];
  const [added] = await append(brain, home, read(vault, path), [log], { client: 'cli', onEvent: (event) => events.push(event) });
  return { id: added!.id, events };
}

test('team batch commits on its branch: the first batch pushes a new review branch with its upstream, a later one merges it first', async () => {
  git(vault, 'switch', '-q', '-c', 'riya-notes');
  const first = await write();
  expect(first.events.map((event) => event.type)).toEqual(['item.added']);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cli: append ${first.id} to projects/billing.md`);
  expect(git(remote, 'rev-parse', 'riya-notes')).toBe(git(vault, 'rev-parse', 'HEAD'));
  expect(git(vault, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/riya-notes');
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'main'));

  git(other, 'fetch', '-q');
  git(other, 'switch', '-q', 'riya-notes');
  writeFileSync(join(other, 'other.md'), 'their other\n');
  git(other, 'commit', '-q', '-am', 'their other');
  git(other, 'push', '-q');
  const second = await write();
  expect(second.events.map((event) => event.type)).toEqual(['item.added']);
  expect(readFileSync(join(vault, 'other.md'), 'utf8')).toBe('their other\n');
  expect(git(remote, 'rev-parse', 'riya-notes')).toBe(git(vault, 'rev-parse', 'HEAD'));
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'main'));
});

test('team batch refuses the default branch: on it, on a branch that pushes to it, or with no default known, it writes nothing', async () => {
  const edited = `${plain}- 2026-12-02 A line of the user (source: chat)\n`;
  writeFileSync(join(vault, path), edited);
  const start = git(vault, 'rev-parse', 'HEAD');
  // HEAD and every branch, as a branch Main is unborn on a case-sensitive file system and main on macOS.
  const refused = async (reason: string) => {
    await expect(write()).rejects.toThrow(`${path}: ${reason}; the batch wrote nothing`);
    expect(readFileSync(join(vault, path), 'utf8')).toBe(edited);
    expect(git(vault, 'rev-list', '--all')).toBe(start);
    expect(git(remote, 'rev-parse', 'main')).toBe(start);
  };
  const review = 'switch to a review branch with git switch --no-track -c <name>';
  await refused(`a team vault writes on a review branch, and the branch main is main, the default branch of origin: ${review}`);
  git(vault, 'symbolic-ref', 'HEAD', 'refs/heads/Main');
  await refused(`a team vault writes on a review branch, and the branch Main is main, the default branch of origin: ${review}`);
  git(vault, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(vault, 'switch', '-q', '--detach');
  await refused('a team vault commits each batch on its review branch, and the repository cannot commit now: finish the merge or rebase, switch to a branch from a detached HEAD, or set a git identity');
  git(vault, 'switch', '-q', '-c', 'review', '--track', 'origin/main');
  await refused(`a team vault writes on a review branch, and the branch review pushes to main, the default branch of origin: ${review}`);
  // A remote out of reach: the default the last fetch left, then none.
  git(vault, 'remote', 'set-url', 'origin', join(dir, 'gone.git'));
  git(vault, 'switch', '-q', 'main');
  await refused(`a team vault writes on a review branch, and the branch main is main, the default branch of origin: ${review}`);
  git(vault, 'switch', '-q', 'review');
  git(vault, 'branch', '-q', '--unset-upstream');
  git(vault, 'remote', 'set-head', 'origin', '-d');
  await refused('the default branch of the remote origin is not known: run git remote set-head origin --auto');

  profile('personal');
  await write();
  expect(git(vault, 'rev-list', '--count', `${start}..HEAD`)).toBe('2');
});

test('team batch pushes to its review branch: an unborn branch configured to track the default branch pushes to its own name', async () => {
  git(vault, 'symbolic-ref', 'HEAD', 'refs/heads/fresh');
  git(vault, 'config', 'branch.fresh.remote', 'origin');
  git(vault, 'config', 'branch.fresh.merge', 'refs/heads/main');
  const main = git(remote, 'rev-parse', 'main');
  const { events } = await write();
  expect(events.map((event) => event.type)).toEqual(['item.added']);
  expect(git(remote, 'rev-parse', 'fresh')).toBe(git(vault, 'rev-parse', 'HEAD'));
  expect(git(remote, 'rev-parse', 'main')).toBe(main);
});

test('team batch reads the default branch from the remote: on a branch the remote made its default, it writes, commits and merges nothing', async () => {
  git(vault, 'switch', '-q', '-c', 'review');
  git(vault, 'push', '-q', '-u', 'origin', 'review');
  git(other, 'fetch', '-q');
  git(other, 'switch', '-q', 'review');
  writeFileSync(join(other, 'other.md'), 'their other\n');
  git(other, 'commit', '-q', '-am', 'their other');
  git(other, 'push', '-q');
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/review');
  const edited = `${plain}- 2026-12-02 A line of the user (source: chat)\n`;
  writeFileSync(join(vault, path), edited);
  const head = git(vault, 'rev-parse', 'HEAD');
  await expect(write()).rejects.toThrow(
    `${path}: a team vault writes on a review branch, and the branch review is review, the default branch of origin: switch to a review branch with git switch --no-track -c <name>; the batch wrote nothing`,
  );
  expect([readFileSync(join(vault, path), 'utf8'), readFileSync(join(vault, 'other.md'), 'utf8')]).toEqual([edited, 'other\n']);
  expect([git(vault, 'rev-parse', 'HEAD'), git(remote, 'rev-parse', 'review')]).toEqual([head, git(other, 'rev-parse', 'HEAD')]);
});

test('team batch checks the repository it pushes to: a push URL whose default is the branch, several push URLs or a remote naming no default writes nothing', async () => {
  git(vault, 'switch', '-q', '-c', 'review');
  const pushed = join(dir, 'pushed.git');
  git(dir, 'clone', '-q', '--bare', remote, pushed);
  git(pushed, 'branch', 'review', 'main');
  git(pushed, 'symbolic-ref', 'HEAD', 'refs/heads/review');
  git(vault, 'config', 'remote.origin.pushurl', pushed);
  const head = git(vault, 'rev-parse', 'HEAD');
  const refused = async (reason: string) => {
    await expect(write()).rejects.toThrow(`${path}: ${reason}; the batch wrote nothing`);
    expect([readFileSync(join(vault, path), 'utf8'), git(vault, 'rev-parse', 'HEAD')]).toEqual([plain, head]);
  };
  await refused('a team vault writes on a review branch, and the branch review is review, the default branch of origin: switch to a review branch with git switch --no-track -c <name>');
  git(vault, 'config', '--add', 'remote.origin.pushurl', remote);
  await refused('a team vault pushes its review branch to one repository, and the remote origin has 2 push URLs: keep one');
  git(vault, 'config', '--unset-all', 'remote.origin.pushurl');
  git(remote, 'update-ref', '--no-deref', 'HEAD', head);
  await refused('the remote origin names no default branch: push the default branch to it first, or set one on the git host');
  expect([git(pushed, 'rev-parse', 'review'), git(remote, 'for-each-ref', 'refs/heads/review')]).toEqual([head, '']);
});

test('team decision owner: a decision line takes an owner, and cvault check reports each accepted decision without one in a team vault', async () => {
  profile('personal');
  const [owned] = await append(brain, home, read(vault, path), [
    { kind: 'decision', text: '- Bill monthly [status:: accepted] [owner:: Riya Patel] (source: chat)' },
  ], { client: 'cli' });
  expect(readFileSync(join(vault, path), 'utf8')).toContain(owned!.text);
  const [decision] = records(brain, parse(readFileSync(join(vault, path), 'utf8')), path).filter((item) => item.kind === 'decision');
  expect(LineRecord.safeParse(decision!.record).error?.issues ?? []).toEqual([]);
  const templates = join(dir, 'templates');
  mkdirSync(templates);
  cpSync(join(repo, 'test/fixtures/product/templates/core.md'), join(templates, 'core.md'));
  const report = (name: 'personal' | 'team') => check(vault, templates, { date: '2026-12-16', all: true, profile: name });
  expect([report('team').counts['decision-owner'], report('personal').counts['decision-owner']]).toEqual([0, undefined]);
  writeFileSync(join(vault, 'projects/shop.md'), [
    '# Shop', '', '## Decisions ##', '', '- Ship in March [status:: accepted] (source: chat)', '- Use one region [status:: superseded] (source: chat)',
    '- Keep the cart [status:: accepted] [owner:: Sam Lee] (source: chat)', '```', '# a comment', '- Not a decision [status:: accepted]', '```',
    '- Price in euros [status::accepted] (source: chat)', '- Ship twice [status:: accepted] [owner:: Sam (source: chat)',
    '1. Ship in order [status:: accepted] (source: chat)', '- Ship later [status:: accepted] (source: chat [owner:: Alex])', '', '## Log', '',
    '- 2026-12-01 Talked [status:: accepted] (source: chat)', '',
  ].join('\n'));
  const owners = (name: 'personal' | 'team') => report(name).findings
    .filter((f) => f.check === 'decision-owner').map((f) => `${f.path} ${f.detail}`);
  expect(owners('team')).toEqual([5, 12, 13, 14, 15].map((n) => `projects/shop.md line ${n}`));
  expect(owners('personal')).toEqual([]);
});

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Addition, append, check, read, recordIssues, records, rewriteNotes, type Schema } from '../../src/core/index.ts';
import { parse } from '../../src/core/note.ts';
import { brain, withSchema } from './shipped.ts';

// A scratch config folder, team vault, bare remote and second clone per test, with a git identity and config of their own.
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
  const [added] = await append(brain, home, read(vault, path), [log], { client: 'cli' });
  return { id: added!.id };
}

test('team batch commits on its branch: the first batch pushes a new review branch with its upstream, a later one merges it first', async () => {
  git(vault, 'switch', '-q', '-c', 'riya-notes');
  const first = await write();
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cli: append ${first.id} to projects/billing.md`);
  expect(git(remote, 'rev-parse', 'riya-notes')).toBe(git(vault, 'rev-parse', 'HEAD'));
  expect(git(vault, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/riya-notes');
  expect(git(remote, 'rev-parse', 'main')).toBe(git(vault, 'rev-parse', 'main'));

  git(other, 'fetch', '-q');
  git(other, 'switch', '-q', 'riya-notes');
  writeFileSync(join(other, 'other.md'), 'their other\n');
  git(other, 'commit', '-q', '-am', 'their other');
  git(other, 'push', '-q');
  await write();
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
  await write();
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

test('decision owner: a decision line takes an owner, and a schema that requires it reports each decision without one', async () => {
  profile('personal');
  const [owned] = await append(brain, home, read(vault, path), [
    { kind: 'decision', text: '- Bill monthly [status:: accepted] [owner:: Riya Patel] (source: chat)' },
  ], { client: 'cli' });
  expect(readFileSync(join(vault, path), 'utf8')).toContain(owned!.text);
  const [decision] = records(brain, parse(readFileSync(join(vault, path), 'utf8')), path).filter((item) => item.kind === 'decision');
  expect(recordIssues(brain, decision!)).toEqual([]);
  const spec = brain.kinds.decision!;
  const owner = { ...brain, kinds: { ...brain.kinds, decision: { ...spec, required: [...spec.required!, 'owner'] } } } as Schema;
  writeFileSync(join(vault, 'projects/shop.md'), [
    '# Shop', '', '## Decisions ##', '', '- Ship in March [status:: accepted] (source: chat)',
    '- Keep the cart [status:: accepted] [owner:: Sam Lee] (source: chat)', '```', '# a comment', '- Not a decision [status:: accepted]', '```',
    '- Ship later [status:: accepted] (source: chat [owner:: Alex])', '', '## Log', '',
    '- 2026-12-01 Talked (source: chat)', '',
  ].join('\n'));
  const owners = (one: Schema) => check(vault, one, { date: '2026-12-16' }).findings
    .filter((f) => f.check === 'record' && f.path === 'projects/shop.md').map((f) => f.detail);
  expect(owners(owner)).toEqual(['line 5: a decision needs the field owner', 'line 11: a decision needs the field owner']);
  expect(owners(brain)).toEqual([]);
});

test('team rewrite refuses another profile, the default branch, no repository, a note of no kind or view, an ignored note, a record section, a block id, a line that ends the section, a blank first line, a missing or mistyped property and a screen hit', async () => {
  withSchema(vault);
  mkdirSync(join(vault, 'research/drafts'), { recursive: true });
  writeFileSync(join(vault, '.gitignore'), 'research/drafts/\n');
  writeFileSync(join(vault, 'research/drafts/d.md'), '# D\n\n## TL;DR\n\nOld.\n');
  const page = '---\nsource: "[[chat]]"\ndate: 2026-12-01\n---\n# Agent\n\n## TL;DR\n\nOld.\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n\n## Refs\n\n- a link ^r1a2b3c\n';
  writeFileSync(join(vault, 'research/agent.md'), page);
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'page');
  git(vault, 'switch', '-q', '-c', 'riya-wiki');
  const at = git(vault, 'rev-parse', 'HEAD');
  const refused = async (write: Record<string, unknown>, error: RegExp) => {
    await expect(rewriteNotes(home, vault, { writes: [{ note: 'research/agent.md', ...write }] }, { client: 'cli' })).rejects.toThrow(error);
    expect([readFileSync(join(vault, 'research/agent.md'), 'utf8'), git(vault, 'rev-parse', 'HEAD')]).toEqual([page, at]);
  };
  await refused({ heading: 'Log', lines: ['x'] }, /## Log is the section of a record kind/);
  await refused({ heading: 'Refs', lines: ['x'] }, /## Refs holds a line with a block id/);
  await refused({ heading: 'TL;DR', lines: ['x ^n1a2b3c'] }, /a new line of ## TL;DR holds a block id/);
  await refused({ heading: 'TL;DR', lines: ['## Next'] }, /would end the section/);
  await refused({ heading: 'TL;DR', lines: ['```js'] }, /would end the section/);
  await refused({ heading: 'TL;DR', lines: ['Summary', '---'] }, /would end the section/);
  await refused({ heading: 'TL;DR', lines: ['^n1a2b3c'] }, /a new line of ## TL;DR holds a block id/);
  await refused({ heading: 'TL;DR', lines: ['', 'x'] }, /the first and last not blank/);
  await refused({ note: 'rules.md', heading: 'No payroll', lines: ['Skip: nothing'] }, /matches no note kind and no view/);
  await refused({ note: 'research/drafts/d.md', heading: 'TL;DR', lines: ['x'] }, /research\/drafts\/d.md: a rewrite edits and keeps lines only in notes git commits/);
  expect(readFileSync(join(vault, 'research/drafts/d.md'), 'utf8')).toBe('# D\n\n## TL;DR\n\nOld.\n');
  await refused({ heading: 'Missing', lines: ['x'] }, /has no ## Missing section/);
  await refused({ property: 'project', value: 'x' }, /has no property project/);
  await refused({ property: 'date', value: 'soon' }, /date takes no such value/);
  await refused({ heading: 'TL;DR', lines: ['From #payroll.'] }, /No payroll/);
  await refused({ note: 'research/none.md', heading: 'TL;DR', lines: ['x'] }, /is missing/);
  git(vault, 'switch', '-q', 'main');
  await refused({ heading: 'TL;DR', lines: ['x'] }, /the default branch of origin/);
  git(vault, 'switch', '-q', 'riya-wiki');
  for (const name of ['personal', 'shared']) {
    profile(name);
    await refused({ heading: 'TL;DR', lines: ['x'] }, new RegExp(`this vault's profile is ${name}`));
  }
  profile('team');
  rmSync(join(vault, '.git'), { recursive: true, force: true });
  await expect(rewriteNotes(home, vault, { writes: [{ note: 'research/agent.md', heading: 'TL;DR', lines: ['x'] }] }, { client: 'cli' }))
    .rejects.toThrow(/the vault has no repository/);
  expect(readFileSync(join(vault, 'research/agent.md'), 'utf8')).toBe(page);
});

test('team rewrite of a note the merge of the review branch changes conflicts and replaces no line nobody read', async () => {
  withSchema(vault);
  mkdirSync(join(vault, 'research'));
  writeFileSync(join(vault, 'research/agent.md'), '# Agent\n\n## TL;DR\n\nOld.\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'page');
  git(vault, 'switch', '-q', '-c', 'riya-wiki');
  git(vault, 'push', '-q', '-u', 'origin', 'riya-wiki');
  git(other, 'fetch', '-q');
  git(other, 'switch', '-q', 'riya-wiki');
  writeFileSync(join(other, 'research/agent.md'), '# Agent\n\n## TL;DR\n\nOld.\nTheirs.\n');
  git(other, 'commit', '-q', '-am', 'theirs');
  git(other, 'push', '-q');
  await expect(rewriteNotes(home, vault, { writes: [{ note: 'research/agent.md', heading: 'TL;DR', lines: ['New.'] }] }, { client: 'cli' }))
    .rejects.toThrow(/research\/agent.md changed after it was read/);
  expect(readFileSync(join(vault, 'research/agent.md'), 'utf8')).toBe('# Agent\n\n## TL;DR\n\nOld.\nTheirs.\n');
});

test('team rewrite takes a fenced --- line and replaces a block scalar with its comment-like lines', async () => {
  withSchema(vault);
  mkdirSync(join(vault, 'research'));
  writeFileSync(join(vault, 'research/agent.md'), '---\nnotes: |\n  a\n  # b\n---\n# Agent\n\n## TL;DR\n\nOld.\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'page');
  git(vault, 'switch', '-q', '-c', 'riya-wiki');
  await rewriteNotes(home, vault, { writes: [
    { note: 'research/agent.md', heading: 'TL;DR', lines: ['```yaml', 'a: 1', '---', '```'] },
    { note: 'research/agent.md', property: 'notes', value: 'x' },
  ] }, { client: 'cli' });
  expect(readFileSync(join(vault, 'research/agent.md'), 'utf8')).toBe('---\nnotes: x\n---\n# Agent\n\n## TL;DR\n\n```yaml\na: 1\n---\n```\n');
});

test('team rewrite remove refuses a keptIn note without the heading or a line, the note itself, a record section, a block id and another profile', async () => {
  withSchema(vault);
  mkdirSync(join(vault, 'research'));
  const page = '# Log\n\n## 2026-11\n\n- shipped\n- calm\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n\n## Refs\n\n- a link ^r1a2b3c\n';
  writeFileSync(join(vault, 'research/log.md'), page);
  writeFileSync(join(vault, 'research/archive.md'), '# Archive\n\n## 2026-11\n\n- shipped\n\n## Refs\n\n- a link ^r1a2b3c\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'log');
  git(vault, 'switch', '-q', '-c', 'riya-wiki');
  const at = git(vault, 'rev-parse', 'HEAD');
  const refused = async (write: Record<string, unknown>, error: RegExp) => {
    await expect(rewriteNotes(home, vault, { writes: [{ note: 'research/log.md', remove: true, keptIn: 'research/archive.md', ...write }] }, { client: 'cli' }))
      .rejects.toThrow(error);
    expect([readFileSync(join(vault, 'research/log.md'), 'utf8'), git(vault, 'rev-parse', 'HEAD')]).toEqual([page, at]);
  };
  await refused({ heading: '2026-11' }, /research\/archive.md holds no ## 2026-11 section with each of its lines in order, so the remove would lose the line - calm/);
  await refused({ heading: 'Missing', keptIn: 'research/log.md' }, /keptIn names another note/);
  await refused({ heading: 'Log' }, /## Log is the section of a record kind/);
  await refused({ heading: 'Refs' }, /## Refs holds a line with a block id/);
  writeFileSync(join(vault, 'research/archive.md'), '# Archive\n\n## 2026-11\n\n- calm\n- shipped\n');
  await refused({ heading: '2026-11' }, /with each of its lines in order, so the remove would lose the line - calm/);
  writeFileSync(join(vault, 'research/archive.md'), '# Archive\n\n## 2026-10\n\n- shipped\n- calm\n');
  await refused({ heading: '2026-11' }, /so the remove would lose the line ## 2026-11/);
  profile('shared');
  await refused({ heading: '2026-11' }, /this vault's profile is shared/);
});

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../core/shipped.ts';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(config: Record<string, unknown>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-session-')));
  scratch.push(dir);
  const vault = join(dir, 'vault');
  const configDir = join(dir, 'config');
  mkdirSync(vault);
  mkdirSync(configDir);
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ vault, ...config }, null, 2));
  const env = { PATH: process.env.PATH, HOME: dir, CVAULT_HOME: configDir };
  const start = () => spawnSync(process.execPath, [cvault, 'session', 'start', '--schema', schemaFile], {
    env, input: JSON.stringify({ folders: [vault] }), encoding: 'utf8',
  });
  const readCfg = () => JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'));
  return { start, readCfg, vault };
}

test('people key: a session start leaves a config with a people key as it is and prints no notice for it', () => {
  const { start, readCfg } = setup({ profile: 'personal', people: 'roles' });
  const run = start();
  expect([run.stderr, run.status]).toEqual(['', 0]);
  expect(run.stdout).not.toContain('roles');
  expect(readCfg()).toEqual(expect.objectContaining({ people: 'roles', profile: 'personal' }));
});

test('schema.json session start: a session start writes a missing schema.json, keeps one that is there and names an invalid one', () => {
  const { start, vault } = setup({});
  const schema = join(vault, 'schema.json');
  expect(readdirSync(vault)).not.toContain('schema.json');
  const first = start();
  expect([first.stderr, first.status]).toEqual(['', 0]);
  expect(first.stdout).toMatch(/^vault: /);
  expect(readFileSync(schema, 'utf8')).toBe(readFileSync(schemaFile, 'utf8'));
  writeFileSync(schema, '{}');
  const second = start();
  expect([second.stdout, second.stderr, second.status]).toEqual([`cvault: ${schema}: type: Invalid input: expected string, received undefined\n`, '', 0]);
  expect(readFileSync(schema, 'utf8')).toBe('{}');
});

test('session start context: prints the vault line, then the root files the schema\'s context names, in order, skipping a missing one', () => {
  const { start, vault } = setup({});
  writeFileSync(join(vault, 'schema.json'), JSON.stringify({ ...JSON.parse(readFileSync(schemaFile, 'utf8')), context: ['rules.md', 'AGENTS.md', 'gone.md'] }));
  writeFileSync(join(vault, 'AGENTS.md'), '# Agents\n\nFile claims under Claims.\n');
  const run = start();
  expect([run.stderr, run.status]).toEqual(['', 0]);
  const rules = readFileSync(join(vault, 'rules.md'), 'utf8').trim();
  expect(run.stdout).toBe(`vault: ${vault} (config ${join(vault, '../config/config.json')}).\n\nFollow these files in all work on the vault and its notes.\n\n${rules}\n\n# Agents\n\nFile claims under Claims.\n`);
});

// A vault in a git repository of its own, with a scratch git identity and config, and `cvault session end` on it.
function repo(config: Record<string, unknown> = {}, schema: Record<string, unknown> = {}) {
  const { vault } = setup(config);
  writeFileSync(join(vault, 'schema.json'), JSON.stringify({ ...JSON.parse(readFileSync(schemaFile, 'utf8')), ...schema }));
  const dir = join(vault, '..');
  writeFileSync(join(dir, 'gitconfig'), '');
  const env = {
    PATH: process.env.PATH, HOME: dir, CVAULT_HOME: join(dir, 'config'), GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const end = (session: Record<string, unknown> = {}) => spawnSync(process.execPath, [cvault, 'session', 'end'], {
    env, input: JSON.stringify({ host: 'claude-code', sessionId: 's1', cwd: vault, ...session }), encoding: 'utf8',
  });
  const commit = () => spawnSync(process.execPath, [cvault, 'session', 'commit'], { env, encoding: 'utf8' });
  for (const name of ['a.md', 'b.md', 'c.md']) writeFileSync(join(vault, name), `# ${name}\n`);
  writeFileSync(join(vault, 'img.png'), 'png');
  git(vault, 'init', '-q', '-b', 'main');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'start');
  // A session commit through a git on PATH that logs each call to <dir>/calls and runs the shell lines `before` first.
  const wrapped = (before = '') => {
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    mkdirSync(join(dir, 'bin'), { recursive: true });
    writeFileSync(join(dir, 'bin', 'git'), `#!/bin/sh\necho "$*" >> '${join(dir, 'calls')}'\n${before}\nexec '${real}' "$@"\n`, { mode: 0o755 });
    return spawnSync(process.execPath, [cvault, 'session', 'commit'], { env: { ...env, PATH: `${join(dir, 'bin')}:${process.env.PATH}` }, encoding: 'utf8' });
  };
  const calls = (name: string) => readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter((call) => call.includes(name));
  const start = () => spawnSync(process.execPath, [cvault, 'session', 'start', '--schema', schemaFile], { env, input: JSON.stringify({ folders: [vault] }), encoding: 'utf8' });
  const check = () => spawnSync(process.execPath, [cvault, 'check'], { env, encoding: 'utf8' });
  return { vault, dir, env, git, end, commit, start, check, wrapped, calls, head: () => git(vault, 'rev-parse', 'HEAD') };
}

test('session edits: session end commits the changed, new and removed notes in one commit and leaves other files and the index as they were', () => {
  const { vault, git, commit } = repo();
  writeFileSync(join(vault, 'a.md'), '# a.md\n\n- [x] ticked\n');
  writeFileSync(join(vault, 'd.md'), '# d\n');
  rmSync(join(vault, 'c.md'));
  writeFileSync(join(vault, 'img.png'), 'png2');
  writeFileSync(join(vault, 'x.txt'), 'staged\n');
  git(vault, 'add', 'x.txt');
  // Raw notes no ignore rule covers stay out, as does a note the user staged in part.
  mkdirSync(join(vault, 'inbox'));
  writeFileSync(join(vault, 'inbox/mail.md'), 'raw\n');
  mkdirSync(join(vault, 'archive/2026-12-01'), { recursive: true });
  writeFileSync(join(vault, 'archive/2026-12-01/old.md'), 'raw\n');
  writeFileSync(join(vault, 'b.md'), '# b.md\n\nstaged\n');
  git(vault, 'add', 'b.md');
  writeFileSync(join(vault, 'b.md'), '# b.md\n\nstaged\n\nand not\n');
  const run = commit();
  expect([run.stdout, run.stderr, run.status]).toEqual(['a.md\nc.md\nd.md\n', '', 0]);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe('cvault: session edits in a.md, c.md, d.md');
  expect(git(vault, 'show', '--name-status', '--format=', 'HEAD')).toBe('M\ta.md\nD\tc.md\nA\td.md');
  // The helper trims the blank a first line may start with.
  expect(git(vault, 'status', '--porcelain=v1', '--untracked-files=all').split('\n')).toEqual([
    'MM b.md', ' M img.png', 'A  x.txt', '?? archive/2026-12-01/old.md', '?? inbox/mail.md',
  ].map((line, i) => (i === 0 ? line.trimStart() : line)));
  expect(git(vault, 'rev-list', '--count', 'HEAD')).toBe('2');
});

test('no commit: session end commits nothing without a change, a repository, on a merge, on a detached HEAD or off a team review branch', () => {
  const clean = repo();
  const start = clean.head();
  expect(clean.commit().status).toBe(0);
  expect(clean.head()).toBe(start);

  const { vault: bare } = setup({});
  writeFileSync(join(bare, 'a.md'), '# a\n');
  const run = spawnSync(process.execPath, [cvault, 'session', 'end'], {
    env: { PATH: process.env.PATH, HOME: join(bare, '..'), CVAULT_HOME: join(bare, '../config') },
    input: JSON.stringify({ host: 'claude-code', sessionId: 's1', cwd: bare }), encoding: 'utf8',
  });
  expect([run.stderr, run.status]).toEqual(['', 0]);
  expect(readdirSync(bare)).not.toContain('.git');

  const schemaless = repo();
  rmSync(join(schemaless.vault, 'schema.json'));
  writeFileSync(join(schemaless.vault, 'a.md'), '# a.md\n\nedit\n');
  const plain = schemaless.head();
  expect([schemaless.commit().stderr, schemaless.commit().status, schemaless.head()]).toEqual(['', 0, plain]);

  const merging = repo();
  writeFileSync(join(merging.vault, 'a.md'), '# a.md\n\nedit\n');
  writeFileSync(join(merging.vault, '.git', 'MERGE_HEAD'), `${merging.head()}\n`);
  const before = merging.head();
  expect(merging.commit().status).toBe(0);
  expect(merging.head()).toBe(before);

  const detached = repo();
  detached.git(detached.vault, 'checkout', '-q', '--detach');
  writeFileSync(join(detached.vault, 'a.md'), '# a.md\n\nedit\n');
  const at = detached.head();
  expect(detached.commit().status).toBe(0);
  expect(detached.head()).toBe(at);

  const team = repo({ profile: 'team' });
  const remote = join(team.dir, 'remote.git');
  team.git(team.dir, 'init', '-q', '--bare', '-b', 'main', remote);
  team.git(team.vault, 'remote', 'add', 'origin', remote);
  team.git(team.vault, 'push', '-q', '-u', 'origin', 'main');
  team.git(team.vault, 'remote', 'set-head', 'origin', 'main');
  writeFileSync(join(team.vault, 'a.md'), '# a.md\n\nedit\n');
  const main = team.head();
  expect([team.commit().stderr, team.head()]).toEqual(['', main]);
  team.git(team.vault, 'switch', '-q', '--no-track', '-c', 'review');
  expect(team.commit().status).toBe(0);
  expect(team.git(team.vault, 'log', '-1', '--format=%s')).toBe('cvault: session edits in a.md');
  // Nothing is pushed: the remote holds no review branch and main as it was.
  expect(team.git(remote, 'branch', '--format=%(refname:short)')).toBe('main');
  expect(team.git(remote, 'rev-parse', 'main')).toBe(main);
  // The default branch as last recorded, with no call to the remote, whose HEAD now names the review branch.
  team.git(remote, 'branch', 'review', 'main');
  team.git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/review');
  writeFileSync(join(team.vault, 'b.md'), '# b.md\n\nedit\n');
  expect(team.commit().status).toBe(0);
  expect(team.git(team.vault, 'log', '-1', '--format=%s')).toBe('cvault: session edits in b.md');
  // A push URL apart from the fetch URL: the record names the fetched repository's default, not the pushed one's.
  team.git(team.vault, 'config', 'remote.origin.pushurl', join(team.dir, 'pushed.git'));
  writeFileSync(join(team.vault, 'c.md'), '# c.md\n\nedit\n');
  const reviewed = team.head();
  expect([team.commit().status, team.head()]).toEqual([0, reviewed]);
});


test('no commit of person notes or past the lock: a vault that keeps no personal data keeps its person notes out, and a held lock fails the commit and leaves the edits', () => {
  const { vault, dir, git, commit, head } = repo({}, { noPersonalData: true });
  mkdirSync(join(vault, 'people'));
  writeFileSync(join(vault, 'people/jane.md'), '# Jane\n');
  // Obsidian's trash, where a person note goes when the user deletes it.
  mkdirSync(join(vault, '.trash'));
  writeFileSync(join(vault, '.trash/joe.md'), '# Joe\n');
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nedit\n');
  expect(commit().status).toBe(0);
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.md');
  writeFileSync(join(vault, 'b.md'), '# b.md\n\nedit\n');
  writeFileSync(join(dir, 'config/vault.lock'), JSON.stringify({ pid: 1, host: 'elsewhere' }));
  const at = head();
  const held = commit();
  expect([held.status, held.stderr, head()]).toEqual([2, expect.stringContaining('the vault lock'), at]);
});

test('session edits of many notes: one end commits 200 and names 20 in its subject, the next end the rest', () => {
  const { vault, git, commit } = repo();
  const names = Array.from({ length: 205 }, (_, i) => `n${String(i).padStart(3, '0')}.md`);
  for (const name of names) writeFileSync(join(vault, name), `# ${name}\n`);
  expect(commit().status).toBe(0);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cvault: session edits in ${names.slice(0, 20).join(', ')} and 180 more`);
  expect(commit().status).toBe(0);
  expect(git(vault, 'log', '-1', '--format=%s')).toBe(`cvault: session edits in ${names.slice(200).join(', ')}`);
  // Notes git may not hold, such as ones others cannot read, crowd out none.
  mkdirSync(join(vault, 'a-private'));
  for (const name of names) writeFileSync(join(vault, 'a-private', name), 'mine\n', { mode: 0o600 });
  writeFileSync(join(vault, 'z.md'), '# z\n');
  expect(commit().status).toBe(0);
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD')).toBe('z.md');
});
test('session edits of many left-out or refused notes: one end reads their ignore rules and HEAD texts in one git call each, so they never hold the lock long', () => {
  const { vault, git, wrapped, calls } = repo();
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  mkdirSync(join(vault, 'r'));
  for (let i = 0; i < 30; i++) writeFileSync(join(vault, 'r', `n${i}.md`), '# n\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'notes');
  for (let i = 0; i < 30; i++) writeFileSync(join(vault, 'r', `n${i}.md`), '# n\n\n#payroll\n');
  mkdirSync(join(vault, 'p'));
  for (let i = 0; i < 30; i++) writeFileSync(join(vault, 'p', `n${i}.md`), 'mine\n', { mode: 0o600 });
  writeFileSync(join(vault, 'z.md'), '# z\n');
  expect(wrapped()).toMatchObject({ stdout: 'z.md\n', status: 0 });
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD')).toBe('z.md');
  expect([calls('check-ignore'), calls('cat-file')].map((found) => found.length)).toEqual([1, 1]);
});

test('session edits as read: an edit that lands after the screen read the note stays out of the commit and in the note', () => {
  const { vault, dir, git, wrapped } = repo();
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nscreened\n');
  const late = `[ -e '${join(dir, 'once')}' ] || { touch '${join(dir, 'once')}'; echo late >> '${join(vault, 'a.md')}'; }`;
  expect(wrapped(`case "$*" in *hash-object*|*" add "*) ${late} ;; esac`)).toMatchObject({ stdout: 'a.md\n', status: 0 });
  expect(git(vault, 'show', 'HEAD:a.md')).toBe('# a.md\n\nscreened');
  expect(readFileSync(join(vault, 'a.md'), 'utf8')).toBe('# a.md\n\nscreened\nlate\n');
});

test('session edits through a clean filter on a git before 2.42: the commit holds what git add would store', () => {
  const { vault, git, wrapped } = repo();
  git(vault, 'config', 'filter.rot.clean', 'tr a-z n-za-m');
  git(vault, 'config', 'filter.rot.smudge', 'tr a-z n-za-m');
  mkdirSync(join(vault, 'secret'));
  writeFileSync(join(vault, '.gitattributes'), 'secret/** filter=rot\n');
  writeFileSync(join(vault, 'secret/s.md'), '# plan\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'secret');
  writeFileSync(join(vault, 'secret/s.md'), '# plan\n\nnew\n');
  // git before 2.42 refuses cat-file -Z.
  expect(wrapped('case " $* " in *" -Z "*) exit 129 ;; esac')).toMatchObject({ stdout: 'secret/s.md\n', status: 0 });
  expect(git(vault, 'cat-file', '-p', 'HEAD:secret/s.md')).toBe('# cyna\n\narj');
  expect(git(vault, 'status', '--porcelain')).toBe('');
});

test('session edits through a smudge filter: a line HEAD holds counts as held, as the note shows it', () => {
  const { vault, git, commit } = repo();
  git(vault, 'config', 'filter.rot.clean', 'tr a-z n-za-m');
  git(vault, 'config', 'filter.rot.smudge', 'tr a-z n-za-m');
  mkdirSync(join(vault, 'secret'));
  writeFileSync(join(vault, '.gitattributes'), 'secret/** filter=rot\n');
  writeFileSync(join(vault, 'secret/s.md'), '# plan\n\n#payroll call\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'secret');
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  git(vault, 'add', 'rules.md');
  git(vault, 'commit', '-q', '-m', 'rules');
  writeFileSync(join(vault, 'secret/s.md'), '# plan\n\n#payroll call\n\nnew\n');
  expect(commit()).toMatchObject({ stdout: 'secret/s.md\n', stderr: '', status: 0 });
});

test('session edits in odd places: a staged removal, a colon name, a file where a folder was, a folder where a file was, a mode and a hook', () => {
  const { vault, git, commit } = repo();
  mkdirSync(join(vault, 'f/sub'), { recursive: true });
  writeFileSync(join(vault, 'f/sub/g.md'), '# g\n');
  writeFileSync(join(vault, 'x.txt'), 'x\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'more');
  // The user untracks b.md and keeps the file: its index differs from HEAD and the working tree.
  git(vault, 'rm', '-q', '--cached', 'b.md');
  // A name git would read as pathspec magic.
  writeFileSync(join(vault, ':(exclude)x.md'), '# x\n');
  // A folder that became a file: its note is a removal.
  rmSync(join(vault, 'f'), { recursive: true });
  writeFileSync(join(vault, 'f'), 'now a file\n');
  // A file that became a folder: its note would remove x.txt from the commit and the index.
  rmSync(join(vault, 'x.txt'));
  mkdirSync(join(vault, 'x.txt'));
  writeFileSync(join(vault, 'x.txt/n.md'), '# n\n');
  // Executable by group and others only: git stores 100644.
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nedit\n');
  chmodSync(join(vault, 'a.md'), 0o645);
  writeFileSync(join(vault, '.git/hooks/reference-transaction'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  expect(commit()).toMatchObject({ stdout: ':(exclude)x.md\na.md\nf/sub/g.md\n', stderr: '', status: 0 });
  expect(git(vault, 'ls-tree', 'HEAD', 'a.md').split(' ')[0]).toBe('100644');
  expect([git(vault, 'ls-tree', '--name-only', 'HEAD', 'x.txt'), git(vault, 'ls-files', 'x.txt')]).toEqual(['x.txt', 'x.txt']);
  expect(git(vault, 'status', '--porcelain=v1', '--', 'b.md')).toBe('D  b.md\n?? b.md');
});

test('session edits on a failed ref update: the index is as it was, an intent-to-add entry as one', () => {
  const { vault, git, wrapped, head } = repo();
  writeFileSync(join(vault, 'd.md'), '# d\n');
  git(vault, 'add', '-N', 'd.md');
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nedit\n');
  const before = head();
  expect(wrapped('case "$*" in *update-ref*) exit 1 ;; esac').status).toBe(2);
  expect(head()).toBe(before);
  // The helper trims the blank the first line starts with.
  expect(git(vault, 'status', '--porcelain=v1', '--', 'a.md', 'd.md')).toBe('M a.md\n A d.md');
});

test('session edits on a switched branch: a switch after the screen commits on no branch', () => {
  const { vault, git, wrapped, head } = repo();
  git(vault, 'branch', 'other');
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nedit\n');
  const before = head();
  expect(wrapped(`case "$*" in *commit-tree*) git -C '${vault}' symbolic-ref HEAD refs/heads/other ;; esac`).status).toBe(2);
  expect([git(vault, 'rev-parse', 'main'), git(vault, 'rev-parse', 'other')]).toEqual([before, before]);
  expect(git(vault, 'status', '--porcelain=v1', '--', 'a.md')).toBe('M a.md');
});

test('session commit of an ended session: it commits nothing when the config names another vault than the end wrote to', () => {
  const { vault, dir, env, head } = repo();
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nedit\n');
  const before = head();
  const run = spawnSync(process.execPath, [cvault, 'session', 'commit'], { env: { ...env, CVAULT_ENDED_VAULT: join(dir, 'other') }, encoding: 'utf8' });
  expect([run.status, run.stderr.includes(`the session ended in the vault ${join(dir, 'other')}, and the config now names ${vault}`), head()]).toEqual([2, true, before]);
});

test('session edits of links, rules and renames: rules.md takes its new rule, a link stays out, a rename names both paths', () => {
  const { vault, dir, git, commit } = repo();
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  expect(commit()).toMatchObject({ stdout: 'rules.md\n', stderr: '', status: 0 });
  mkdirSync(join(vault, 'projects'));
  writeFileSync(join(vault, 'projects/p.md'), '# p\n');
  git(vault, 'add', 'projects/p.md');
  git(vault, 'commit', '-q', '-m', 'projects');
  renameSync(join(vault, 'projects'), join(dir, 'projects'));
  symlinkSync(join(dir, 'projects'), join(vault, 'projects'));
  writeFileSync(join(dir, 'outside.md'), '# outside\n');
  symlinkSync(join(dir, 'outside.md'), join(vault, 'link.md'));
  git(vault, 'mv', 'a.md', 'z.md');
  expect(commit()).toMatchObject({ stdout: 'a.md\nz.md\n', status: 0 });
  expect(git(vault, 'log', '-1', '--format=%s')).toBe('cvault: session edits in a.md, z.md');
  expect(git(vault, 'status', '--porcelain', '--', 'a.md', 'z.md')).toBe('');
});
test('later end: session end writes one pointer per session and leaves the commit to a detached cvault session commit, at every end', () => {
  const { vault, git, end } = repo();
  // The detached commit lands after the end returns.
  const landed = (subject: string) => {
    for (const stop = Date.now() + 15_000; git(vault, 'log', '-1', '--format=%s') !== subject;) {
      if (Date.now() > stop) throw new Error(`no commit ${subject}`);
      spawnSync('sleep', ['0.05']);
    }
  };
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nfirst\n');
  expect(end({ once: true })).toMatchObject({ stdout: '', stderr: '', status: 0 });
  landed('cvault: session edits in a.md');
  writeFileSync(join(vault, 'b.md'), '# b.md\n\nsecond\n');
  expect(end({ once: true }).status).toBe(0);
  landed('cvault: session edits in b.md');
  expect(readdirSync(join(vault, 'inbox'))).toHaveLength(1);
});

test('session edits screened: a note whose new lines break a rule stays uncommitted and is named on stderr, the rest are committed', () => {
  const { vault, git, commit } = repo();
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  git(vault, 'add', 'rules.md');
  git(vault, 'commit', '-q', '-m', 'rules');
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nFrom #payroll today\n');
  writeFileSync(join(vault, 'b.md'), '# b.md\n\nfine\n');
  writeFileSync(join(vault, 'c.md'), `# c.md\n\ntoken ghp_${'Zq7Xw3Kp9Rt2Vm5Ny8Lb4Hc6Jd1Fg0SaE'.repeat(2).slice(0, 36)}\n`);
  const run = commit();
  expect([run.stdout, run.stderr, run.status]).toEqual(['b.md\n',
    'cvault: a.md stays uncommitted: refused by the rule "No payroll" in rules.md\ncvault: c.md stays uncommitted: refused: a line holds a likely GitHub token\n', 0]);
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD')).toBe('b.md');
});

test('held back: session start and cvault check name a note the session commit holds back for a rule, never its line, and a clean vault names none', () => {
  const { vault, git, start, check } = repo();
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'rules');
  expect([start().stdout, check().stdout].join('')).not.toContain('held back');
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nPay #payroll\n');
  expect(start().stdout).toContain('\nheld back, uncommitted for a rule: a.md (No payroll). Tell the user; a fixed line goes into the next session commit.\n');
  const checked = check();
  expect([checked.stdout.split('\n').filter((line) => line.includes('held back')), checked.status]).toEqual([['held back: a.md (No payroll)'], 1]);
  expect(checked.stdout).not.toContain('Pay #payroll');
});

test('held back not checked: a broken repository costs session start and cvault check none of their other output', () => {
  const { vault, start, check } = repo();
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nnew\n');
  writeFileSync(join(vault, '.git', 'index'), 'broken');
  const started = start().stdout;
  expect(started).toContain(`vault: ${vault} (config `);
  expect(started).toMatch(/\nheld-back notes not checked: git status failed in /);
  const checked = check().stdout;
  expect(checked).toMatch(/notes? checked, \d+ findings?\./);
  expect(checked).toMatch(/^held back: not checked: git status failed in /m);
});

test('held back with sessions off: cvault check names no note, as no session end commits one', () => {
  const { vault, git, check } = repo({ sessions: 'off' });
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  git(vault, 'add', '.');
  git(vault, 'commit', '-q', '-m', 'rules');
  writeFileSync(join(vault, 'a.md'), '# a.md\n\nPay #payroll\n');
  expect(check().stdout).not.toContain('held back');
});

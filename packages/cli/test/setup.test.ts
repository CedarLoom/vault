import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));

// A scratch HOME per test that holds the config folder, the vault and a templates folder: no test reaches the real ones.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sb-setup-')));
  scratch.push(home);
  const templates = join(home, 'plugin/templates');
  mkdirSync(templates, { recursive: true });
  writeFileSync(join(templates, 'core.md'), '# Core\n');
  writeFileSync(join(templates, 'focus.md'), '---\nid: focus\ntitle: Focus\nsummary: The Focus pack.\nsetup: off\n---\n');
  writeFileSync(join(templates, 'where.md'), '---\nid: where\ntitle: Where\nsummary: The Where pack.\nsetup: on\n---\n');
  // A git identity of the test's own, and no system config: init's repository is the same on every machine.
  const identity = { GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [sb, ...args], { env: { PATH: process.env.PATH ?? '', HOME: home, ...identity, ...env }, encoding: 'utf8' });
  const file = join(home, '.config/second-brain/config.json');
  const config = () => JSON.parse(readFileSync(file, 'utf8'));
  return { home, templates, run, file, config };
}

test('setup commands: init, ensure and templates create the vault and switch the config, keeping the other keys', () => {
  const { home, templates, run, file, config } = setup();
  const vault = join(home, 'brain');
  expect(run(['ensure']).stderr).toBe(`sb ensure: no config at ${file}; run: sb init --vault <path>\n`);

  const init = run(['init', '--vault', '~/brain']);
  expect(init.stderr).toMatch(/^git: started the repository at [0-9a-f]{40}\n$/);
  expect([init.status, init.stdout]).toEqual([0, `${vault}\n`]);
  expect(config()).toEqual({ vault, profile: 'personal', thresholds: {}, templates: [] });
  expect(readdirSync(vault).sort()).toEqual(['.git', 'archive', 'daily', 'goals.md', 'inbox', 'people', 'projects', 'research', 'rules.md']);
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe('# Goals\n\nWhat you want to achieve at work, and who should see it.\n');

  // ensure recreates what is missing and keeps the user's files; init again with the same vault changes nothing.
  writeFileSync(join(vault, 'goals.md'), 'mine\n');
  rmSync(join(vault, 'inbox'), { recursive: true });
  expect([run(['ensure']).status, run(['ensure']).stdout]).toEqual([0, `${vault}\n`]);
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe('mine\n');
  expect(existsSync(join(vault, 'inbox'))).toBe(true);
  expect(run(['init', '--vault', vault]).status).toBe(0);
  expect(config()).toEqual({ vault, profile: 'personal', thresholds: {}, templates: [] });

  writeFileSync(file, JSON.stringify({ ...config(), thresholds: { inboxDays: 3 } }));

  // templates: lists the packs of the folder, adds and removes one, refuses what the folder or the config does not allow.
  const packs = (...args: string[]) => run(['templates', '--dir', templates, ...args]);
  expect(packs().stdout).toBe('focus\tFocus\toff\tThe Focus pack.\nwhere\tWhere\toff\tThe Where pack.\n');
  expect(packs('add', 'focus').stdout).toBe('focus\n');
  expect(packs('add', 'where').stdout).toBe('focus\nwhere\n');
  expect(packs().stdout).toBe('focus\tFocus\ton\tThe Focus pack.\nwhere\tWhere\ton\tThe Where pack.\n');
  for (const [args, error] of [
    [['add', 'focus'], 'template "focus" is already on'],
    [['add', 'core'], `template "core" has no pack file in ${templates}`],
    [['add', '../templates/focus'], 'template "../templates/focus" has no pack file'],
  ]) {
    const result = packs(...args);
    expect(result.status, args.join(' ')).toBe(2);
    expect(result.stderr).toContain(error);
  }
  const gone = run(['templates', 'remove', 'gone']);
  expect([gone.status, gone.stderr]).toEqual([2, 'sb templates: template "gone" is not on\n']);
  expect(run(['templates', 'remove', 'focus']).stdout).toBe('where\n');
  expect(config()).toEqual({ vault, profile: 'personal', thresholds: { inboxDays: 3 }, templates: ['where'] });

  // The where pack needs session pointers.
  writeFileSync(file, JSON.stringify({ ...config(), templates: [], sessions: 'off' }));
  const before = readFileSync(file, 'utf8');
  expect(packs('add', 'where').stderr).toBe(`sb templates: template "where" needs session pointers, and sessions is "off" in ${file}\n`);
  expect(readFileSync(file, 'utf8')).toBe(before);

  // A bad call prints the usage and changes nothing.
  for (const args of [['init'], ['init', '--vault', '~/brain', '--offline'], ['ensure', '--online'], ['templates'], ['templates', '--dir', templates, 'add'], ['templates', '--dir', templates, 'remove', 'focus'], ['templates', 'remove']]) {
    const result = run(args);
    expect(result.status, args.join(' ')).toBe(2);
    expect(result.stderr, args.join(' ')).toMatch(/^usage: sb /);
  }
  expect(readFileSync(file, 'utf8')).toBe(before);

  // An old config's crm goes without a pack file, and its consent key stays as sb reads it no more.
  writeFileSync(file, JSON.stringify({ vault, templates: ['crm', 'where'], consent: { crm: '2026-01-02' } }));
  expect(run(['templates', 'remove', 'crm']).stdout).toBe('where\n');
  expect(config()).toEqual({ vault, templates: ['where'], consent: { crm: '2026-01-02' } });
});

test('on macOS sb init prints the privacy warning and sets up the vault', { skip: process.platform !== 'darwin' }, () => {
  const { home, run, config } = setup();
  const vault = join(home, 'Documents/brain');
  const init = run(['init', '--vault', '~/Documents/brain']);
  expect(init.stderr).toMatch(new RegExp('^git: started the repository at [0-9a-f]{40}\n' +
    'the vault is under ~/Documents: macOS privacy protection blocks scheduled jobs there, so a scheduled daily run could not read or write it\n$'));
  expect([init.status, init.stdout]).toEqual([0, `${vault}\n`]);
  expect(config()).toEqual({ vault, profile: 'personal', thresholds: {}, templates: [] });
  expect(readdirSync(vault).sort()).toEqual(['.git', 'archive', 'daily', 'goals.md', 'inbox', 'people', 'projects', 'research', 'rules.md']);
});

test('init takes no second vault and leaves no config behind a vault it cannot create; a bad config stops ensure', () => {
  const { home, run, file } = setup();
  const other = join(home, 'private-config');
  expect(run(['init', '--vault', '~/work']).status).toBe(0);
  expect(run(['init', '--vault', '~/private'], { SECOND_BRAIN_HOME: other }).status).toBe(0);
  expect(run(['ensure'], { SECOND_BRAIN_HOME: other }).stdout).toBe(`${join(home, 'private')}\n`);
  const second = run(['init', '--vault', '~/private']);
  expect(second.status).toBe(2);
  expect(second.stderr).toBe(`sb init: ${file} already names the vault ${join(home, 'work')}; set SECOND_BRAIN_HOME to another folder for a second brain\n`);
  expect(existsSync(join(home, 'private/inbox'))).toBe(true);

  const fresh = join(home, 'fresh-config');
  expect(run(['init', '--vault', 'brain'], { SECOND_BRAIN_HOME: fresh }).stderr).toBe('sb init: the vault path must be absolute or start with ~/: brain\n');
  for (const vault of ['~', '~/', '/']) expect(run(['init', '--vault', vault], { SECOND_BRAIN_HOME: fresh }).stderr, vault).toMatch(/a folder of its own/);
  expect(run(['init', '--vault', '~/brain'], { SECOND_BRAIN_HOME: 'conf' }).stderr).toBe('sb init: SECOND_BRAIN_HOME must be an absolute path: conf\n');
  mkdirSync(join(home, 'locked'));
  chmodSync(join(home, 'locked'), 0o500);
  try {
    expect(run(['init', '--vault', '~/locked/brain'], { SECOND_BRAIN_HOME: fresh }).status).toBe(2);
  } finally {
    chmodSync(join(home, 'locked'), 0o700);
  }
  expect(existsSync(fresh)).toBe(false);

  for (const [key, value] of [['thresholds', { days: -1 }]] as const) {
    writeFileSync(join(other, 'config.json'), JSON.stringify({ vault: '~/private', [key]: value }));
    const result = run(['ensure'], { SECOND_BRAIN_HOME: other });
    expect(result.status, key).toBe(2);
    expect(result.stderr, key).toContain(`sb ensure: ${join(other, 'config.json')}: ${key}`);
  }
});

test('init --profile: a new config takes it; a rerun changes only the profile, and creates no vault that is missing', () => {
  const { home, run, file, config } = setup();
  const vault = join(home, 'brain');
  const usage = 'usage: sb init --vault <path> [--git] [--profile personal|shared|team]\n';
  const team = run(['init', '--vault', '~/team', '--profile', 'team'], { SECOND_BRAIN_HOME: join(home, 'team-config') });
  expect([team.status, team.stdout]).toEqual([0, `${join(home, 'team')}\n`]);
  expect(JSON.parse(readFileSync(join(home, 'team-config/config.json'), 'utf8'))).toEqual({ vault: join(home, 'team'), profile: 'team', thresholds: {}, templates: [] });
  for (const args of [['--profile', 'x'], ['--profile', 'shared', '--profile', 'team'], ['--vault', '~/other']]) {
    const refused = run(['init', '--vault', '~/brain', ...args]);
    expect([refused.status, refused.stderr], args.join(' ')).toEqual([2, usage]);
  }
  expect(existsSync(vault) || existsSync(join(home, 'other')) || existsSync(file)).toBe(false);

  expect(run(['init', '--vault', '~/brain']).status).toBe(0);
  writeFileSync(file, JSON.stringify({ ...config(), thresholds: { inboxDays: 3 }, sessions: 'off', mine: { kept: true } }));
  expect(run(['init', '--vault', '~/brain', '--profile', 'team']).status).toBe(0);
  expect(config()).toEqual({ vault, profile: 'team', thresholds: { inboxDays: 3 }, templates: [], sessions: 'off', mine: { kept: true } });
  expect(run(['init', '--vault', '~/brain']).status).toBe(0);
  expect(config().profile).toBe('team');

  // The vault folder moved away: a profile change refuses, as sb ensure does, and writes nothing.
  const before = readFileSync(file, 'utf8');
  renameSync(vault, join(home, 'moved'));
  const moved = run(['init', '--vault', '~/brain', '--profile', 'shared']);
  expect([moved.status, moved.stdout, moved.stderr]).toEqual([2, '', `sb init: the vault folder ${vault} is missing: it may be moved or on a drive that is not mounted. Fix the path in ${file}, or run sb init with it to create an empty vault there\n`]);
  expect(existsSync(vault)).toBe(false);
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('templates keeps a symlinked config a symlink, with its mode', () => {
  const { home, templates, run, file } = setup();
  mkdirSync(join(home, 'brain'));
  mkdirSync(join(home, 'dotfiles'));
  writeFileSync(join(home, 'dotfiles/config.json'), JSON.stringify({ vault: '~/brain' }), { mode: 0o600 });
  mkdirSync(join(home, '.config/second-brain'), { recursive: true });
  symlinkSync(join(home, 'dotfiles/config.json'), file);
  expect(run(['templates', '--dir', templates, 'add', 'focus']).status).toBe(0);
  expect(lstatSync(file).isSymbolicLink()).toBe(true);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(join(home, 'dotfiles/config.json'), 'utf8'))).toEqual({ vault: '~/brain', templates: ['focus'] });
  expect(readdirSync(join(home, '.config/second-brain'))).toEqual(['config.json']);
});

test('templates add checks and keeps a config change made while it runs', async () => {
  const { home, templates, run, file, config } = setup();
  expect(run(['init', '--vault', '~/brain']).status).toBe(0);
  const vault = join(home, 'brain');
  // A pack file that is a FIFO holds the run after it read the config and before it writes it, until the test writes the pack.
  const fifo = join(templates, 'zz.md');
  expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
  const held = async (change: Record<string, unknown>) => {
    writeFileSync(file, JSON.stringify({ vault, thresholds: {}, templates: [] }));
    const child = spawn(process.execPath, [sb, 'templates', '--dir', templates, 'add', 'where'], { env: { PATH: process.env.PATH, HOME: home } });
    const out = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { out.stdout += chunk; });
    child.stderr.on('data', (chunk) => { out.stderr += chunk; });
    const closed = new Promise((resolve) => child.on('close', resolve));
    // A run that ends before it opens the pack fails the test with its output, not a timeout.
    const pack = await Promise.race([open(fifo, 'w'), closed.then((status) => { throw new Error(`sb exited ${status} before it read the packs: ${out.stderr}`); })]);
    writeFileSync(file, JSON.stringify({ ...config(), ...change }));
    await pack.writeFile('---\nid: zz\n---\n');
    await pack.close();
    return [await closed, out.stderr, out.stdout];
  };
  expect(await held({ templates: ['focus'] })).toEqual([0, '', 'focus\nwhere\n']);
  expect(config()).toEqual({ vault, thresholds: {}, templates: ['focus', 'where'] });
  expect(await held({ sessions: 'off' })).toEqual([2, `sb templates: template "where" needs session pointers, and sessions is "off" in ${file}\n`, '']);
  expect(await held({ templates: 'focus' })).toEqual([2, `sb templates: ${file}: templates: Invalid input: expected array, received string\n`, '']);
  expect(config()).toEqual({ vault, thresholds: {}, templates: 'focus' });
});

test('init starts git: a first commit of the vault\'s notes, or why none, and the config either way', () => {
  const { home, run, config } = setup();
  const scratchGit = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, env: scratchGit, encoding: 'utf8' }).stdout.trim();
  const vault = join(home, 'brain');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  writeFileSync(join(vault, 'projects/billing.md'), '# Billing\n');
  writeFileSync(join(vault, 'projects/bad.md'), Buffer.from([0xff, 0x0a]));
  const started = run(['init', '--vault', vault]);
  expect([started.status, started.stdout]).toEqual([0, `${vault}\n`]);
  expect(started.stderr).toMatch(/^git: started the repository at [0-9a-f]{40}, without the notes it could not read: projects\/bad\.md \(.+\)\n$/);
  expect(git(vault, 'log', '--format=%s')).toBe('sb: start the repository with 3 notes');
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(['goals.md', 'projects/billing.md', 'rules.md']);
  expect(run(['init', '--vault', vault]).stderr).toBe('git: the vault keeps its repository\n');

  // No identity: no repository, the reason, and the config all the same.
  const other = setup();
  writeFileSync(join(other.home, '.gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  const none = { GIT_AUTHOR_NAME: '', GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_NAME: '', GIT_COMMITTER_EMAIL: '' };
  const bare = other.run(['init', '--vault', '~/brain'], none);
  expect([bare.status, bare.stderr]).toEqual([0, 'git: no identity, set user.name and user.email; the vault gets no commits until it has a repository\n']);
  expect(existsSync(join(other.home, 'brain/.git'))).toBe(false);
  expect(other.config().vault).toBe(join(other.home, 'brain'));

  // Inside another repository: none, unless --git says yes.
  const third = setup();
  spawnSync('git', ['init', '-q'], { cwd: third.home, env: { PATH: process.env.PATH ?? '', HOME: third.home, GIT_CONFIG_NOSYSTEM: '1' } });
  const inside = third.run(['init', '--vault', '~/brain']);
  expect(inside.stderr).toBe(`git: inside the repository ${third.home}; the vault gets no commits until it has a repository (sb init --git)\n`);
  expect(existsSync(join(third.home, 'brain/.git'))).toBe(false);
  expect(third.run(['init', '--vault', '~/brain', '--git']).stderr).toMatch(/^git: started the repository at [0-9a-f]{40}\n$/);
  expect(config().vault).toBe(vault);
});

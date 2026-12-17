import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../core/shipped.ts';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));

// A scratch HOME per test that holds the config folder and the vault: no test reaches the real ones.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-setup-')));
  scratch.push(home);
  // A git identity of the test's own, and no system config: init's repository is the same on every machine.
  const identity = { GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [cvault, ...args], { env: { PATH: process.env.PATH ?? '', HOME: home, ...identity, ...env }, encoding: 'utf8' });
  const file = join(home, '.config/cvault/config.json');
  const config = () => JSON.parse(readFileSync(file, 'utf8'));
  return { home, run, file, config };
}

test('setup commands: init and ensure create the vault and keep other config keys; removed templates command exits 1', () => {
  const { home, run, file, config } = setup();
  const vault = join(home, 'brain');
  expect(run(['ensure']).stderr).toBe(`cvault ensure: no config at ${file}; run: cvault init --vault <path>\n`);

  const init = run(['init', '--schema', schemaFile, '--vault', '~/brain']);
  expect(init.stderr).toMatch(/^git: started the repository at [0-9a-f]{40}\n$/);
  expect([init.status, init.stdout]).toEqual([0, `${vault}\n`]);
  expect(config()).toEqual({ vault, profile: 'personal' });
  expect(readdirSync(vault).sort()).toEqual(['.git', '.gitignore', 'archive', 'daily', 'goals.md', 'inbox', 'people', 'projects', 'research', 'rules.md', 'schema.json']);
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe('# Goals\n\nWhat you want to achieve at work, and who should see it.\n');

  // ensure recreates what is missing and keeps the user's files; init again with the same vault changes nothing.
  writeFileSync(join(vault, 'goals.md'), 'mine\n');
  rmSync(join(vault, 'inbox'), { recursive: true });
  expect([run(['ensure']).status, run(['ensure']).stdout]).toEqual([0, `${vault}\n`]);
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe('mine\n');
  expect(existsSync(join(vault, 'inbox'))).toBe(true);
  expect(run(['init', '--schema', schemaFile, '--vault', vault]).status).toBe(0);
  expect(config()).toEqual({ vault, profile: 'personal' });

  // The removed templates subcommand no longer exists.
  expect(run(['templates']).status).toBe(1);

  const before = readFileSync(file, 'utf8');

  // A bad call prints the usage and changes nothing.
  for (const args of [['init'], ['init', '--schema', schemaFile, '--vault', '~/brain', '--offline'], ['ensure', '--online']]) {
    const result = run(args);
    expect(result.status, args.join(' ')).toBe(2);
    expect(result.stderr, args.join(' ')).toMatch(/^usage: cvault /);
  }
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('schema folders: init creates the folders and root files the schema names, and keeps an existing root file byte for byte', () => {
  const { home, run } = setup();
  const vault = join(home, 'wiki');
  mkdirSync(vault);
  writeFileSync(join(vault, 'index.md'), 'mine\r\n');
  const schema = join(home, 'schema.json');
  writeFileSync(schema, JSON.stringify({ type: 'test', version: 2, kinds: {}, views: {}, folders: { topics: {} }, files: { 'index.md': '# Index\n', 'log.md': '# Log\n' } }));
  expect(run(['init', '--schema', schema, '--vault', vault]).status).toBe(0);
  expect(readdirSync(vault).sort()).toEqual(['.git', '.gitignore', 'index.md', 'log.md', 'schema.json', 'topics']);
  expect([readFileSync(join(vault, 'index.md'), 'utf8'), readFileSync(join(vault, 'log.md'), 'utf8')]).toEqual(['mine\r\n', '# Log\n']);
});

test('CVAULT_HOME: init writes its config into the folder CVAULT_HOME names, and ensure reads it from there', () => {
  const { home, run } = setup();
  const vault = join(home, 'brain');
  const env = { CVAULT_HOME: join(home, 'other') };
  expect(run(['init', '--schema', schemaFile, '--vault', vault], env).status).toBe(0);
  expect(JSON.parse(readFileSync(join(home, 'other/config.json'), 'utf8'))).toEqual({ vault, profile: 'personal' });
  expect(existsSync(join(home, '.config/cvault'))).toBe(false);
  expect(run(['ensure'], env)).toMatchObject({ status: 0, stdout: `${vault}\n` });
});

test('on macOS cvault init prints the privacy warning and sets up the vault', { skip: process.platform !== 'darwin' }, () => {
  const { home, run, config } = setup();
  const vault = join(home, 'Documents/brain');
  const init = run(['init', '--schema', schemaFile, '--vault', '~/Documents/brain']);
  expect(init.stderr).toMatch(new RegExp('^git: started the repository at [0-9a-f]{40}\n' +
    'the vault is under ~/Documents: macOS privacy protection blocks scheduled jobs there, so a scheduled daily run could not read or write it\n$'));
  expect([init.status, init.stdout]).toEqual([0, `${vault}\n`]);
  expect(config()).toEqual({ vault, profile: 'personal' });
  expect(readdirSync(vault).sort()).toEqual(['.git', '.gitignore', 'archive', 'daily', 'goals.md', 'inbox', 'people', 'projects', 'research', 'rules.md', 'schema.json']);
});

test('init takes no second vault and leaves no config behind a vault it cannot create; a bad config stops ensure', () => {
  const { home, run, file } = setup();
  const other = join(home, 'private-config');
  expect(run(['init', '--schema', schemaFile, '--vault', '~/work']).status).toBe(0);
  expect(run(['init', '--schema', schemaFile, '--vault', '~/private'], { CVAULT_HOME: other }).status).toBe(0);
  expect(run(['ensure'], { CVAULT_HOME: other }).stdout).toBe(`${join(home, 'private')}\n`);
  const second = run(['init', '--schema', schemaFile, '--vault', '~/private']);
  expect(second.status).toBe(2);
  expect(second.stderr).toBe(`cvault init: ${file} already names the vault ${join(home, 'work')}; set CVAULT_HOME to another folder for a second vault\n`);
  expect(existsSync(join(home, 'private/inbox'))).toBe(true);

  const fresh = join(home, 'fresh-config');
  expect(run(['init', '--schema', schemaFile, '--vault', 'brain'], { CVAULT_HOME: fresh }).stderr).toBe('cvault init: the vault path must be absolute or start with ~/: brain\n');
  for (const vault of ['~', '~/', '/']) expect(run(['init', '--schema', schemaFile, '--vault', vault], { CVAULT_HOME: fresh }).stderr, vault).toMatch(/a folder of its own/);
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain'], { CVAULT_HOME: 'conf' }).stderr).toBe('cvault init: CVAULT_HOME must be an absolute path: conf\n');
  mkdirSync(join(home, 'locked'));
  chmodSync(join(home, 'locked'), 0o500);
  try {
    expect(run(['init', '--schema', schemaFile, '--vault', '~/locked/brain'], { CVAULT_HOME: fresh }).status).toBe(2);
  } finally {
    chmodSync(join(home, 'locked'), 0o700);
  }
  expect(existsSync(fresh)).toBe(false);

  for (const [key, value] of [['sessions', 'on']] as const) {
    writeFileSync(join(other, 'config.json'), JSON.stringify({ vault: '~/private', [key]: value }));
    const result = run(['ensure'], { CVAULT_HOME: other });
    expect(result.status, key).toBe(2);
    expect(result.stderr, key).toContain(`cvault ensure: ${join(other, 'config.json')}: ${key}`);
  }
});

test('init --profile: a new config takes it; a rerun changes only the profile, and creates no vault that is missing', () => {
  const { home, run, file, config } = setup();
  const vault = join(home, 'brain');
  const usage = 'usage: cvault init --vault <path> [--schema <file>] [--git] [--profile personal|shared|team]\n';
  const team = run(['init', '--schema', schemaFile, '--vault', '~/team', '--profile', 'team'], { CVAULT_HOME: join(home, 'team-config') });
  expect([team.status, team.stdout]).toEqual([0, `${join(home, 'team')}\n`]);
  expect(JSON.parse(readFileSync(join(home, 'team-config/config.json'), 'utf8'))).toEqual({ vault: join(home, 'team'), profile: 'team' });
  for (const args of [['--profile', 'x'], ['--profile', 'shared', '--profile', 'team'], ['--vault', '~/other']]) {
    const refused = run(['init', '--schema', schemaFile, '--vault', '~/brain', ...args]);
    expect([refused.status, refused.stderr], args.join(' ')).toEqual([2, usage]);
  }
  expect(existsSync(vault) || existsSync(join(home, 'other')) || existsSync(file)).toBe(false);

  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  writeFileSync(file, JSON.stringify({ ...config(), sessions: 'off', mine: { kept: true } }));
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain', '--profile', 'team']).status).toBe(0);
  expect(config()).toEqual({ vault, profile: 'team', sessions: 'off', mine: { kept: true } });
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  expect(config().profile).toBe('team');

  // The vault folder moved away: a profile change refuses, as cvault ensure does, and writes nothing, with or without --schema.
  const before = readFileSync(file, 'utf8');
  renameSync(vault, join(home, 'moved'));
  const missingVault = `cvault init: the vault folder ${vault} is missing: it may be moved or on a drive that is not mounted. Fix the path in ${file}, or run cvault init with it to create an empty vault there\n`;
  for (const args of [['init', '--schema', schemaFile, '--vault', '~/brain', '--profile', 'shared'], ['init', '--vault', '~/brain', '--profile', 'shared']]) {
    const moved = run(args);
    expect([moved.status, moved.stdout, moved.stderr], args.join(' ')).toEqual([2, '', missingVault]);
  }
  expect(existsSync(vault)).toBe(false);
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('init --profile keeps a symlinked config a symlink, with its mode', () => {
  const { home, run, file } = setup();
  mkdirSync(join(home, 'brain'));
  mkdirSync(join(home, 'dotfiles'));
  writeFileSync(join(home, 'dotfiles/config.json'), JSON.stringify({ vault: '~/brain' }), { mode: 0o600 });
  mkdirSync(join(home, '.config/cvault'), { recursive: true });
  symlinkSync(join(home, 'dotfiles/config.json'), file);
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain', '--profile', 'team']).status).toBe(0);
  expect(lstatSync(file).isSymbolicLink()).toBe(true);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(join(home, 'dotfiles/config.json'), 'utf8'))).toEqual({ vault: '~/brain', profile: 'team' });
  expect(readdirSync(join(home, '.config/cvault'))).toEqual(['config.json']);
});

test('init starts git: a first commit of the vault\'s notes, or why none, and the config either way', () => {
  const { home, run, config } = setup();
  const scratchGit = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, env: scratchGit, encoding: 'utf8' }).stdout.trim();
  const vault = join(home, 'brain');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  writeFileSync(join(vault, 'projects/billing.md'), '# Billing\n');
  writeFileSync(join(vault, 'projects/bad.md'), Buffer.from([0xff, 0x0a]));
  const started = run(['init', '--schema', schemaFile, '--vault', vault]);
  expect([started.status, started.stdout]).toEqual([0, `${vault}\n`]);
  expect(started.stderr).toMatch(/^git: started the repository at [0-9a-f]{40}, without the notes it could not read: projects\/bad\.md \(.+\)\n$/);
  expect(git(vault, 'log', '--format=%s')).toBe('cvault: start the repository with 3 notes');
  expect(git(vault, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(['.gitignore', 'goals.md', 'projects/billing.md', 'rules.md', 'schema.json']);
  expect(run(['init', '--schema', schemaFile, '--vault', vault]).stderr).toBe('git: the vault keeps its repository\n');

  // No identity: no repository, the reason, and the config all the same.
  const other = setup();
  writeFileSync(join(other.home, '.gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  const none = { GIT_AUTHOR_NAME: '', GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_NAME: '', GIT_COMMITTER_EMAIL: '' };
  const bare = other.run(['init', '--schema', schemaFile, '--vault', '~/brain'], none);
  expect([bare.status, bare.stderr]).toEqual([0, 'git: no identity, set user.name and user.email; the vault gets no commits until it has a repository\n']);
  expect(existsSync(join(other.home, 'brain/.git'))).toBe(false);
  expect(other.config().vault).toBe(join(other.home, 'brain'));

  // Inside another repository: none, unless --git says yes.
  const third = setup();
  spawnSync('git', ['init', '-q'], { cwd: third.home, env: { PATH: process.env.PATH ?? '', HOME: third.home, GIT_CONFIG_NOSYSTEM: '1' } });
  const inside = third.run(['init', '--schema', schemaFile, '--vault', '~/brain']);
  expect(inside.stderr).toBe(`git: inside the repository ${third.home}; the vault gets no commits until it has a repository (cvault init --git)\n`);
  expect(existsSync(join(third.home, 'brain/.git'))).toBe(false);
  expect(third.run(['init', '--schema', schemaFile, '--vault', '~/brain', '--git']).stderr).toMatch(/^git: started the repository at [0-9a-f]{40}\n$/);
  expect(config().vault).toBe(vault);
});

test('schema.json init: init --schema writes a missing schema.json and keeps one that is there, ensure --schema commits a missing one alone, and init without it refuses', () => {
  const { home, run, file } = setup();
  const env = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
  const vault = join(home, 'brain');
  const git = (...args: string[]) => spawnSync('git', args, { cwd: vault, env, encoding: 'utf8' }).stdout.trim();
  const schema = join(vault, 'schema.json');
  const shipped = readFileSync(schemaFile, 'utf8');
  const bare = run(['init', '--vault', '~/brain']);
  expect([bare.status, bare.stderr]).toEqual([2, `cvault init: no schema.json in the vault ${vault}: run cvault init --vault ${vault} --schema <file>\n`]);
  expect([existsSync(vault), existsSync(file)]).toEqual([false, false]);

  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  expect(readFileSync(schema, 'utf8')).toBe(shipped);
  expect(git('show', '--name-only', '--format=%s', 'HEAD').split('\n')).toEqual(['cvault: start the repository with 2 notes', '', '.gitignore', 'goals.md', 'rules.md', 'schema.json']);

  // A schema.json the user changed stays byte for byte.
  const mine = shipped.replace('"type": "second-brain"', '"type": "mine"');
  writeFileSync(schema, mine);
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  expect(run(['ensure', '--schema', schemaFile]).status).toBe(0);
  expect(readFileSync(schema, 'utf8')).toBe(mine);

  // A vault that lacks one gets it from ensure in a commit of its own.
  rmSync(schema);
  git('commit', '-qam', 'gone');
  const ensured = run(['ensure', '--schema', schemaFile]);
  expect([ensured.status, ensured.stdout, ensured.stderr]).toEqual([0, `${vault}\n`, '']);
  expect(readFileSync(schema, 'utf8')).toBe(shipped);
  expect(git('show', '--name-status', '--format=%s', 'HEAD')).toBe('cvault: schema.json\n\nA\tschema.json');

  // An invalid pre-existing schema.json in the vault refuses ensure --schema.
  writeFileSync(schema, '{}');
  const broken = run(['ensure', '--schema', schemaFile]);
  expect([broken.status, broken.stderr]).toEqual([2, `cvault ensure: ${schema}: type: Invalid input: expected string, received undefined\n`]);
  writeFileSync(schema, shipped);

  // A file that is no valid schema writes nothing on ensure or init.
  rmSync(schema);
  git('commit', '-qam', 'gone again');
  writeFileSync(join(home, 'bad.json'), '{"type": "x", "version": 2}');
  const bad = run(['ensure', '--schema', join(home, 'bad.json')]);
  expect([bad.status, bad.stderr]).toEqual([2, `cvault ensure: ${join(home, 'bad.json')}: kinds: Invalid input: expected record, received undefined\n`]);
  expect([existsSync(schema), git('log', '-1', '--format=%s')]).toEqual([false, 'gone again']);

  const badHome = join(home, 'bad-config');
  const badVault = join(home, 'bad-vault');
  const badInit = run(['init', '--schema', join(home, 'bad.json'), '--vault', badVault], { CVAULT_HOME: badHome });
  expect([badInit.status, badInit.stderr]).toEqual([2, `cvault init: ${join(home, 'bad.json')}: kinds: Invalid input: expected record, received undefined\n`]);
  expect([existsSync(badVault), existsSync(badHome)]).toEqual([false, false]);

  // A pre-existing symlinked or corrupt schema.json in the vault refuses init --schema before git or config creation.
  for (const [label, make, expected] of [
    ['corrupt', (p: string) => writeFileSync(p, '{bad'), /not valid JSON|Expected property name/],
    ['symlink', (p: string) => {
      writeFileSync(join(home, 'real.json'), shipped);
      symlinkSync(join(home, 'real.json'), p);
    }, /is a symbolic link: make it a file/],
  ] as const) {
    const cVault = join(home, `pre-${label}`);
    const cHome = join(home, `pre-${label}-config`);
    mkdirSync(cVault);
    make(join(cVault, 'schema.json'));
    const res = run(['init', '--schema', schemaFile, '--vault', cVault], { CVAULT_HOME: cHome });
    expect(res.status, label).toBe(2);
    expect(res.stderr, label).toMatch(expected);
    expect([existsSync(join(cVault, '.git')), existsSync(cHome)], label).toEqual([false, false]);
  }
});

test('starter add takes no rename: a=b prints the usage, exits 2 and writes nothing', () => {
  const { home, run } = setup();
  const plugin = fileURLToPath(new URL('../fixtures/product', import.meta.url));
  expect(run(['init', '--schema', schemaFile, '--vault', '~/brain']).status).toBe(0);
  const r = run(['starter', '--dir', plugin, 'add', 'work', 'a=b']);
  expect([r.status, r.stdout, r.stderr]).toEqual([2, '', 'usage: cvault starter --dir <plugin folder> [add <id>]\n']);
  expect(existsSync(join(home, 'brain/ideas'))).toBe(false);
});

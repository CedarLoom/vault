import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { checkVaultPath, createStarter, ensureVault, privacyWarning, writePointer } from '../src/index.ts';
import { withSchema } from './shipped.ts';

// A scratch HOME per test, so ~ and the home folder checks never reach the real ones.
let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'vault-')));
  vi.stubEnv('HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

test('on macOS the privacy warning names a vault under ~/Desktop or ~/Documents, which checkVaultPath returns', { skip: process.platform !== 'darwin' }, () => {
  mkdirSync(join(home, 'Documents'));
  symlinkSync(join(home, 'Documents'), join(home, 'docs'));
  symlinkSync(join(home, 'Documents/missing'), join(home, 'dangling'));
  const data = `/System/Volumes/Data${home}`;
  const warning = (name: string) => `the vault is under ~/${name}: macOS privacy protection blocks scheduled jobs there, so a scheduled daily run could not read or write it`;
  for (const [vault, path, name] of [
    ['~/Desktop/brain', join(home, 'Desktop/brain'), 'Desktop'], ['~/Documents', join(home, 'Documents'), 'Documents'],
    ['~/documents/brain', join(home, 'documents/brain'), 'Documents'], ['~/docs/brain', join(home, 'docs/brain'), 'Documents'],
    ['~/dangling', join(home, 'dangling'), 'Documents'], [`${data}/Documents/brain`, `${data}/Documents/brain`, 'Documents'],
    [`${data.toLowerCase()}/desktop`, `${data.toLowerCase()}/desktop`, 'Desktop'],
  ]) {
    expect(privacyWarning(vault), vault).toBe(warning(name));
    expect(checkVaultPath(vault), vault).toBe(path);
  }
  expect([privacyWarning('~/Desktopper'), checkVaultPath('~/Desktopper')]).toEqual([undefined, join(home, 'Desktopper')]);
});

test('a relative vault path and the home folder or one above it are refused', () => {
  expect(() => checkVaultPath('brain')).toThrow('the vault path must be absolute or start with ~/: brain');
  expect(() => checkVaultPath(' ')).toThrow('the vault path must be a non-empty string');
  for (const vault of ['~', '~/', '/', join(home, '..')]) expect(() => checkVaultPath(vault), vault).toThrow(/a folder of its own/);
  expect(checkVaultPath(' ~/brain/ ')).toBe(join(home, 'brain'));
});

test('a vault path through a link to home or above it is refused', () => {
  symlinkSync(home, join(home, 'home-link'));
  symlinkSync('.', join(home, 'rel-home'));
  symlinkSync(join(home, 'home-link'), join(home, 'chain'));
  symlinkSync(join(home, '..'), join(home, 'parent-link'));
  symlinkSync('/', join(home, 'root-link'));
  // Unnormalized target so realpathSync fails with ENOENT and exercises realPath's dangling-link branch.
  symlinkSync(`${home}/missing/..`, join(home, 'dangling-home'));
  for (const vault of ['~/home-link', '~/rel-home', '~/chain', '~/parent-link', '~/root-link', '~/dangling-home']) {
    expect(() => checkVaultPath(vault), vault)
      .toThrow(`the vault must be a folder of its own, not your home folder or one above it: ${vault}`);
  }
  expect(checkVaultPath('~/home-link/brain')).toBe(join(home, 'home-link/brain'));

  // A dangling symlink cycle fails with ELOOP instead of looping forever.
  symlinkSync(`${home}/missing/../loop`, join(home, 'loop'));
  expect(() => checkVaultPath('~/loop')).toThrow(/ELOOP/);

  // When HOME itself is a symlink to another tree, its parent and a link to its parent stay refused while siblings pass.
  const users = join(home, 'users');
  const vol = join(home, 'vol/alice');
  mkdirSync(users);
  mkdirSync(vol, { recursive: true });
  const linkedHome = join(users, 'alice');
  symlinkSync(vol, linkedHome);
  symlinkSync(users, join(vol, 'users-link'));
  vi.stubEnv('HOME', linkedHome);
  for (const vault of [users, '~/users-link', join(vol, '..')]) {
    expect(() => checkVaultPath(vault), vault)
      .toThrow(`the vault must be a folder of its own, not your home folder or one above it: ${vault}`);
  }
  expect(checkVaultPath(join(users, 'bob'))).toBe(join(users, 'bob'));
  expect(checkVaultPath('~/brain')).toBe(join(linkedHome, 'brain'));
});

test('on macOS a vault path through a link to home, another case, NFD/NFC or /System/Volumes/Data is refused', { skip: process.platform !== 'darwin' }, () => {
  symlinkSync(home.toUpperCase(), join(home, 'upper-home'));
  for (const vault of [home.toUpperCase(), join(home, '..').toUpperCase(), `/System/Volumes/Data${home}`,
    `/System/Volumes/Data${join(home, '..')}`, '/System/Volumes/Data', '~/upper-home']) {
    expect(() => checkVaultPath(vault), vault)
      .toThrow(`the vault must be a folder of its own, not your home folder or one above it: ${vault}`);
  }
  const nfc = join(home, 'caf\u00e9');
  const nfd = join(home, 'cafe\u0301');
  mkdirSync(nfc);
  vi.stubEnv('HOME', nfc);
  expect(() => checkVaultPath(nfd))
    .toThrow(`the vault must be a folder of its own, not your home folder or one above it: ${nfd}`);
});

test('ensureVault creates the missing folders and starter files, keeps the user\'s, and makes no missing vault', () => {
  const vault = join(home, 'brain');
  expect(() => ensureVault(vault, '/c/config.json')).toThrow(`the vault folder ${vault} is missing: it may be moved or on a drive that is not mounted. Fix the path in /c/config.json, or run cvault init with it to create an empty vault there`);
  expect(existsSync(vault)).toBe(false);
  expect(ensureVault(vault, '/c/config.json', true)).toBe(vault);
  expect(readdirSync(vault).sort()).toEqual(['archive', 'daily', 'goals.md', 'inbox', 'people', 'projects', 'research', 'rules.md']);
  expect(readFileSync(join(vault, 'rules.md'), 'utf8')).toBe('# Rules\n\nWhat may and may not go into this vault.\n\n## Your rules\n');
  writeFileSync(join(vault, 'goals.md'), 'mine\n');
  rmSync(join(vault, 'inbox'), { recursive: true });
  ensureVault(vault, '/c/config.json');
  expect(readFileSync(join(vault, 'goals.md'), 'utf8')).toBe('mine\n');
  expect(existsSync(join(vault, 'inbox'))).toBe(true);
});

// A vault and a config folder outside it in the scratch HOME, and the plugin folder that holds starters/.
function starterVault() {
  const config = join(home, 'config');
  mkdirSync(config);
  const vault = ensureVault(join(home, 'brain'), '/c/config.json', true);
  withSchema(vault);
  return { config, vault, plugin: fileURLToPath(new URL('../../../test/fixtures/product', import.meta.url)) };
}

test('createStarter writes the missing notes through the gateway in one starter commit, keeps a note that is there, and reports where each lands', async () => {
  const { config, vault, plugin } = starterVault();
  writeFileSync(join(home, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  const git = (...args: string[]) => spawnSync('git', args, { cwd: vault, encoding: 'utf8' }).stdout;
  mkdirSync(join(vault, 'reference'));
  writeFileSync(join(vault, 'reference/Reference.md'), 'mine\n');
  mkdirSync(join(vault, 'mine'));
  symlinkSync('mine', join(vault, 'notes'));
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  expect(await createStarter(config, vault, plugin, 'work', ['areas=notes', 'ideas/Ideas.md=Later.md'], { client: 'cvault' }))
    .toBe('created mine/Areas.md\ncreated Later.md\nkept reference/Reference.md');
  expect(git('log', '--format=%s')).toBe('cvault: starter in mine/Areas.md, Later.md\nstart\n');
  expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('Later.md\nmine/Areas.md\n');
  expect(git('status', '--porcelain')).toBe('');
  expect(readFileSync(join(vault, 'mine/Areas.md'), 'utf8')).toBe('# Areas\n\nThe parts of your job that never end, such as hiring, on-call or a budget, one line each. A project ends; an area stays.\n');
  expect(readFileSync(join(vault, 'Later.md'), 'utf8')).toBe('# Ideas\n\nIdeas for later, one line each. When one starts, it gets a project note in projects/.\n');
  expect(readFileSync(join(vault, 'reference/Reference.md'), 'utf8')).toBe('mine\n');
});

test('createStarter checks every path before the first write: a fixed or dot folder, also through a symbolic link, a path out of the vault, a file on the way, a note two renames match, and two notes or a vault file at one path', async () => {
  const { config, vault, plugin } = starterVault();
  const add = (names: string[], id = 'work') => createStarter(config, vault, plugin, id, names, { client: 'cvault' });
  symlinkSync(home, join(vault, 'out'));
  symlinkSync('inbox', join(vault, 'notes'));
  symlinkSync('.obsidian', join(vault, 'dot'));
  mkdirSync(join(vault, '.obsidian'));
  const refused = (path: string) => `not a note path inside the vault and outside its fixed folders: ${path}`;
  for (const [name, error] of [['areas=projects', refused('projects/Areas.md')], ['areas=Inbox', refused('Inbox/Areas.md')],
    ['areas=.obsidian', refused('.obsidian/Areas.md')], ['areas=../x', refused('../x/Areas.md')], ['ideas/Ideas.md=Ideas.txt', refused('Ideas.txt')],
    ['areas=notes', refused('notes/Areas.md')], ['areas=dot', refused('dot/Areas.md')], ['areas=out', 'out/Areas.md lies outside the vault'],
    ['areas/Areas.md=ideas/Ideas.md', 'ideas/Ideas.md lands on ideas/Ideas.md, a vault file or another note of the starter'],
    ['areas/Areas.md=Ideas/ideas.md', 'ideas/Ideas.md lands on ideas/Ideas.md, a vault file or another note of the starter'],
    ['ideas/Ideas.md=Goals.md', 'Goals.md lands on Goals.md, a vault file or another note of the starter'],
    ['ideas/Ideas.md=Home.md', 'Home.md lands on Home.md, a vault file or another note of the starter']]) {
    await expect(add([name]), name).rejects.toThrow(error);
  }
  await expect(add(['areas=x', 'areas/Areas.md=y.md'])).rejects.toThrow('more than one rename matches areas/Areas.md: areas=x, areas/Areas.md=y.md');
  await expect(add(['area=x'])).rejects.toThrow('not <from>=<to> with a note or folder of the starter "work" as <from>: area=x');
  await expect(add([], 'nope')).rejects.toThrow(`no starter "nope" in ${join(plugin, 'starters')}`);
  symlinkSync('projects', join(vault, 'areas'));
  await expect(add([])).rejects.toThrow(refused('areas/Areas.md'));
  rmSync(join(vault, 'areas'));
  writeFileSync(join(vault, 'reference'), 'a file\n');
  await expect(add([])).rejects.toThrow('reference/Reference.md: reference is not a folder');
  expect(readdirSync(vault).sort()).toEqual(['.obsidian', 'archive', 'daily', 'dot', 'goals.md', 'inbox', 'notes', 'out', 'people', 'projects', 'reference', 'research', 'rules.md', 'schema.json']);
  expect(readdirSync(join(vault, 'inbox'))).toEqual([]);
  expect(readdirSync(join(vault, 'projects'))).toEqual([]);
  expect(readdirSync(home).sort()).toEqual(['brain', 'config']);
});

test('writePointer leaves a new pointer file in inbox/ and refuses a path as host or session id', () => {
  const vault = join(home, 'brain');
  mkdirSync(vault);
  const file = writePointer(vault, '/c/config.json', { host: 'codex', sessionId: 's1', transcriptPath: '/t.jsonl', cwd: '/w/web-shop' });
  expect(file).toMatch(new RegExp(`^${join(vault, 'inbox')}/session-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d-\\d{3}Z-codex-s1\\.json$`));
  const { ended_at: ended, ...pointer } = JSON.parse(readFileSync(file, 'utf8'));
  expect(pointer).toEqual({ agent: 'codex', project: 'web-shop', session_id: 's1', transcript_path: '/t.jsonl' });
  expect(Math.abs(Date.parse(ended) - Date.now())).toBeLessThan(60_000);
  expect(() => writePointer(vault, '/c/config.json', { host: 'codex', sessionId: '../x' })).toThrow('unusable session id: "../x"');
  expect(() => writePointer(vault, '/c/config.json', { host: '../x', sessionId: 's2' })).toThrow('unusable host: "../x"');
  chmodSync(join(vault, 'inbox'), 0o500);
  try {
    expect(() => writePointer(vault, '/c/config.json', { host: 'codex', sessionId: 's3' })).toThrow(/EACCES/);
  } finally {
    chmodSync(join(vault, 'inbox'), 0o700);
  }
  expect(readdirSync(join(vault, 'inbox'))).toHaveLength(1);
});

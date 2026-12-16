import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { forgetPerson, previewForget } from '../src/forget.ts';
import { ConflictError, type VaultEvent } from '../src/gateway.ts';
import { withSchema } from './shipped.ts';

// A scratch config folder and vault per test, and a git identity of their own.
let dir: string;
let vault: string;
let home: string;
const options = { client: 'test' };
const person = 'people/Sam Lee.md';
const sam = '---\naliases: [Sammy]\n---\n# Sam Lee\n\n## Log\n- 2026-12-01 Started (source: chat)\n';

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'forget-')));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  for (const folder of ['people', 'projects', 'daily', 'inbox', 'archive/2026-12-01']) mkdirSync(join(vault, folder), { recursive: true });
  mkdirSync(home);
  withSchema(vault);
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  put(person, sam);
  put('people/Riya Patel.md', '---\naliases: [Riya]\n---\n# Riya Patel\n');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function put(path: string, text: string) {
  writeFileSync(join(vault, path), text);
}
function git(...args: string[]) {
  const result = spawnSync('git', ['-C', vault, ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}
function start() {
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
}
// Every file of the vault with its bytes, .git aside.
function tree() {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(vault, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !path.includes('/.git/')) out[path.slice(vault.length + 1)] = readFileSync(path, 'utf8');
  }
  return out;
}

test('forget deletes the note: the preview lists the mentions and writes nothing; the forget deletes only the person note in one commit', async () => {
  put('projects/shop.md', '# Shop\n\n## Log\n- 2026-12-02 Met [[people/Sam Lee|Sam]] about the fix (source: chat)\n- 2026-12-04 Shipped v2 (source: chat)\n');
  put('projects/other.md', '# Other\n\n- Sammy reviewed it\n- Sam said hello\n');
  start();
  const before = tree();
  const preview = await previewForget(home, vault, person, options);
  expect(preview.delete).toBe(person);
  expect(preview.mentions).toEqual([
    { note: 'projects/other.md', line: 3, text: '- Sammy reviewed it' },
    { note: 'projects/other.md', line: 4, text: '- Sam said hello', unsure: true },
    { note: 'projects/shop.md', line: 4, text: '- 2026-12-02 Met [[people/Sam Lee|Sam]] about the fix (source: chat)' },
  ]);
  expect(tree()).toEqual(before);
  expect(readdirSync(home)).toEqual([]);

  const events: VaultEvent[] = [];
  expect(await forgetPerson(home, vault, person, { ...options, onEvent: (event) => events.push(event) })).toEqual(preview);
  const { [person]: _, ...rest } = before;
  expect(tree()).toEqual(rest);
  expect(events).toEqual([{ type: 'person.forgotten', at: expect.any(String) }]);
  expect(git('log', '--format=%s').trim().split('\n')).toEqual(['test: forget a person', 'start']);
  expect(git('show', '--name-status', '--format=', 'HEAD').trim()).toBe('D\tpeople/Sam Lee.md');
});

test('forget conflict: a person note that changes while the forget waits for the vault lock refuses it', async () => {
  start();
  const lock = join(home, 'vault.lock');
  writeFileSync(lock, `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  const changed = `${sam}- 2026-12-03 Moved teams (source: chat)\n`;
  setTimeout(() => {
    put(person, changed);
    rmSync(lock);
  }, 200);
  await expect(forgetPerson(home, vault, person, { ...options, wait: 5000 })).rejects.toThrow(ConflictError);
  expect(readFileSync(join(vault, person), 'utf8')).toBe(changed);
  expect(git('log', '--format=%s').trim()).toBe('start');
});

test('forget commits only its result: the person note\'s uncommitted text and an untracked person note never enter history, and a staged path stays staged', async () => {
  start();
  put(person, `${sam}- 2026-12-05 Told me the secret plan (source: chat)\n`);
  put('people/Ana Ruiz.md', '# Ana Ruiz\n\n- 2026-12-05 Shared the secret plan (source: chat)\n');
  put('projects/staged.md', '# Staged\n');
  git('add', 'projects/staged.md');
  await forgetPerson(home, vault, person, options);
  expect(git('log', '--format=%s').trim().split('\n')).toEqual(['test: forget a person', 'start']);
  expect(git('show', '--name-status', '--format=', 'HEAD').trim()).toBe('D\tpeople/Sam Lee.md');
  await forgetPerson(home, vault, 'people/Ana Ruiz.md', options);
  expect(existsSync(join(vault, 'people/Ana Ruiz.md'))).toBe(false);
  expect(git('show', '--name-status', '--format=', 'HEAD').trim()).toBe('');
  const blobs = git('rev-list', '--all', '--objects').trim().split('\n').map((line) => line.split(' ')[0]);
  const texts = blobs.map((sha) => spawnSync('git', ['-C', vault, 'cat-file', '-p', sha], { encoding: 'utf8' }).stdout);
  expect(texts.some((text) => text.includes('secret plan') || text.includes('# Ana Ruiz'))).toBe(false);
  expect(git('status', '--porcelain').trim()).toBe('A  projects/staged.md');
});

test('forget lists: rows of rules.md and front matter, inbox/ and archive/ files and files whose path names the person, all unchanged', async () => {
  put('rules.md', '# Rules\n\n## Your rules\n\n### Sam\nSkip: sam lee\n');
  put('inbox/mail.txt', 'From: Sam Lee\n');
  writeFileSync(join(vault, 'archive/2026-12-01/mail.msg'), Buffer.from('From: Sam Lee', 'utf16le'));
  put('inbox/other.txt', 'From: Riya\n');
  put('projects/Sam Lee photo.png', 'png');
  put('projects/meet.md', '---\npeople: ["[[Sam Lee]]", "[[Riya Patel]]"]\nowner: Sam Lee\n---\n# Meet\n');
  put('projects/Sam Lee interview.md', '# Interview\n');
  const preview = await previewForget(home, vault, person, options);
  expect(preview.mentions).toEqual([
    { note: 'projects/meet.md', line: 2, text: 'people: ["[[Sam Lee]]", "[[Riya Patel]]"]' },
    { note: 'projects/meet.md', line: 3, text: 'owner: Sam Lee' },
    { note: 'rules.md', line: 5, text: '### Sam', unsure: true },
    { note: 'rules.md', line: 6, text: 'Skip: sam lee' },
  ]);
  expect(preview.files).toEqual(['archive/2026-12-01/mail.msg', 'inbox/mail.txt', 'projects/Sam Lee interview.md', 'projects/Sam Lee photo.png']);
  const before = tree();
  await forgetPerson(home, vault, person, options);
  const { [person]: _, ...rest } = before;
  expect(tree()).toEqual(rest);
});

test('forget refused: a path outside people/ and a linked person note', async () => {
  const before = tree();
  for (const path of ['projects/shop.md', 'people/../projects/shop.md']) {
    await expect(previewForget(home, vault, path, options)).rejects.toThrow('a person note of people/');
  }
  symlinkSync(join(vault, person), join(vault, 'people/Link.md'));
  await expect(previewForget(home, vault, 'people/Link.md', options)).rejects.toThrow('people/Link.md is a symbolic link');
  await expect(forgetPerson(home, vault, 'people/Link.md', options)).rejects.toThrow('people/Link.md is a symbolic link');
  rmSync(join(vault, 'people/Link.md'));
  expect(tree()).toEqual(before);
});

// A volume that ignores case, such as the default one of macOS, opens People/ by the path people/.
test.skipIf(!existsSync(tmpdir().toUpperCase()))('forget case: a People/ folder on a volume that ignores case holds the person note, which is deleted, not listed', async () => {
  renameSync(join(vault, 'people'), join(vault, 'People'));
  const preview = await previewForget(home, vault, person, options);
  expect(preview.mentions).toEqual([]);
  await forgetPerson(home, vault, person, options);
  expect(readdirSync(join(vault, 'People'))).toEqual(['Riya Patel.md']);
});

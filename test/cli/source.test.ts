import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../core/shipped.ts';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A HOME with a git vault of the shipped schema plus a refused sources/ folder whose notes are a kind, a bare remote the vault's main tracks,
// and a config folder naming the vault with `profile`.
function home(profile = 'personal') {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-source-'));
  scratch.push(dir);
  const vault = join(dir, 'vault');
  mkdirSync(join(vault, 'sources'), { recursive: true });
  mkdirSync(join(vault, 'projects'));
  writeFileSync(join(vault, 'sources', 'old.md'), '# Old\n');
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
  const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
  schema.folders.sources = { refuse: true };
  // A note kind there, so a note write reaches the folder guard.
  schema.notes.source = { path: '^sources/.+\\.md$' };
  writeFileSync(join(vault, 'schema.json'), JSON.stringify(schema));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault, profile }));
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'remote.git')], { env: envOf(dir) });
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'start'], ['remote', 'add', 'origin', join(dir, 'remote.git')],
    ['push', '-q', '-u', 'origin', 'main']]) git(dir, args);
  writeFileSync(join(dir, 'clip.md'), '# Cache RFC\n\nRedis in front of Postgres.\n');
  return dir;
}

const envOf = (dir: string) => ({
  PATH: process.env.PATH, HOME: dir, CVAULT_HOME: join(dir, 'config'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'none'),
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
});
const git = (dir: string, args: string[], cwd = join(dir, 'vault')) => spawnSync('git', args, { cwd, env: envOf(dir), encoding: 'utf8' }).stdout.trim();
const run = (dir: string, args: string[], input?: string | Buffer) =>
  spawnSync(process.execPath, [cvault, ...args], { env: envOf(dir), encoding: 'utf8', input });
// Every path of the vault but .git, so a refusal shows it wrote nothing.
const tree = (dir: string) => (readdirSync(join(dir, 'vault'), { recursive: true }) as string[]).filter((p) => !p.startsWith('.git')).sort();

test('source add adds a new file in a refused folder, one folder down too, commits it and pushes it in a shared vault', () => {
  const dir = home('shared');
  const added = run(dir, ['source', 'add', join(dir, 'clip.md'), '--to', 'sources/2026-12-10-cache-rfc.md']);
  expect([added.stdout, added.stderr, added.status]).toEqual(['added sources/2026-12-10-cache-rfc.md\n', '', 0]);
  expect(readFileSync(join(dir, 'vault/sources/2026-12-10-cache-rfc.md'), 'utf8')).toBe('# Cache RFC\n\nRedis in front of Postgres.\n');
  expect(readFileSync(join(dir, 'clip.md'), 'utf8')).toBe('# Cache RFC\n\nRedis in front of Postgres.\n');
  expect(git(dir, ['log', '-1', '--format=%s'])).toBe('cvault: source sources/2026-12-10-cache-rfc.md');
  expect(git(dir, ['show', '--name-status', '--format=', 'HEAD'])).toBe('A\tsources/2026-12-10-cache-rfc.md');
  expect(git(dir, ['rev-parse', 'main'], join(dir, 'remote.git'))).toBe(git(dir, ['rev-parse', 'HEAD']));
  const nested = run(dir, ['source', 'add', '-', '--to', 'sources/web/notes.txt', '--json'], 'line one\nline two\n');
  expect([nested.stdout, nested.status]).toEqual(['{"source":"sources/web/notes.txt"}\n', 0]);
  expect(git(dir, ['log', '-1', '--format=%s'])).toBe('cvault: source sources/web/notes.txt');
});

test('source add refuses: an existing name in any case, a folder it does not refuse, a deeper path, a link, no UTF-8 text, a rule; a note write there stays refused', () => {
  const dir = home();
  const before = tree(dir);
  const head = git(dir, ['rev-parse', 'HEAD']);
  const refused = (args: string[], status: number, message: string, input?: string | Buffer) => {
    const r = run(dir, ['source', 'add', ...args], input);
    expect([r.stdout, r.stderr, r.status]).toEqual(['', `cvault source add: ${message}\n`, status]);
  };
  const clip = join(dir, 'clip.md');
  refused([clip, '--to', 'sources/OLD.md'], 1, 'sources/OLD.md exists, in this or another case: a source never replaces a file');
  refused([clip, '--to', 'projects/x.md'], 2, "projects/x.md lands in projects/, a folder the vault's schema.json does not refuse: a source goes into a refused folder");
  refused([clip, '--to', 'sources/a/b/c.md'], 2, 'a source goes into a refused folder, as <folder>/<name> or <folder>/<sub>/<name>: sources/a/b/c.md');
  refused([clip, '--to', 'sources/.hidden'], 2, 'not a file path inside the vault: sources/.hidden');
  refused(['-', '--to', 'sources/bin.pdf'], 2, 'stdin is not UTF-8 text', Buffer.from([0x25, 0x50, 0xff, 0xfe]));
  refused(['-', '--to', 'sources/nul.txt'], 2, 'stdin is not UTF-8 text', 'a\0b');
  refused(['-', '--to', 'sources/pay.md'], 1, 'refused by the rule "No payroll" in rules.md', 'From #payroll.\n');
  refused(['-', '--to', 'sources/#payroll.md'], 1, 'refused by the rule "No payroll" in rules.md', 'clean\n');
  symlinkSync(join(dir, 'vault', 'projects'), join(dir, 'vault', 'sources', 'linked'));
  refused([clip, '--to', 'sources/linked/x.md'], 2, 'sources/linked/x.md: sources/linked is a symbolic link');
  rmSync(join(dir, 'vault', 'sources', 'linked'));
  expect(tree(dir)).toEqual(before);
  expect(git(dir, ['rev-parse', 'HEAD'])).toBe(head);
  const note = run(dir, ['note', 'add', 'sources/new.md', '--from', '-'], '---\nsource: "[[chat]]"\n---\n# New\n');
  expect([note.status, note.stderr]).toEqual([2, "cvault note add: sources/new.md lands in sources/, a folder the vault's schema.json refuses writes to\n"]);
  expect(tree(dir)).toEqual(before);
  // A vault that keeps no personal data takes no source in its folder of person notes, also one it refuses.
  const schema = JSON.parse(readFileSync(join(dir, 'vault/schema.json'), 'utf8'));
  schema.noPersonalData = true;
  schema.folders.people = { ...schema.folders.people, refuse: true };
  writeFileSync(join(dir, 'vault/schema.json'), JSON.stringify(schema));
  refused([clip, '--to', 'people/ann.md'], 2,
    'people/ann.md is in people/, the folder of person notes, and this vault keeps no personal data: write it in your personal vault');
  expect(git(dir, ['rev-parse', 'HEAD'])).toBe(head);
});

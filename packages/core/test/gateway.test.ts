import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync,
  unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { forget } from '../src/gateway.ts';
import { type Addition, append, ConflictError, type Kind, LockError, read } from '../src/index.ts';

// A scratch config folder and vault per test: never the real ones.
let dir: string;
let vault: string;
let home: string;
let note: string;
const path = 'projects/billing.md';
const plain = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gateway-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  mkdirSync(home);
  note = join(vault, path);
  writeFileSync(note, plain);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const log: Addition = { kind: 'log', text: '- 2026-12-12 Sent the invoices (source: chat)' };
const lockFile = () => join(home, 'vault.lock');
const stamp = new Date('2026-12-01T09:00:00Z');

test('user lines stay byte-identical and new lines carry their kind\'s prefix', async () => {
  const crlf = (lines: string[]) => lines.join('\r\n');
  const text = crlf([
    '\uFEFF---', 'date: 2026-12-01', '---', '', '# Billing', '', 'Intro with trailing blanks.  ', '',
    '## Tasks', '', '- [ ] User task', '- [x] Agent task (source: chat) \u2705 2026-12-02 ^t1', '',
    '### Done', '- [x] Old task', '',
    '## Wins', '', '',
    '## Notes', '```', '## Log', '```', '',
    '## Meetings', '', '### 09:00 Standup ^m1', '- Agreed on the plan (source: notes)', '',
    '## Log', '- 2026-12-01 Started (source: chat)',
  ]);
  writeFileSync(note, text);
  const additions: Addition[] = [
    { kind: 'task', text: '- [ ] Send the invoices [due:: 2026-12-20] (source: mail 2026-12-12 "Invoices")' },
    { kind: 'commitment', text: '- [ ] Pricing review [owe:: [[Riya Patel]]] (source: chat)' },
    { kind: 'decision', text: '- 2026-12-12 Keep the old checkout [status:: accepted] (source: chat)' },
    log,
    { kind: 'achievement', text: '- 2026-12-12 Shipped the billing page [kind:: delivery] (source: chat)' },
    { kind: 'claim', text: '- [claim:: Fees drop above 10k] [status:: hypothesis] (source: dig 2026-12-12)' },
    { kind: 'meeting', text: '### 10:00 Billing sync' },
  ];
  const added = await append(home, read(vault, path), additions, { client: 'test' });
  const [t, c, d, l, a, k, m] = added.map((entry) => entry.id);
  expect([t, c, d, l, a, k, m].map((id) => id.replace(/[0-9a-z]{6}$/, '#'))).toEqual(['t#', 'c#', 'd#', 'l#', 'a#', 'k#', 'm#']);
  expect(readFileSync(note, 'utf8')).toBe(crlf([
    '\uFEFF---', 'date: 2026-12-01', '---', '', '# Billing', '', 'Intro with trailing blanks.  ', '',
    '## Tasks', '', '- [ ] User task', '- [x] Agent task (source: chat) \u2705 2026-12-02 ^t1',
    `- [ ] Send the invoices [due:: 2026-12-20] (source: mail 2026-12-12 "Invoices") ^${t}`, '',
    '### Done', '- [x] Old task', '',
    '## Wins', '', `- 2026-12-12 Shipped the billing page [kind:: delivery] (source: chat) ^${a}`, '',
    '## Notes', '```', '## Log', '```', '',
    '## Meetings', '', '### 09:00 Standup ^m1', '- Agreed on the plan (source: notes)', '', `### 10:00 Billing sync ^${m}`, '',
    '## Log', '- 2026-12-01 Started (source: chat)', `- 2026-12-12 Sent the invoices (source: chat) ^${l}`, '',
    '## Commitments', '', `- [ ] Pricing review [owe:: [[Riya Patel]]] (source: chat) ^${c}`, '',
    '## Decisions', '', `- 2026-12-12 Keep the old checkout [status:: accepted] (source: chat) ^${d}`, '',
    '## Claims', '', `- [claim:: Fees drop above 10k] [status:: hypothesis] (source: dig 2026-12-12) ^${k}`, '',
  ]));
  expect(added.map((entry) => entry.line)).toEqual([13, 40, 44, 36, 20, 48, 32]);
  expect(added.map((entry) => entry.text)).toEqual(additions.map((addition, i) => `${addition.text} ^${added[i].id}`));
  expect(existsSync(lockFile())).toBe(false);
});

test('two writers lose no line', async () => {
  const writer = fileURLToPath(new URL('writer.ts', import.meta.url));
  const run = (tag: string) => new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [writer, vault, home, path, tag, '200'], {
      env: { PATH: process.env.PATH, HOME: dir }, stdio: ['ignore', 'inherit', 'inherit'],
    });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`writer ${tag} exited with ${code}`))));
  });
  await Promise.all([run('a'), run('b')]);
  const lines = readFileSync(note, 'utf8').split('\n');
  expect(lines.slice(0, 5)).toEqual(plain.split('\n').slice(0, 5));
  const written = lines.slice(5, -1).map((line) => /^- 2026-12-12 ([ab]) (\d+) \(source: test\) \^(l[0-9a-z]{6})$/.exec(line));
  expect(written.every(Boolean)).toBe(true);
  const keys = written.map((match) => `${match![1]}${match![2]}`).sort();
  expect(keys).toEqual(['a', 'b'].flatMap((tag) => Array.from({ length: 200 }, (_, i) => `${tag}${i}`)).sort());
  expect(new Set(written.map((match) => match![3])).size).toBe(400);
  expect(lines.at(-1)).toBe('');
  expect(readdirSync(home)).toEqual(['audit.jsonl']);
  expect(readFileSync(join(home, 'audit.jsonl'), 'utf8').split('\n')).toHaveLength(401);
  expect(readdirSync(join(vault, 'projects'))).toEqual(['billing.md']);
}, 120_000);

test.each([
  ['an edit of the same size', () => writeFileSync(note, plain.replace('Started', 'Begun!!'))],
  ['an edit that keeps the mtime', () => {
    writeFileSync(note, plain.replace('Started', 'Begun!!'));
    utimesSync(note, stamp, stamp);
  }],
  ['a sync that replaces the file with the same text', () => {
    writeFileSync(join(vault, 'projects', 'synced'), plain);
    renameSync(join(vault, 'projects', 'synced'), note);
  }],
])('conflict: %s writes nothing', async (_, change) => {
  // Whole seconds, so the edit that keeps the mtime restores it to the nanosecond.
  utimesSync(note, stamp, stamp);
  const snapshot = read(vault, path);
  change();
  const changed = readFileSync(note);
  await expect(append(home, snapshot, [log], { client: 'test' })).rejects.toThrow(ConflictError);
  expect(readFileSync(note)).toEqual(changed);
  expect(readdirSync(join(vault, 'projects'))).toEqual(['billing.md']);
  expect(readdirSync(home)).toEqual([]);
});

const holder = (pid: number, host = hostname()) => writeFileSync(lockFile(), `${JSON.stringify({ pid, host })}\n`);

test('stale lock: a dead process\'s lock is taken over', async () => {
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  holder(pid!);
  await append(home, read(vault, path), [log], { client: 'test' });
  expect(readFileSync(note, 'utf8')).toMatch(/\(source: chat\)\n- 2026-12-12 Sent the invoices \(source: chat\) \^l[0-9a-z]{6}\n$/);
  expect(readdirSync(home)).toEqual(['audit.jsonl']);
});

test.each([
  ['a running process', process.pid, hostname(), `process ${process.pid} on ${hostname()}`],
  ['another host', 999_999_999, 'elsewhere', 'process 999999999 on elsewhere'],
])('stale lock: a live lock of %s waits, then fails by name', async (_, pid, host, who) => {
  holder(pid, host);
  const lock = readFileSync(lockFile());
  const start = Date.now();
  await expect(append(home, read(vault, path), [log], { client: 'test', wait: 300 }))
    .rejects.toThrow(new LockError(`the vault lock ${lockFile()} is held by ${who}; remove it if no write runs`));
  expect(Date.now() - start).toBeGreaterThanOrEqual(300);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(readFileSync(lockFile())).toEqual(lock);
});

test('stale lock: a live lock released while waiting is taken', async () => {
  holder(process.pid);
  setTimeout(() => unlinkSync(lockFile()), 200);
  await append(home, read(vault, path), [log], { client: 'test', wait: 5000 });
  expect(readFileSync(note, 'utf8')).toMatch(/\^l[0-9a-z]{6}\n$/);
  expect(readdirSync(home)).toEqual(['audit.jsonl']);
});

test.each<[string, Addition]>([
  ['a line break', { kind: 'log', text: '- 2026-12-12 a (source: chat)\n## Rules' }],
  ['a block id', { kind: 'task', text: '- [ ] a (source: chat) ^t1' }],
  ['no source', { kind: 'log', text: '- 2026-12-12 a' }],
  ['an indent', { kind: 'log', text: '  - 2026-12-12 a (source: chat)' }],
  ['trailing blanks', { kind: 'log', text: '- 2026-12-12 a (source: chat) ' }],
  ['no list line', { kind: 'log', text: '## Log (source: chat)' }],
  ['a code fence', { kind: 'log', text: '- ```js (source: chat)' }],
  ['an ordered marker', { kind: 'log', text: '2. 2026-12-12 a (source: chat)' }],
  ['a lone surrogate', { kind: 'log', text: '- 2026-12-12 a\ud83d (source: chat)' }],
  ['a meeting as a list line', { kind: 'meeting', text: '- 10:00 Sync (source: chat)' }],
  ['a meeting at level 2', { kind: 'meeting', text: '## 10:00 Sync' }],
  ['a meeting with a block id', { kind: 'meeting', text: '### 10:00 Sync ^m1' }],
  ['an unknown kind', { kind: 'note' as Kind, text: '- 2026-12-12 a (source: chat)' }],
])('refuses a line with %s', async (_, addition) => {
  await expect(append(home, read(vault, path), [log, addition], { client: 'test' })).rejects.toThrow();
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(readdirSync(home)).toEqual([]);
});

test.each([
  ['a front matter that never closes', '---\ndate: 2026-12-01\n\n## Log\n', /front matter is broken/],
  ['a code block that never closes', '# Billing\n\n```\n## Log\n', /code block that never closes/],
  ['a code block that never closes in the last section', '## Log\n\n- a (source: chat)\n\n```\ncode\n', /code block/],
])('refuses a note with %s', async (_, text, error) => {
  writeFileSync(note, text);
  await expect(append(home, read(vault, path), [log], { client: 'test' })).rejects.toThrow(error);
  expect(readFileSync(note, 'utf8')).toBe(text);
});

test('refuses a read-only note', async () => {
  chmodSync(note, 0o444);
  await expect(append(home, read(vault, path), [log], { client: 'test' })).rejects.toThrow(`${path} is read-only`);
  expect(readFileSync(note, 'utf8')).toBe(plain);
  expect(statSync(note).mode & 0o777).toBe(0o444);
  expect(readdirSync(home)).toEqual([]);
});

test.each([
  ['../outside.md', /not a note path/],
  ['/etc/hosts.md', /not a note path/],
  ['.obsidian/app.md', /not a note path/],
  ['projects//billing.md', /not a note path/],
  ['projects/billing.txt', /not a note path/],
  ['projects/missing.md', /ENOENT/],
  ['link.md', /symbolic link/],
  ['hard.md', /one link/],
  ['out/note.md', /outside the vault/],
  ['latin1.md', /UTF-8/],
])('refuses to read %s', (bad, error) => {
  symlinkSync(note, join(vault, 'link.md'));
  mkdirSync(join(dir, 'out'));
  writeFileSync(join(dir, 'out', 'note.md'), plain);
  symlinkSync(join(dir, 'out'), join(vault, 'out'));
  writeFileSync(join(vault, 'other.md'), plain);
  linkSync(join(vault, 'other.md'), join(vault, 'hard.md'));
  writeFileSync(join(vault, 'latin1.md'), Buffer.from('- caf\xe9 (source: chat)\n', 'latin1'));
  expect(() => read(vault, bad)).toThrow(error);
});

test('replace keeps file metadata across writes', async () => {
  chmodSync(note, 0o640);
  if (process.platform === 'darwin') {
    const past = new Date('2020-01-02T03:04:05.000Z');
    // Lower birth time via utimes, then rewrite so mtime is current while birth time stays in 2020.
    utimesSync(note, past, past);
    writeFileSync(note, plain);
    expect(spawnSync('xattr', ['-w', 'com.second-brain.test', 'tag-value', note]).status).toBe(0);
    expect(spawnSync('chmod', ['+a', 'everyone allow read', note]).status).toBe(0);
    await append(home, read(vault, path), [log], { client: 'test' });
    const afterAppend = statSync(note, { bigint: true });
    expect(Number(afterAppend.mode & 0o777n)).toBe(0o640);
    expect(afterAppend.birthtimeMs).toBe(BigInt(past.getTime()));
    expect(afterAppend.mtimeMs).toBeGreaterThan(BigInt(past.getTime()));
    expect(spawnSync('xattr', ['-p', 'com.second-brain.test', note], { encoding: 'utf8' }).stdout.trim()).toBe('tag-value');
    expect(spawnSync('ls', ['-le', note], { encoding: 'utf8' }).stdout).toContain('everyone allow read');

    // An empty replace keeps the 2020 birth time and still advances mtime past 2020.
    await forget(home, vault, {
      notes: [{ note: path, snapshot: read(vault, path), text: '', notes: 1, mentions: 1 }], texts: [],
    }, { client: 'test' });
    expect(read(vault, path).text).toBe('');
    const afterEmpty = statSync(note, { bigint: true });
    expect(Number(afterEmpty.mode & 0o777n)).toBe(0o640);
    expect(afterEmpty.birthtimeMs).toBe(BigInt(past.getTime()));
    expect(afterEmpty.mtimeMs).toBeGreaterThan(BigInt(past.getTime()));
    expect(spawnSync('xattr', ['-p', 'com.second-brain.test', note], { encoding: 'utf8' }).stdout.trim()).toBe('tag-value');
    expect(spawnSync('ls', ['-le', note], { encoding: 'utf8' }).stdout).toContain('everyone allow read');
    return;
  }

  let hasXattr = false;
  let hasAcl = false;
  const aclUid = process.getuid?.() === 0 ? 1 : 0;
  if (process.platform === 'linux') {
    hasXattr = spawnSync('python3', ['-c', 'import os, sys; os.setxattr(sys.argv[1], "user.second_brain", b"tag-value")', note]).status === 0;
    hasAcl = spawnSync('setfacl', ['-m', `u:${aclUid}:r--`, note]).status === 0;
  }
  await append(home, read(vault, path), [log], { client: 'test' });
  expect(statSync(note).mode & 0o777).toBe(0o640);
  if (hasXattr) {
    const got = spawnSync('python3', ['-c', 'import os, sys; print(os.getxattr(sys.argv[1], "user.second_brain").decode())', note], { encoding: 'utf8' });
    expect([got.status, got.stdout.trim()]).toEqual([0, 'tag-value']);
  }
  if (hasAcl) {
    const acl = spawnSync('getfacl', ['-n', '-p', note], { encoding: 'utf8' });
    expect([acl.status, acl.stdout]).toEqual([0, expect.stringContaining(`user:${aclUid}:r--`)]);
  }
});

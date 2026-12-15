import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { applyPlan, applyWeekly, duplicates, localDate, transcripts } from '../src/index.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
// A scratch config folder, vault and templates folder per test, and a git identity and config of their own.
let dir: string;
let vault: string;
let home: string;
let templates: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'daily-')));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  templates = join(dir, 'templates');
  for (const folder of ['projects', 'daily', 'inbox/web-shop', 'archive', 'people', 'research']) mkdirSync(join(vault, folder), { recursive: true });
  mkdirSync(home);
  mkdirSync(templates);
  cpSync(join(repo, 'templates/core.md'), join(templates, 'core.md'));
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const git = (...args: string[]) => spawnSync('git', ['-C', vault, ...args], { encoding: 'utf8' });
const run = async (plan: unknown) => {
  const out: string[] = [];
  for await (const line of applyPlan(home, vault, {}, templates, plan, '2026-12-14', { client: 'test' })) out.push(String(line));
  return out;
};

test('daily through gateway: each record line of a plan has a block id and its source, and the plan is one commit whose subject holds every id and no inbox file name, its archive moves one empty commit', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/web-shop/call-notes.txt'), 'Call Sam.\n');
  writeFileSync(join(vault, 'inbox/secret-plans.eml'), 'Subject: plans\n\nThe plan.\n');
  expect(git('init', '-q').status).toBe(0);
  expect(git('add', '-A').status).toBe(0);
  expect(git('commit', '-qm', 'init').status).toBe(0);
  await run({
    files: [
      { file: 'web-shop/call-notes.txt', source: 'file web-shop/call-notes.txt 2026-12-14', add: [
        { note: 'projects/web-shop.md', heading: 'Tasks', lines: ['- [ ] Call Sam'] },
        { note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-14 Sam called'] },
      ] },
      { file: 'secret-plans.eml', source: 'mail 2026-12-14 "plans"', meetings: [{ date: '2026-12-14', time: '09:30', title: 'Plans', lines: ['- Agreed on the plan'] }] },
    ],
  });
  const ids = /^(- \[ \] Call Sam \(source: file web-shop\/call-notes\.txt 2026-12-14\) \^(t[0-9a-z]{6})|- 2026-12-14 Sam called \(source: file web-shop\/call-notes\.txt 2026-12-14\) \^(l[0-9a-z]{6}))$/gm;
  const project = readFileSync(join(vault, 'projects/web-shop.md'), 'utf8');
  const found = [...project.matchAll(ids)].map((m) => m[2] ?? m[3]);
  expect(found).toHaveLength(2);
  const day = readFileSync(join(vault, 'daily/2026-12-14.md'), 'utf8');
  const meeting = /^### 09:30 Plans \^(m[0-9a-z]{6})$/m.exec(day)?.[1];
  expect(day).toContain('\n- Agreed on the plan (source: mail 2026-12-14 "plans")\n');
  // The plan's notes in one commit, then one empty commit for its archive moves, which names no inbox file or folder,
  // then the review; the archived files stay out of git.
  const subjects = git('log', '--format=%s').stdout.trim().split('\n');
  expect(subjects.slice(0, 2)).toEqual(['test: view daily/2026-12-14.md', 'test: move 2 inbox files to archive/2026-12-14']);
  expect(subjects).toHaveLength(4);
  expect(git('show', '--name-only', '--format=', 'HEAD~1').stdout.trim()).toBe('');
  expect(git('ls-files', 'archive').stdout).toBe('');
  expect(git('show', '--name-only', '--format=', 'HEAD~2').stdout.trim().split('\n').sort()).toEqual(['daily/2026-12-14.md', 'projects/web-shop.md']);
  const subject = subjects[2];
  expect(subject).not.toMatch(/call-notes|secret-plans/);
  expect(/^test: plan (.+) in /.exec(subject)?.[1].split(' ').sort()).toEqual([...found, meeting].sort());
  // Each filed file's hash with its inbox path before its archive move, and with its archived path after.
  expect(readFileSync(join(home, 'filed-hashes.txt'), 'utf8')).toMatch(new RegExp('^([0-9a-f]{64})\tinbox/web-shop/call-notes\\.txt\n\\1\tarchive/2026-12-14/web-shop/call-notes\\.txt\n' +
    '([0-9a-f]{64})\tinbox/secret-plans\\.eml\n\\2\tarchive/2026-12-14/secret-plans\\.eml\n$'));
});

test('a run whose move commit fails reports it, and its archived hash row is stored, so the content is not filed twice', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'Same\n');
  expect(git('init', '-q').status).toBe(0);
  expect(git('commit', '-q', '--allow-empty', '-m', 'init').status).toBe(0);
  // A git lock held by another client.
  writeFileSync(join(vault, '.git/index.lock'), '');
  const out: string[] = [];
  const plan = { files: [{ file: 'a.txt', source: 'file a.txt 2026-12-14' }] };
  await expect((async () => {
    for await (const line of applyPlan(home, vault, {}, templates, plan, '2026-12-14', { client: 'test' })) out.push(String(line));
  })()).rejects.toThrow(/not committed/);
  expect(out.slice(0, 2)).toEqual(['archived a.txt to archive/2026-12-14/a.txt', expect.stringMatching(/^Error: 1 inbox file moved but not committed: git commit failed/)]);
  expect(readFileSync(join(home, 'filed-hashes.txt'), 'utf8')).toMatch(/^([0-9a-f]{64})\tinbox\/a\.txt\n\1\tarchive\/2026-12-14\/a\.txt\n$/);
});

test('a move that stops the run leaves the files moved before it their commit', { skip: process.getuid?.() === 0 }, async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'A\n');
  mkdirSync(join(vault, 'inbox/w'));
  writeFileSync(join(vault, 'inbox/w/b.txt'), 'B\n');
  // A folder that takes no file, so the second move fails.
  mkdirSync(join(vault, 'archive/2026-12-14/w'), { recursive: true });
  chmodSync(join(vault, 'archive/2026-12-14/w'), 0o500);
  expect(git('init', '-q').status).toBe(0);
  expect(git('commit', '-q', '--allow-empty', '-m', 'init').status).toBe(0);
  try {
    await expect(run({ files: [{ file: 'a.txt', source: 'file a.txt 2026-12-14' }, { file: 'w/b.txt', source: 'file b.txt 2026-12-14' }] })).rejects.toThrow(/EACCES/);
  } finally {
    chmodSync(join(vault, 'archive/2026-12-14/w'), 0o700);
  }
  expect(existsSync(join(vault, 'archive/2026-12-14/a.txt'))).toBe(true);
  expect(git('log', '--format=%s').stdout.trim().split('\n')).toEqual(['test: move 1 inbox file to archive/2026-12-14', 'init']);
});

// Every file of the vault but .git, with its bytes as text.
const snapshot = () => Object.fromEntries(readdirSync(vault, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && !relative(vault, e.parentPath).split('/').includes('.git'))
  .map((e) => [relative(vault, join(e.parentPath, e.name)), readFileSync(join(e.parentPath, e.name), 'utf8')]));

test('bad entry after a good one: a plan whose second file entry breaks the plan check writes and moves nothing', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'a');
  writeFileSync(join(vault, 'inbox/b.txt'), 'b');
  const before = snapshot();
  await expect(run({
    files: [
      { file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 A'] }] },
      { file: 'b.txt', source: 'file b.txt 2026-12-06', add: [{ note: 'projects/../x.md', heading: 'Log', lines: ['- 2026-12-06 B'] }] },
    ],
  })).rejects.toThrow(/note must be/);
  expect(snapshot()).toEqual(before);
});

test('the weekly command writes only the weekly status, once, and moves no inbox file', async () => {
  writeFileSync(join(vault, 'inbox/call.txt'), 'Call Sam.\n');
  writeFileSync(join(vault, 'daily/2026-12-14.md'), '# 2026-12-14\n\nMy own note.\n');
  const win = '- Shipped the checkout (source: chat)';
  expect(await applyWeekly(home, vault, { weekly: [win] }, '2026-12-14', { client: 'test' })).toEqual(['weekly status in daily/2026-12-14.md']);
  expect(await applyWeekly(home, vault, { weekly: [win] }, '2026-12-14', { client: 'test' })).toEqual([]);
  expect(readFileSync(join(vault, 'daily/2026-12-14.md'), 'utf8')).toBe(`# 2026-12-14\n\nMy own note.\n\n## Weekly status\n\n${win}\n`);
  expect(readdirSync(join(vault, 'inbox'))).toEqual(['call.txt', 'web-shop']);
  expect(readdirSync(join(vault, 'archive'))).toEqual([]);
});

test('the duplicates list goes on past an unreadable file', { skip: process.getuid?.() === 0 }, () => {
  writeFileSync(join(vault, 'inbox/a.txt'), 'same\n');
  writeFileSync(join(vault, 'inbox/b.txt'), 'locked\n');
  writeFileSync(join(vault, 'inbox/c.txt'), 'same\r\n');
  chmodSync(join(vault, 'inbox/b.txt'), 0o000);
  const out = [...duplicates(home, vault)].map((line) => (line instanceof Error ? `error: ${line.message.split(':')[0]}` : line));
  expect(out).toEqual(['error: b.txt not checked', '["c.txt","inbox/a.txt"]']);
});

test('transcript lookup: a pointer without a path whose transcript is found is listed, other pointers and JSON are not', () => {
  const claude = join(dir, 'claude');
  mkdirSync(join(claude, 'projects/-work-web-shop'), { recursive: true });
  writeFileSync(join(claude, 'projects/-work-web-shop/s1.jsonl'), '{}\n');
  vi.stubEnv('CLAUDE_CONFIG_DIR', claude);
  const pointer = (id: string, path: string | null) => JSON.stringify({ agent: 'claude-code', project: 'web-shop', session_id: id, transcript_path: path, ended_at: '2026-12-06T17:30:00.000Z' });
  writeFileSync(join(vault, 'inbox/session-a.json'), pointer('s1', null));
  writeFileSync(join(vault, 'inbox/session-b.json'), pointer('s2', null));
  writeFileSync(join(vault, 'inbox/session-c.json'), pointer('s1', '/elsewhere/s1.jsonl'));
  writeFileSync(join(vault, 'inbox/data.json'), '{"rows": []}');
  writeFileSync(join(vault, 'inbox/broken.json'), '{');
  expect([...transcripts(vault)]).toEqual([JSON.stringify(['session-a.json', join(claude, 'projects/-work-web-shop/s1.jsonl')])]);
});

test('a plan names an inbox file the archive move would refuse: the plan is refused before any write', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/a\\b.txt'), 'a');
  writeFileSync(join(vault, 'inbox/c.txt'), 'c');
  const before = snapshot();
  const add = [{ note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 A'] }];
  await expect(run({ files: [{ file: 'c.txt', source: 'file c.txt 2026-12-06', add }, { file: 'a\\b.txt', source: 'file a.txt 2026-12-06', add }] }))
    .rejects.toThrow(/cannot move to the archive/);
  expect(snapshot()).toEqual(before);
});

test('in roles mode the review copies a due task as written, also one that names a person without a group label', async () => {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, people: 'roles' }));
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(join(vault, 'people/Jane Doe.md'), '# Jane Doe\n');
  const task = '- [ ] Call Jane Doe [due:: 2026-12-01] (source: chat 2026-11-20)';
  writeFileSync(join(vault, 'projects/web-shop.md'), `# web-shop\n\n## Tasks\n${task}\n`);
  writeFileSync(join(vault, 'inbox/a.txt'), 'a');
  const out = await run({ files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 A'] }] }] });
  expect(out).toContain('review in daily/2026-12-14.md');
  expect(readFileSync(join(vault, 'daily/2026-12-14.md'), 'utf8')).toContain('\n### Tasks\n\n- Overdue 2026-12-01: Call Jane Doe (source: [web-shop](<../projects/web-shop.md>))\n');
});

test('a conflict names a note of the vault or of the plan: a made-up note is refused before any write', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Clients\nSkip: acmecorp\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'a');
  const before = snapshot();
  await expect(run({
    files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 A'] }] }],
    conflicts: [{ note: 'acmecorp contract.md', rule: 'Clients' }],
  })).rejects.toThrow(/no note of the vault or of this plan/);
  expect(snapshot()).toEqual(before);
});

test('screen drops the line: a note the plan creates whose name breaks a rule is not created, nor its Home.md entry, and the message names no note', async () => {
  // A Skip line: term, as a Skip: term in a file's line skips the file whole; the second rule matches only the folder
  // project's path, as its Home.md entry holds it.
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Clients\nSkip line: acmecorp\n\n### Folder\nSkip: clientx/\n');
  writeFileSync(join(vault, 'Home.md'), '# Home\n\n## Tasks by project\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'a');
  const out = await run({
    files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add: [
      { note: 'projects/acmecorp-billing.md', heading: 'Log', lines: ['- 2026-12-06 Kickoff'] },
      { note: 'projects/clientx/clientx.md', heading: 'Log', lines: ['- 2026-12-06 Started'] },
      { note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 Shipped'] },
    ] }],
  });
  expect(out.filter((line) => line.startsWith('Error: '))).toEqual([
    'Error: a new note was left out by the rule "Clients"', 'Error: a new note was left out by the rule "Folder"',
  ]);
  expect(out.join('\n')).not.toMatch(/acmecorp|clientx/i);
  expect(existsSync(join(vault, 'projects/acmecorp-billing.md'))).toBe(false);
  expect(existsSync(join(vault, 'projects/clientx'))).toBe(false);
  expect(readFileSync(join(vault, 'Home.md'), 'utf8')).toBe('# Home\n\n## Tasks by project\n');
  expect(readFileSync(join(vault, 'projects/web-shop.md'), 'utf8')).toMatch(/^# web-shop\n\n## Log\n\n- 2026-12-06 Shipped \(source: file a\.txt 2026-12-06\) \^l[0-9a-z]{6}\n$/);
  expect(existsSync(join(vault, 'inbox/a.txt'))).toBe(false);
});

test('a plan line over 4000 characters is refused before any write; one of 4000 is taken', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'a');
  const before = snapshot();
  const plan = (line: string) => ({ files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note: 'projects/web-shop.md', heading: 'Log', lines: [line] }] }] });
  await expect(run(plan(`- 2026-12-06 ${'a'.repeat(3988)}`))).rejects.toThrow('files[0].add[0].lines[0] holds 4001 characters: at most 4000');
  expect(snapshot()).toEqual(before);
  expect(await run(plan(`- 2026-12-06 ${'a'.repeat(3987)}`))).toContain('added a.txt to projects/web-shop.md');
});

test('daily run skips a line: a conflict line the screen finds as the review writes it is left out, and the run files the rest', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Sources\nSkip: (source: rules.md)\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'a');
  const out = await run({
    files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 A'] }] }],
    conflicts: [{ note: 'projects/web-shop.md', rule: 'Made-up rule' }],
    weekly: ['- Shipped the rules (source: rules.md)'],
  });
  // One for the weekly line, one for the review's; with no weekly line left, the run does not say it wrote one.
  expect(out.filter((line) => line.startsWith('Error: '))).toEqual(Array(2).fill('Error: a line for daily/2026-12-14.md was left out by the rule "Sources"'));
  expect(out.filter((line) => line.startsWith('weekly status'))).toEqual([]);
  expect(out).toContain('review in daily/2026-12-14.md');
  expect(readFileSync(join(vault, 'projects/web-shop.md'), 'utf8')).toContain('- 2026-12-06 A (source: file a.txt 2026-12-06)');
  const day = readFileSync(join(vault, 'daily/2026-12-14.md'), 'utf8');
  expect(day).toContain('### Possible rule conflicts\n\n\n');
  expect(day).not.toContain('Made-up rule');
  expect(day).not.toContain('## Weekly status');
});

test('an inbox file that changed after the plan was checked stays in inbox/, and the run goes on', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'a');
  writeFileSync(join(vault, 'inbox/b.txt'), 'b');
  const add = [{ note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 A'] }];
  const out: string[] = [];
  for await (const line of applyPlan(home, vault, {}, templates, {
    files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add }, { file: 'b.txt', source: 'file b.txt 2026-12-06', add: [{ ...add[0], lines: ['- 2026-12-06 B'] }] }],
  }, '2026-12-14', { client: 'test' })) {
    out.push(String(line));
    if (String(line) === 'added a.txt to projects/web-shop.md') writeFileSync(join(vault, 'inbox/a.txt'), 'a, revised');
  }
  expect(out).toContain('ConflictError: inbox/a.txt changed after the plan was checked, so it stays in inbox/ for a new plan');
  expect(out).toContain('archived b.txt to archive/2026-12-14/b.txt');
  expect(out).toContain('review in daily/2026-12-14.md');
  expect(readFileSync(join(vault, 'inbox/a.txt'), 'utf8')).toBe('a, revised');
  expect(readdirSync(join(vault, 'archive/2026-12-14'))).toEqual(['b.txt']);
});

// A GitHub token built from parts, so no scanner takes it for a real one.
const token = ['ghp', 'Zq7Xw3Kp9Rt2Vm5Ny8Lb4Hc6Jd1Fg0SaEZq7'].join('_');

test('daily run skips a file: a Skip: term in a line of a file skips it whole in any format, and its duplicate; Skip line: and a secret leave out their line', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Clients\nSkip: acmecorp\n\n### Pay\nSkip line: salary\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  // UTF-16, as Outlook stores a .msg: the inbox screen reads no term in it.
  const msg = Buffer.from('Deal notes', 'utf16le');
  writeFileSync(join(vault, 'inbox/a.msg'), msg);
  writeFileSync(join(vault, 'inbox/c.msg'), msg);
  writeFileSync(join(vault, 'inbox/b.txt'), 'b');
  const out = await run({
    files: [
      { file: 'a.msg', source: 'file a.msg 2026-12-06', add: [
        { note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 Deal with acmecorp', '- 2026-12-06 Deal signed'] },
        { note: 'projects/deals.md', heading: 'Log', lines: ['- 2026-12-06 Deal opened'] },
      ] },
      { file: 'b.txt', source: 'file b.txt 2026-12-06', add: [
        { note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 Shipped', '- 2026-12-06 Talked salary', `- 2026-12-06 Token ${token}`] },
      ] },
      { file: 'c.msg', duplicate: true },
    ],
    conflicts: [{ note: 'projects/deals.md', rule: 'Clients' }],
  });
  expect(out.filter((line) => /^(added|skipped|archived|Error)/.test(line))).toEqual([
    'added b.txt to projects/web-shop.md',
    'Error: a line for projects/web-shop.md was left out by the rule "Pay"',
    'Error: a line for projects/web-shop.md was left out by the rule "secret: GitHub token"',
    'skipped a.msg by the rule "Clients"',
    'archived b.txt to archive/2026-12-14/b.txt',
    'skipped c.msg by the rule "Clients"',
  ]);
  expect(readFileSync(join(vault, 'projects/web-shop.md'), 'utf8')).toMatch(/^# web-shop\n\n## Log\n\n- 2026-12-06 Shipped \(source: file b\.txt 2026-12-06\) \^l[0-9a-z]{6}\n$/);
  expect(existsSync(join(vault, 'projects/deals.md'))).toBe(false);
  expect(readdirSync(join(vault, 'inbox/skipped')).sort()).toEqual(['a.msg', 'c.msg']);
  expect(readFileSync(join(vault, 'inbox/skipped/a.msg'))).toEqual(msg);
  expect(readdirSync(join(vault, 'inbox')).sort()).toEqual(['skipped', 'web-shop']);
  expect(readFileSync(join(vault, 'skipped.log'), 'utf8')).toBe(`${localDate()}\ta.msg\tClients\n${localDate()}\tc.msg\tClients\n`);
  const day = readFileSync(join(vault, 'daily/2026-12-14.md'), 'utf8');
  expect(day).not.toContain('deals');
  expect(day).not.toContain('a.msg');
  const said = [out.join('\n'), day].join('\n');
  for (const text of ['acmecorp', 'Deal', 'salary', token]) expect(said).not.toContain(text);
});

test('daily run skips a file: a new note only a skipped file writes gets no Home.md entry, and a weekly line with it as source stays out', async () => {
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Clients\nSkip: acmecorp\n');
  writeFileSync(join(vault, 'Home.md'), '# Home\n\n## Tasks by project\n');
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  writeFileSync(join(vault, 'inbox/d.msg'), Buffer.from('Kickoff', 'utf16le'));
  writeFileSync(join(vault, 'inbox/e.txt'), 'e');
  writeFileSync(join(vault, 'inbox/f.msg'), Buffer.from('Contract', 'utf16le'));
  const out = await run({
    files: [
      { file: 'd.msg', source: 'file d.msg 2026-12-06', add: [{ note: 'projects/kickoff.md', heading: 'Log', lines: ['- 2026-12-06 Kickoff with acmecorp'] }] },
      { file: 'e.txt', source: 'file e.txt 2026-12-06', add: [{ note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 Shipped'] }] },
      // Only the first line of the note it creates holds the term: the file is skipped, its web-shop line too.
      { file: 'f.msg', source: 'file f.msg 2026-12-06', add: [
        { note: 'projects/acmecorp.md', heading: 'Log', lines: ['- 2026-12-06 Contract signed'] },
        { note: 'projects/web-shop.md', heading: 'Log', lines: ['- 2026-12-06 Price raised'] },
      ] },
    ],
    weekly: ['- Kickoff planned (source: [[Kickoff]])', '- Shipped the shop (source: [[web-shop]])'],
    visibility: ['- Kickoff went well (source: [[kickoff|the kickoff]]; goals.md)'],
  });
  expect(out.filter((line) => /^(added|skipped|Tasks embed|Error|weekly)/.test(line))).toEqual([
    'Error: a line for daily/2026-12-14.md was left out by the rule "Clients"',
    'Error: a line for daily/2026-12-14.md was left out by the rule "Clients"',
    'added e.txt to projects/web-shop.md',
    'weekly status in daily/2026-12-14.md',
    'skipped d.msg by the rule "Clients"',
    'skipped f.msg by the rule "Clients"',
  ]);
  expect(readFileSync(join(vault, 'Home.md'), 'utf8')).toBe('# Home\n\n## Tasks by project\n');
  expect(existsSync(join(vault, 'projects/kickoff.md'))).toBe(false);
  expect(existsSync(join(vault, 'projects/acmecorp.md'))).toBe(false);
  expect(readFileSync(join(vault, 'projects/web-shop.md'), 'utf8')).toMatch(/^# web-shop\n\n## Log\n\n- 2026-12-06 Shipped \(source: file e\.txt 2026-12-06\) \^l[0-9a-z]{6}\n$/);
  expect(readdirSync(join(vault, 'inbox/skipped')).sort()).toEqual(['d.msg', 'f.msg']);
  const day = readFileSync(join(vault, 'daily/2026-12-14.md'), 'utf8');
  expect(day).toContain('## Weekly status\n\n- Shipped the shop (source: [[web-shop]])\n');
  expect(day).not.toMatch(/kickoff/i);
});

import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { applyPlan, applyWeekly, duplicates, transcripts } from '../src/index.ts';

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

test('daily through gateway: each record line of a plan has a block id and its source, and the plan is one commit whose audit line holds every id and no file name', async () => {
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
  // The plan's notes in one commit, the review in a second.
  expect(git('log', '--format=%s').stdout.trim().split('\n')).toHaveLength(3);
  expect(git('show', '--name-only', '--format=', 'HEAD~1').stdout.trim().split('\n').sort()).toEqual(['daily/2026-12-14.md', 'projects/web-shop.md']);
  const audit = readFileSync(join(home, 'audit.jsonl'), 'utf8');
  const plan = audit.split('\n').filter(Boolean).map((line) => JSON.parse(line)).find((record) => record.op === 'plan');
  expect([...plan.ids].sort()).toEqual([...found, meeting].sort());
  // Neither the audit log nor a journal names a file or a note.
  expect(audit).not.toMatch(/call-notes|secret-plans|web-shop|daily\//);
  expect(readFileSync(join(home, 'filed-hashes.txt'), 'utf8')).toMatch(/^[0-9a-f]{64}\tarchive\/2026-12-14\/web-shop\/call-notes\.txt\n[0-9a-f]{64}\tarchive\/2026-12-14\/secret-plans\.eml\n$/);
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
  // The second rule matches only the folder project's path, as its Home.md entry holds it.
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Clients\nSkip: acmecorp\n\n### Folder\nSkip: clientx/\n');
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
  const audit = readFileSync(join(home, 'audit.jsonl'), 'utf8');
  expect(audit).toContain('"blocked":"Clients"');
  expect(audit).toContain('"blocked":"Folder"');
  expect(audit).not.toMatch(/acmecorp|clientx/i);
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

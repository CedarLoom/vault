import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { moveFile, writeNotes } from '../src/gateway.ts';

// A scratch config folder and vault per test, and a git identity and config of their own: never the real ones.
let dir: string;
let vault: string;
let home: string;
const options = { client: 'test' };

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'writes-')));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  for (const folder of ['projects', 'daily', 'inbox', 'archive', 'people']) mkdirSync(join(vault, folder), { recursive: true });
  mkdirSync(home);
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

const at = (path: string) => join(vault, path);
const git = (...args: string[]) => spawnSync('git', ['-C', vault, ...args], { encoding: 'utf8' });
// Every file of the vault with its bytes, .git aside.
function tree() {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(vault, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !path.includes('/.git/')) out[path] = readFileSync(path, 'utf8');
  }
  return out;
}

test('view heading refused: a view writes only its fixed headings of a daily or people note, and lines of its form', async () => {
  writeFileSync(at('projects/billing.md'), '# billing\n');
  writeFileSync(at('daily/2026-12-14.md'), '# 2026-12-14\n');
  const before = tree();
  const refused: [Parameters<typeof writeNotes>[3][number], RegExp][] = [
    [{ note: 'projects/billing.md', kind: 'view', view: 'Review', lines: ['### Tasks'] }, /goes into a daily note/],
    [{ note: 'daily/2026-12-14.md', kind: 'view', view: 'Working with', lines: ['- Sam (source: chat)'] }, /goes into a people note/],
    [{ note: 'daily/2026-12-14.md', kind: 'view', view: 'Tasks' as 'Review', lines: ['- x'] }, /no view under the heading Tasks/],
    [{ note: 'daily/2026-12-14.md', kind: 'view', view: 'Review', lines: ['## Other'] }, /not of its form/],
    [{ note: 'daily/2026-12-14.md', kind: 'view', view: 'Health', lines: ['```'] }, /not of its form/],
    [{ note: 'daily/2026-12-14.md', kind: 'view', view: 'Weekly status', lines: ['- [ ] A task (source: chat)'] }, /not of its form/],
    [{ note: 'daily/2026-12-14.md', kind: 'view', view: 'Weekly status', lines: ['- Shipped'] }, /not of its form/],
  ];
  for (const [write, message] of refused) await expect(writeNotes(home, vault, 'view', [write], options), write.view).rejects.toThrow(message);
  expect(tree()).toEqual(before);
  expect(readdirSync(home)).toEqual([]);

  await writeNotes(home, vault, 'view', [{ note: 'daily/2026-12-14.md', kind: 'view', view: 'Weekly status', lines: ['- Shipped (source: [[billing]])'] }], options);
  await writeNotes(home, vault, 'view', [{ note: 'daily/2026-12-14.md', kind: 'view', view: 'Weekly status', lines: ['- Shipped (source: [[billing]])'] }], options);
  expect(readFileSync(at('daily/2026-12-14.md'), 'utf8')).toBe('# 2026-12-14\n\n## Weekly status\n\n- Shipped (source: [[billing]])\n');
});

// rules.md as a new vault has it, with one rule of the user.
const rulesMd = '# Rules\n\nIntro.\n\n## Employer rules\n\n## Your rules\n\n### Pay\nSkip line: salary\n';
const employer = (lines: string[], under?: string, note = 'rules.md') =>
  writeNotes(home, vault, 'view', [{ note, kind: 'view', view: 'Employer rules', lines, ...(under !== undefined && { under }) }], options);

test('employer rules view: lines land under ## Employer rules or its subsection, each once as written, and ## Your rules stays', async () => {
  writeFileSync(at('rules.md'), `\uFEFF${rulesMd}`);
  await employer(['Noted.', 'Noted.']);
  await employer(['- Notes may stay on the laptop. (source: IT policy, 3, read 2026-12-08)'], 'May store');
  await employer(['- Notes may stay on the laptop.'], 'May store');
  await employer(['Noted.']);
  await employer(['- IT policy: it.pdf, read 2026-12-08  '], 'Sources');
  await employer(['- IT policy: it.pdf, read 2026-12-08  '], 'Sources');
  expect(readFileSync(at('rules.md'), 'utf8')).toBe('\uFEFF# Rules\n\nIntro.\n\n## Employer rules\n\nNoted.\n\n### May store\n\n' +
    '- Notes may stay on the laptop. (source: IT policy, 3, read 2026-12-08)\n- Notes may stay on the laptop.\n\n' +
    '### Sources\n\n- IT policy: it.pdf, read 2026-12-08  \n\n## Your rules\n\n### Pay\nSkip line: salary\n');

  await expect(employer(['- Salary data stays in HR.'], 'May not store')).rejects.toThrow('refused by the rule "Pay" in rules.md');
  // Without ## Employer rules, the section goes just above ## Your rules, or at the note's end without either.
  writeFileSync(at('rules.md'), '# Rules\n\nIntro.\n## Your rules\n\n### Pay\nSkip line: salary\n');
  await employer(['- x']);
  expect(readFileSync(at('rules.md'), 'utf8')).toBe('# Rules\n\nIntro.\n\n## Employer rules\n\n- x\n\n## Your rules\n\n### Pay\nSkip line: salary\n');
  writeFileSync(at('rules.md'), '## Your rules\nSkip: pay\n');
  await employer(['- x']);
  expect(readFileSync(at('rules.md'), 'utf8')).toBe('## Employer rules\n\n- x\n\n## Your rules\nSkip: pay\n');
  writeFileSync(at('rules.md'), '# Rules\n\n## Your rules\n');
  await employer(['- x']);
  expect(readFileSync(at('rules.md'), 'utf8')).toBe('# Rules\n\n## Employer rules\n\n- x\n\n## Your rules\n');
  writeFileSync(at('rules.md'), '# Rules\n\n## No notes from #payroll\nSkip: #payroll\n');
  await employer(['- y'], 'Sources');
  expect(readFileSync(at('rules.md'), 'utf8')).toBe('# Rules\n\n## No notes from #payroll\nSkip: #payroll\n\n## Employer rules\n\n### Sources\n\n- y\n');
  writeFileSync(at('goals.md'), '---\ntags: [work]\n---\n# Goals\n\nIntro.\n');
  const criteria = (lines: string[]) =>
    writeNotes(home, vault, 'view', [{ note: 'goals.md', kind: 'view', view: 'Review criteria', lines, under: 'Levels' }], options);
  await criteria(['Target: Staff Engineer II', 'Target: Staff Engineer II']);
  await criteria(['Target: Staff Engineer']);
  expect(readFileSync(at('goals.md'), 'utf8')).toBe('---\ntags: [work]\n---\n# Goals\n\nIntro.\n\n## Review criteria\n\n### Levels\n\nTarget: Staff Engineer II\nTarget: Staff Engineer\n');
  // CRLF rows, a byte order mark before the first heading and a heading with a trailing tab still find the section.
  writeFileSync(at('goals.md'), '\uFEFF## Review criteria\t\r\n\r\n### Levels\r\n\r\nA\r\n\r\n## Other\r\n');
  await criteria(['B']);
  await criteria(['B']);
  expect(readFileSync(at('goals.md'), 'utf8')).toBe('\uFEFF## Review criteria\t\r\n\r\n### Levels\r\n\r\nA\r\nB\n\r\n## Other\r\n');
});

test('employer rules view refused: a rule line, a heading or block id, another note or subsection, a note whose headings read two ways', async () => {
  writeFileSync(at('goals.md'), '# Goals\n');
  const refused: [string, Parameters<typeof writeNotes>[3][number], RegExp][] = [
    ...['Skip: pay', 'skip line: pay', ' Lines: *.md x', '### Extra', ' ### Extra', '- A rule ^r1a2b3', '', '    ```', '\t~~~', '<!-- x', '%% x', '- A rule %% hidden', '- A rule <!-- hidden'].map((line): [string, Parameters<typeof writeNotes>[3][number], RegExp] =>
      [rulesMd, { note: 'rules.md', kind: 'view', view: 'Employer rules', lines: [line] }, /not of its form/]),
    [rulesMd, { note: 'goals.md', kind: 'view', view: 'Review criteria', lines: ['### Extra'] }, /not of its form/],
    [rulesMd, { note: 'projects/x.md', kind: 'view', view: 'Employer rules', lines: ['- x'] }, /goes into rules.md/],
    [rulesMd, { note: 'goals.md', kind: 'view', view: 'Employer rules', lines: ['- x'] }, /goes into rules.md/],
    [rulesMd, { note: 'rules.md', kind: 'view', view: 'Employer rules', lines: ['- x'], under: 'Skip' }, /no subsection "Skip"/],
    [rulesMd, { note: 'daily/2026-12-14.md', kind: 'view', view: 'Weekly status', lines: ['- Shipped (source: chat)'], under: 'May store' }, /no subsection/],
    ['# Rules\n\n## Your rules\n\n## Employer rules\n', { note: 'rules.md', kind: 'view', view: 'Employer rules', lines: ['- x'] }, /## Your rules above/],
    ...['## Employer rules\n\n ## Your rules\n', '## Employer rules\n\n##\n', '## Employer rules\n\n    ```\n## Your rules\n    ```\n',
      '## Employer rules\n\nYour rules\n----------\n', '## Employer rules ##\n\n## Your rules\n'].map((text): [string, Parameters<typeof writeNotes>[3][number], RegExp] =>
      [`# Rules\n\n${text}`, { note: 'rules.md', kind: 'view', view: 'Employer rules', lines: ['- x'], under: 'Sources' }, /has a heading that is indented/]),
  ];
  for (const [text, write, message] of refused) {
    writeFileSync(at('rules.md'), text);
    const before = tree();
    await expect(writeNotes(home, vault, 'view', [write], options), JSON.stringify(write)).rejects.toThrow(message);
    expect(tree()).toEqual(before);
  }
  expect(readdirSync(home)).toEqual([]);
});

test('move outside archive refused: a move takes an inbox file to archive/<date>/ only, never over a file, and back', async () => {
  writeFileSync(at('projects/billing.md'), '# billing\n');
  writeFileSync(at('inbox/a.txt'), 'a');
  mkdirSync(at('inbox/web'));
  writeFileSync(at('inbox/web/b.txt'), 'b');
  mkdirSync(at('archive/2026-12-14'));
  writeFileSync(at('archive/2026-12-14/a.txt'), 'older');
  writeFileSync(at('archive/2026-12-14/web'), 'a file named as the folder');
  const before = tree();
  const refused: [Parameters<typeof moveFile>[2], RegExp][] = [
    [{ from: 'projects/billing.md', date: '2026-12-14' }, /not a file in inbox/],
    [{ from: 'inbox/skipped/x.txt', date: '2026-12-14' }, /not a file in inbox/],
    [{ from: 'inbox/a.txt', date: '../projects' }, /an archive date/],
    [{ from: 'inbox/a.txt', back: 'projects/a.txt' }, /no archived inbox file/],
    [{ from: 'archive/2026-12-14/a.txt', back: 'projects/a.txt' }, /no archived inbox file/],
  ];
  for (const [move, message] of refused) await expect(moveFile(home, vault, move, options), JSON.stringify(move)).rejects.toThrow(message);
  expect(tree()).toEqual(before);

  expect(await moveFile(home, vault, { from: 'inbox/a.txt', date: '2026-12-14' }, options)).toBe('archive/2026-12-14/a-1.txt');
  expect(await moveFile(home, vault, { from: 'inbox/web/b.txt', date: '2026-12-14' }, options)).toBe('archive/2026-12-14/web-1/b.txt');
  expect(readFileSync(at('archive/2026-12-14/a.txt'), 'utf8')).toBe('older');
  expect(await moveFile(home, vault, { from: 'archive/2026-12-14/web-1/b.txt', back: 'inbox/web/b.txt' }, options)).toBe('inbox/web/b.txt');
  expect(readdirSync(at('inbox/web'))).toEqual(['b.txt']);
  expect(readdirSync(home)).toEqual([]);

  // An archive folder that leads out of the vault takes no file.
  rmSync(at('archive'), { recursive: true });
  mkdirSync(join(dir, 'elsewhere'));
  symlinkSync(join(dir, 'elsewhere'), at('archive'));
  await expect(moveFile(home, vault, { from: 'inbox/web/b.txt', date: '2026-12-15' }, options)).rejects.toThrow(/not a folder inside the vault/);
  expect(readdirSync(join(dir, 'elsewhere'))).toEqual([]);
  expect(existsSync(at('inbox/web/b.txt'))).toBe(true);

  // Nor does one that links to another folder of the vault.
  rmSync(at('archive'));
  symlinkSync(at('projects'), at('archive'));
  await expect(moveFile(home, vault, { from: 'inbox/web/b.txt', date: '2026-12-15' }, options)).rejects.toThrow(/not a folder inside the vault/);
  expect(readdirSync(at('projects'))).toEqual(['billing.md']);
  expect(existsSync(at('inbox/web/b.txt'))).toBe(true);
});

test('a front matter change refuses a file in inbox/ or archive/, which a Done line may name', async () => {
  mkdirSync(at('archive/2026-12-01'));
  for (const path of ['inbox/n.md', 'archive/2026-12-01/m.md']) writeFileSync(at(path), '---\nkey: x\n---\n');
  const before = tree();
  for (const note of ['inbox/n.md', 'archive/2026-12-01/m.md']) {
    await expect(writeNotes(home, vault, 'front', [{ note, kind: 'front', change: { remove: 'key: x' } }], options), note)
      .rejects.toThrow(/outside inbox\/, archive\/ and hidden folders/);
  }
  expect(tree()).toEqual(before);
});

test('home entry: Home.md gains only the project\'s heading and embed, in name order, once', async () => {
  const text = '# Home\n\nMy text.\n\n## Tasks by project\n\n### [[projects/zeta|zeta]]\n\n![[projects/zeta#Tasks]]\n\n## Later\n\n- keep\n';
  writeFileSync(at('Home.md'), text);
  const home1 = { note: 'Home.md', kind: 'home', project: 'billing' } as const;
  await writeNotes(home, vault, 'plan', [home1], options);
  await writeNotes(home, vault, 'plan', [home1], options);
  expect(readFileSync(at('Home.md'), 'utf8')).toBe(text.replace('### [[projects/zeta|zeta]]', '### [[projects/billing|billing]]\n\n![[projects/billing#Tasks]]\n\n### [[projects/zeta|zeta]]'));
  // A name no link can carry stays out, and the batch says why.
  const r = await writeNotes(home, vault, 'plan', [{ note: 'Home.md', kind: 'home', project: 'a#b' }], options);
  expect(r.skipped).toEqual([expect.stringMatching(/^no Tasks embed of projects\/a#b\.md in Home\.md: a#b holds a character/)]);
});

test('a plan of several notes is one commit with every block id in its subject, and record lines are not added twice', async () => {
  writeFileSync(at('projects/billing.md'), '# billing\n\n## Tasks\n\n- [ ] Old (source: chat)\n');
  writeFileSync(at('.gitignore'), '');
  expect(git('init', '-q').status).toBe(0);
  expect(git('add', '-A').status).toBe(0);
  expect(git('commit', '-qm', 'start').status).toBe(0);
  const writes: Parameters<typeof writeNotes>[3] = [
    { note: 'projects/billing.md', kind: 'append', additions: [{ kind: 'task', text: '- [ ] Old (source: chat)' }, { kind: 'task', text: '- [ ] Send it (source: mail)' }] },
    { note: 'daily/2026-12-14.md', fresh: '# 2026-12-14\n', kind: 'meeting', heading: '### 09:30 Sync', lines: ['- Sam asked (source: mail)'] },
    { note: 'projects/web.md', fresh: '# web\n', kind: 'append', additions: [{ kind: 'decision', text: '- 2026-12-14 Ship it (source: mail)' }] },
  ];
  const r = await writeNotes(home, vault, 'plan', writes, options);
  expect(r.added.map(({ note }) => note)).toEqual(['projects/billing.md', 'daily/2026-12-14.md', 'projects/web.md']);
  const ids = r.added.map(({ id }) => id);
  expect(readFileSync(at('projects/billing.md'), 'utf8')).toBe(`# billing\n\n## Tasks\n\n- [ ] Old (source: chat)\n- [ ] Send it (source: mail) ^${ids[0]}\n`);
  expect(readFileSync(at('daily/2026-12-14.md'), 'utf8')).toBe(`# 2026-12-14\n\n## Meetings\n\n### 09:30 Sync ^${ids[1]}\n\n- Sam asked (source: mail)\n`);
  expect(git('log', '--format=%s').stdout.trim().split('\n')).toEqual([`test: plan ${ids.join(' ')} in projects/billing.md, daily/2026-12-14.md, projects/web.md`, 'start']);
  expect(git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n').sort()).toEqual(['daily/2026-12-14.md', 'projects/billing.md', 'projects/web.md']);
  expect(git('status', '--porcelain').stdout).toBe('');
  // Again: every line is held, so nothing is written.
  expect((await writeNotes(home, vault, 'plan', writes, options)).added).toEqual([]);
  expect(git('log', '--format=%s').stdout.trim().split('\n')).toHaveLength(2);
});

// A GitHub token built from parts, so no scanner takes it for a real one.
const token = ['ghp', 'Zq7Xw3Kp9Rt2Vm5Ny8Lb4Hc6Jd1Fg0SaEZq7'].join('_');
const clients = '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Clients\nSkip: acmecorp\n';

test('screen drops the line: a line or meeting that breaks a rule stays out, the rest is written, and no message holds its text', async () => {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, templates: ['crm'], consent: { crm: '2026-12-09' } }));
  writeFileSync(at('rules.md'), clients);
  writeFileSync(at('projects/billing.md'), '# billing\n');
  writeFileSync(at('people/Sam.md'), '# Sam\n');
  const events: unknown[] = [];
  const writes: Parameters<typeof writeNotes>[3] = [
    { note: 'projects/billing.md', kind: 'append', additions: [
      { kind: 'task', text: '- [ ] Send it (source: mail)' }, { kind: 'task', text: '- [ ] Call acmecorp (source: mail)' },
      { kind: 'log', text: `- 2026-12-14 Token ${token} (source: mail)` },
    ] },
    { note: 'daily/2026-12-14.md', fresh: '# 2026-12-14\n', kind: 'meeting', heading: '### 09:30 acmecorp sync', lines: ['- Kept out (source: mail)'] },
    { note: 'daily/2026-12-14.md', fresh: '# 2026-12-14\n', kind: 'meeting', heading: '### 10:00 Sync', lines: ['- Fine (source: mail)', '- Ask acmecorp (source: mail)'] },
    { note: 'daily/2026-12-14.md', fresh: '# 2026-12-14\n', kind: 'view', view: 'Weekly status', lines: ['- Shipped (source: [[billing]])', '- Shipped acmecorp (source: [[billing]])'] },
    { note: 'people/Sam.md', kind: 'view', view: 'Working with', lines: ['- Sam (source: chat)', '- Sam at acmecorp (source: chat)'] },
  ];
  // A dry run drops the same lines and records nothing.
  const before = tree();
  const dry = await writeNotes(home, vault, 'plan', writes, { ...options, dryRun: true, drop: true });
  expect(dry.added.map(({ note }) => note)).toEqual(['projects/billing.md', 'daily/2026-12-14.md']);
  expect(tree()).toEqual(before);
  expect(readdirSync(home)).toEqual(['config.json']);
  const r = await writeNotes(home, vault, 'plan', writes, { ...options, drop: true, onEvent: (event) => events.push(event) });
  const ids = r.added.map(({ id }) => id);
  expect(readFileSync(at('projects/billing.md'), 'utf8')).toBe(`# billing\n\n## Tasks\n\n- [ ] Send it (source: mail) ^${ids[0]}\n`);
  expect(readFileSync(at('daily/2026-12-14.md'), 'utf8')).toBe(`# 2026-12-14\n\n## Meetings\n\n### 10:00 Sync ^${ids[1]}\n\n- Fine (source: mail)\n\n` +
    '## Weekly status\n\n- Shipped (source: [[billing]])\n');
  expect(readFileSync(at('people/Sam.md'), 'utf8')).toContain('## Working with\n\n- Sam (source: chat)\n');
  expect(readFileSync(at('people/Sam.md'), 'utf8')).not.toContain('acmecorp');
  expect(r.skipped).toEqual([
    'a line for projects/billing.md was left out by the rule "Clients"',
    'a line for projects/billing.md was left out by the rule "secret: GitHub token"',
    'a line for daily/2026-12-14.md was left out by the rule "Clients"',
    'a line for daily/2026-12-14.md was left out by the rule "Clients"',
    'a line for daily/2026-12-14.md was left out by the rule "Clients"',
    'a line for people/Sam.md was left out by the rule "Clients"',
  ]);
  expect(dry.skipped).toEqual(r.skipped);
  expect(readdirSync(home)).toEqual(['config.json']);
  expect(events.filter((event) => (event as { type: string }).type === 'rule.blocked').map((event) => (event as { rule: string }).rule))
    .toEqual(['Clients', 'secret: GitHub token']);
  const said = JSON.stringify([r.skipped, events]);
  for (const text of ['Call acmecorp', token, 'acmecorp sync', 'Ask acmecorp', 'Shipped acmecorp', 'Sam at acmecorp']) expect(said).not.toContain(text);
});

test('screen drops the line: in roles mode a line that breaks a rule only as rewritten stays out', async () => {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, people: 'roles' }));
  writeFileSync(at('rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Managers\nSkip: management\n');
  writeFileSync(at('projects/billing.md'), '# billing\n');
  mkdirSync(at('people/management'));
  writeFileSync(at('people/management/Win Lee.md'), '---\naliases: [Win]\n---\n');
  const r = await writeNotes(home, vault, 'plan', [{ note: 'projects/billing.md', kind: 'append', additions: [
    { kind: 'log', text: '- 2026-12-14 Met Win (source: mail)' }, { kind: 'log', text: '- 2026-12-14 Shipped (source: mail)' },
  ] }], { ...options, drop: true });
  expect(readFileSync(at('projects/billing.md'), 'utf8')).toBe(`# billing\n\n## Log\n\n- 2026-12-14 Shipped (source: mail) ^${r.added[0].id}\n`);
  expect(r.skipped).toEqual(['a line for projects/billing.md was left out by the rule "Managers"']);
});

test('screen drops every line: a batch whose every line breaks a rule writes nothing and makes no commit', async () => {
  writeFileSync(at('rules.md'), clients);
  writeFileSync(at('projects/billing.md'), '# billing\n');
  writeFileSync(at('.gitignore'), '');
  expect(git('init', '-q').status).toBe(0);
  expect(git('add', '-A').status).toBe(0);
  expect(git('commit', '-qm', 'start').status).toBe(0);
  const before = tree();
  const r = await writeNotes(home, vault, 'plan', [
    { note: 'projects/billing.md', kind: 'append', additions: [{ kind: 'task', text: '- [ ] Call acmecorp (source: mail)' }] },
    { note: 'projects/web.md', fresh: '# web\n', kind: 'append', additions: [{ kind: 'log', text: `- 2026-12-14 Token ${token} (source: mail)` }] },
  ], { ...options, drop: true });
  expect(r).toEqual({ added: [], changed: [], skipped: [
    'a line for projects/billing.md was left out by the rule "Clients"',
    'a line for projects/web.md was left out by the rule "secret: GitHub token"',
  ] });
  expect(tree()).toEqual(before);
  expect(git('log', '--format=%s').stdout.trim()).toBe('start');
  expect(readdirSync(home)).toEqual([]);
});

test('screen drops a new note: a note the batch creates whose first line breaks a rule is not created, and the others are written', async () => {
  writeFileSync(at('rules.md'), clients);
  const r = await writeNotes(home, vault, 'plan', [
    { note: 'projects/acmecorp.md', fresh: '# acmecorp\n', kind: 'append', additions: [{ kind: 'log', text: '- 2026-12-14 Kickoff (source: mail)' }] },
    { note: 'projects/web.md', fresh: '# web\n', kind: 'append', additions: [{ kind: 'log', text: '- 2026-12-14 Shipped (source: mail)' }] },
  ], { ...options, drop: true });
  expect(existsSync(at('projects/acmecorp.md'))).toBe(false);
  expect(readFileSync(at('projects/web.md'), 'utf8')).toBe(`# web\n\n## Log\n\n- 2026-12-14 Shipped (source: mail) ^${r.added[0].id}\n`);
  expect(r.skipped).toEqual(['a new note was left out by the rule "Clients"']);
});

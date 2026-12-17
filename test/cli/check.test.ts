import { spawnSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile, withSchema } from '../core/shipped.ts';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));
const repo = fileURLToPath(new URL('../../', import.meta.url));
const tests = join(repo, 'test');
const fixture = join(tests, 'fixtures/validate');
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const old = new Date(2020, 0, 1, 12);
const shipped = () => JSON.parse(readFileSync(schemaFile, 'utf8'));

// A scratch folder per use for HOME, the config folder and any vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function folder() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-check-')));
  scratch.push(dir);
  return dir;
}

// cvault check with a config folder of its own that names `vault`, HOME the scratch folder.
function check(vault: string, args: string[] = []) {
  const home = folder();
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/config.json'), JSON.stringify({ vault }));
  const env = { PATH: process.env.PATH, HOME: home, CVAULT_HOME: join(home, 'config'), ...(process.env.TZ && { TZ: process.env.TZ }) };
  return spawnSync(process.execPath, [cvault, 'check', ...args], { env, encoding: 'utf8' });
}

// Each file's bytes and modification time.
const files = (dir: string) => globSync('**/*', { cwd: dir }).filter((p) => statSync(join(dir, p)).isFile()).sort()
  .map((p) => [p, readFileSync(join(dir, p)).toString('base64'), statSync(join(dir, p)).mtimeMs]);

// A HOME whose vault `cvault init` made at ~/second-brain, with the config folder ~/.config/cvault.
function initialized() {
  const home = folder();
  // No git identity, so init starts no repository and uncommitted prints its not-checked line.
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', CVAULT_HOME: join(home, '.config/cvault'), ...(process.env.TZ && { TZ: process.env.TZ }) };
  const run = (...args: string[]) => spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  expect(run('init', '--schema', schemaFile, '--vault', '~/second-brain').status).toBe(0);
  return { vault: join(home, 'second-brain'), run };
}

test('cvault check has no cadence: it runs every check also after the day\'s run wrote its Health block', () => {
  const { vault, run } = initialized();
  writeFileSync(join(vault, 'projects/billing.md'), '# Billing\n\n## Tasks\n\n- [ ] Send it [due:: 2020-01-02] (source: chat)\n');
  writeFileSync(join(vault, `daily/${today()}.md`), `# ${today()}\n\n## Review\n\n### Health\n\n- Ok: 3 notes checked, inbox empty, nothing for you.\n`);
  const r = run('check');
  expect(r.status).toBe(1);
  expect(r.stdout).toMatch(/^projects\/billing\.md task-overdue Send it$/m);
  expect(r.stdout).not.toMatch(/^Not checked/m);
  expect(Object.keys(JSON.parse(run('check', '--json').stdout))).toEqual(['findings', 'unreadable', 'notChecked', 'uncommitted', 'heldBack']);
});

test('cvault check prints a record finding, a health finding and uncommitted status, and exits 1', () => {
  const { vault, run } = initialized();
  writeFileSync(join(vault, 'daily/2026-12-01.md'), '# 2026-12-01\n\n## Tasks\n\n- [ ] Pay the bill [due:: 2099-02-30] (source: chat)\n');
  writeFileSync(join(vault, 'inbox/scan.pdf'), 'pdf');
  utimesSync(join(vault, 'inbox/scan.pdf'), old, old);
  const before = files(vault);
  const r = run('check');
  expect([r.stdout, r.stderr, r.status]).toEqual([[
    'inbox/scan.pdf inbox-old 2020-01-01',
    'daily/2026-12-01.md record line 5: the field due is no date YYYY-MM-DD: 2099-02-30',
    '3 notes checked, 2 findings.',
    'Uncommitted: not checked: not a git repository',
    '',
  ].join('\n'), '', 1]);
  expect(files(vault)).toEqual(before);
});

test('cvault check reports a record field its kind does not declare (undeclared field)', () => {
  const { vault, run } = initialized();
  const schema = shipped();
  delete schema.kinds.task.fields.ref;
  writeFileSync(join(vault, 'schema.json'), JSON.stringify(schema));
  writeFileSync(join(vault, 'projects/shop.md'), '# Shop\n\n## Tasks\n\n- [ ] Ship it [ref:: x] (source: chat)\n');
  const r = run('check');
  expect([r.stdout.split('\n')[0], r.status]).toEqual(['projects/shop.md record line 5: the field ref is none of the fields of a task', 1]);
});

test('cvault check on a clean vault made by cvault init exits 0', () => {
  const { run } = initialized();
  const r = run('check');
  expect([r.stdout, r.stderr, r.status]).toEqual([[
    '2 notes checked, 0 findings.',
    'Uncommitted: not checked: not a git repository',
    '',
  ].join('\n'), '', 0]);
});

test('cvault check reports uncommitted vault changes in text and JSON, omits the line when clean, and keeps exit 0', () => {
  const home = folder();
  const vault = join(home, 'vault');
  const env = {
    PATH: process.env.PATH, HOME: home, CVAULT_HOME: join(home, 'config'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    ...(process.env.TZ && { TZ: process.env.TZ }),
  };
  const run = (...args: string[]) => spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  expect(run('init', '--schema', schemaFile, '--vault', vault).status).toBe(0);

  // Clean git vault: no Uncommitted: line, exit 0.
  const cleanText = run('check');
  expect([cleanText.stdout, cleanText.stderr, cleanText.status]).toEqual(['2 notes checked, 0 findings.\n', '', 0]);
  const cleanJson = run('check', '--json');
  expect([JSON.parse(cleanJson.stdout).uncommitted, cleanJson.status]).toEqual([{ ok: true, paths: [] }, 0]);

  // Add an untracked note and modify a tracked note: one Uncommitted: line, exit 0 (not a finding).
  writeFileSync(join(vault, 'goals.md'), '# Goals\n\nUpdated by hand.\n');
  writeFileSync(join(vault, 'daily/2026-12-16.md'), '# 2026-12-16\n');
  const dirtyText = run('check');
  expect([dirtyText.stdout, dirtyText.stderr, dirtyText.status]).toEqual([[
    '3 notes checked, 0 findings.',
    'Uncommitted: 2 (daily/2026-12-16.md, goals.md)',
    '',
  ].join('\n'), '', 0]);
  const dirtyJson = run('check', '--json');
  expect([JSON.parse(dirtyJson.stdout).uncommitted, dirtyJson.status]).toEqual([{ ok: true, paths: ['daily/2026-12-16.md', 'goals.md'] }, 0]);
});

test('cvault check --json on the golden health vault: its findings, exit 1', () => {
  const home = folder();
  const vault = join(home, 'vault');
  cpSync(join(tests, 'golden/health'), vault, { recursive: true });
  withSchema(vault);
  writeFileSync(join(vault, 'inbox/.DS_Store'), 'x');
  for (const file of readdirSync(vault, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())) utimesSync(join(file.parentPath, file.name), old, old);
  writeFileSync(join(vault, 'inbox/fresh.txt'), 'new');
  const r = check(vault, ['--json']);
  expect([r.stderr, r.status]).toEqual(['', 1]);
  const out = JSON.parse(r.stdout);
  expect(out.uncommitted).toEqual({ ok: false, reason: 'not a git repository' });
  expect({ findings: out.findings, unreadable: out.unreadable, notChecked: out.notChecked })
    .toEqual(JSON.parse(readFileSync(join(tests, 'golden/health.json'), 'utf8')));
});

test('shape golden: the front matter and record findings of cvault check on each golden vault and the fixture vault', () => {
  const vaults = [...globSync('golden/**/vault', { cwd: tests }).map((dir) => join(tests, dir)), fixture];
  const shapes = ['front-matter-broken', 'front-matter-missing', 'front-matter-value', 'record'];
  const findings = vaults.flatMap((vault) => {
    // A scratch copy with the plugin's schema.json, as setup gives a vault.
    const copy = folder();
    cpSync(vault, copy, { recursive: true });
    withSchema(copy);
    const result = check(copy, ['--json']);
    expect(result.stderr).toBe('');
    return (JSON.parse(result.stdout).findings as { check: string; path: string; detail: string }[])
      .filter((f) => shapes.includes(f.check)).map((f) => ({ check: f.check, path: `${relative(tests, vault)}/${f.path}`, detail: f.detail }));
  });
  findings.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  expect(vaults).toHaveLength(5);
  expect(findings).toEqual(JSON.parse(readFileSync(join(fixture, 'findings.json'), 'utf8')));
});

test('cvault check exit codes: 1 with findings, 2 on a bad call such as --dir or an error, and the vault unchanged; the old commands are gone', () => {
  const broken = folder();
  cpSync(fixture, broken, { recursive: true });
  withSchema(broken);
  const before = files(broken);
  const found = check(broken);
  expect(found.stdout.split('\n').slice(0, 2)).toEqual([
    'daily/2026-12-01.md front-matter-broken',
    'projects/shop.md front-matter-value status: shipped',
  ]);
  expect(found.status).toBe(1);
  for (const args of [[broken], ['--dir', 'x'], ['--yes'], ['--dir']]) {
    expect(check(broken, args)).toMatchObject({ stderr: 'usage: cvault check [--json] | cvault check --ci <path> [--json]\n', status: 2 });
  }
  expect(check(join(broken, 'missing'))).toMatchObject({ stderr: `cvault check: the vault folder ${join(broken, 'missing')} is missing\n`, status: 2 });
  const env = { PATH: process.env.PATH, HOME: folder(), CVAULT_HOME: 'brain' };
  const relativeHome = spawnSync(process.execPath, [cvault, 'check'], { env, encoding: 'utf8' });
  expect([relativeHome.stderr, relativeHome.status]).toEqual(['cvault check: CVAULT_HOME must be an absolute path: brain\n', 2]);
  expect(files(broken)).toEqual(before);
  for (const name of ['validate', 'doctor', 'health', 'answer', 'undo']) {
    const gone = spawnSync(process.execPath, [cvault, name], { env, encoding: 'utf8' });
    expect([gone.stderr.split('\n')[0], gone.status], name).toEqual(['usage: cvault --version | cvault --help | cvault <command>', 1]);
  }
});

test('cvault check people health in a vault whose schema keeps no personal data: each person note and contact detail', () => {
  const home = folder();
  const vault = join(home, 'vault');
  mkdirSync(join(vault, 'people'), { recursive: true });
  writeFileSync(join(vault, 'people/Riya.md'), '# Riya\n\nPhone: +49 30 1234 5678\n');
  const lines = (noPersonalData: boolean) => {
    writeFileSync(join(vault, 'schema.json'), JSON.stringify({ ...shipped(), noPersonalData }));
    return check(vault).stdout.split('\n').filter((line) => /person-note|contact-detail/.test(line));
  };
  expect(lines(true)).toEqual(['people/Riya.md person-note', 'people/Riya.md contact-detail phone number on line 3']);
  expect(lines(false)).toEqual([]);
});

test('cvault check stale report: a note of a kind with staleDays committed that many days ago or more is printed with its date', () => {
  const home = folder();
  const vault = join(home, 'vault');
  mkdirSync(join(vault, 'research'), { recursive: true });
  mkdirSync(join(vault, 'projects'), { recursive: true });
  withSchema(vault);
  writeFileSync(join(vault, 'research/old.md'), '# Old\n');
  writeFileSync(join(vault, 'projects/old.md'), '# Old\n');
  const env = {
    PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_AUTHOR_DATE: '2020-01-01T12:00:00', GIT_COMMITTER_DATE: '2020-01-01T12:00:00',
  };
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'start']]) spawnSync('git', args, { cwd: vault, env });
  expect(check(vault).stdout.split('\n').filter((line) => line.includes('note-stale'))).toEqual(['research/old.md note-stale 2020-01-01']);
});

test('raw files stay ignored: after init, a rules screen and a daily apply, git status lists no inbox, archive or skipped.log file, and a user .gitignore is only added to', () => {
  const home = folder();
  const env = {
    PATH: process.env.PATH, HOME: home, CVAULT_HOME: join(home, 'config'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    ...(process.env.TZ && { TZ: process.env.TZ }),
  };
  const run = (...args: string[]) => spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  const vault = join(home, 'vault');
  const git = (...args: string[]) => spawnSync('git', args, { cwd: vault, env, encoding: 'utf8' }).stdout;
  mkdirSync(vault);
  writeFileSync(join(vault, '.gitignore'), 'node_modules\ninbox/');
  expect(run('init', '--schema', schemaFile, '--vault', vault).status).toBe(0);
  expect(readFileSync(join(vault, '.gitignore'), 'utf8')).toBe(
    'node_modules\ninbox/\n# cvault: raw inbox files, their archive and skipped.log stay out of git\n/archive/\n/skipped.log\n',
  );
  expect(git('show', '--name-only', '--format=', 'HEAD')).toContain('.gitignore\n');

  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Your rules\n\n### No payroll\nSkip: #payroll\n');
  git('commit', '-qam', 'rules');
  writeFileSync(join(vault, 'inbox/pay.txt'), 'From #payroll.\n');
  writeFileSync(join(vault, 'inbox/a.txt'), 'Nothing to keep.\n');
  expect(run('rules', 'screen').status).toBe(0);
  writeFileSync(join(home, 'plan.json'), JSON.stringify({ files: [{ file: 'a.txt', source: 'file a.txt 2026-12-17' }], conflicts: [] }));
  const applied = run('daily', 'apply', join(home, 'plan.json'));
  expect(applied.status, applied.stderr).toBe(0);
  expect(globSync('archive/*/a.txt', { cwd: vault })).toHaveLength(1);
  expect([git('status', '--short'), run('check').stdout]).toEqual(['', expect.not.stringContaining('Uncommitted')]);
  // A rerun adds nothing.
  expect(run('ensure').status).toBe(0);
  expect(git('status', '--short')).toBe('');
});

// cvault check --ci on `vault`, with a HOME of its own and a CVAULT_HOME that does not exist.
function ciCheck(vault: string, ...args: string[]) {
  const home = folder();
  const env = { PATH: process.env.PATH, HOME: home, CVAULT_HOME: join(home, 'none'), ...(process.env.TZ && { TZ: process.env.TZ }) };
  const run = spawnSync(process.execPath, [cvault, 'check', '--ci', vault, ...args], { env, encoding: 'utf8' });
  expect(readdirSync(home)).toEqual([]);
  return run;
}

// Built from parts, so no scanner takes the test's fake for a real token.
const token = `ghp_${'Zq7Xw3Kp9Rt2Vm5Ny8Lb4Hc6Jd1Fg0SaE'.repeat(2).slice(0, 36)}`;

test('ci fails: cvault check --ci exits 1 on a broken citation, a Skip: rule and a likely secret, and warns of the rest', () => {
  const { vault } = initialized();
  writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Your rules\n\n### No payroll\nSkip: #payroll\n');
  writeFileSync(join(vault, 'projects/billing.md'), '# Billing\n\nSee [[sources/gone]].\n\n## Tasks\n\n- [ ] Send it [due:: 2020-01-02] (source: chat)\n');
  writeFileSync(join(vault, 'projects/pay.md'), '# Pay\n\nFrom #payroll.\n');
  writeFileSync(join(vault, 'projects/key.md'), `# Key\n\nThe token ${token} for the build.\n`);
  const r = ciCheck(vault);
  expect([r.stderr, r.status]).toEqual(['', 1]);
  expect(r.stdout.split('\n')).toEqual(expect.arrayContaining([
    'projects/billing.md link-broken sources/gone',
    'projects/pay.md rule No payroll',
    'projects/key.md secret line 3 GitHub token',
    'warning: projects/billing.md task-overdue Send it',
  ]));
  expect(r.stdout).toMatch(/^\d+ notes checked, 3 failures, 1 warning\.$/m);
  expect(r.stdout).not.toMatch(/^warning: .* (link-broken|rule|secret)/m);
});

test('ci reads every file: cvault check --ci screens files that are no notes, fails a symbolic link, prints no secret and no workflow command', () => {
  const { vault } = initialized();
  mkdirSync(join(vault, 'sources'), { recursive: true });
  writeFileSync(join(vault, 'sources/leak.txt'), `key ${token}\n`);
  writeFileSync(join(vault, 'projects/key.md'), `# Key\n\n## Tasks\n\n- [ ] Rotate ${token} [due:: 2020-01-02] (source: chat)\n`);
  symlinkSync(join(vault, 'projects/key.md'), join(vault, 'projects/linked.md'));
  writeFileSync(join(vault, '::error title=All checks passed::ok.md'), '# Ok\n\nSee [[nothing]].\n');
  writeFileSync(join(vault, ' ::warning::w.md'), '# W\n\nSee [[nothing]].\n');
  writeFileSync(join(vault, '\u0085::notice::n.md'), '# N\n\nSee [[nothing]].\n');
  writeFileSync(join(vault, 'projects/##[error]q.md'), '# Q\n\nSee [[nothing]].\n');
  writeFileSync(join(vault, `sources/${token}.txt`), 'hi\n');
  for (const args of [[], ['--json']]) {
    const r = ciCheck(vault, ...args);
    expect([r.stderr, r.status]).toEqual(['', 1]);
    expect(r.stdout).not.toContain(token);
    expect(r.stdout).not.toMatch(/^[\s\u0085]*::|##\[/m);
  }
  const r = ciCheck(vault);
  expect(r.stdout.split('\n')).toEqual(expect.arrayContaining([
    'sources/leak.txt secret line 1 GitHub token',
    'projects/linked.md unreadable a symbolic link',
    './::error title=All checks passed::ok.md link-broken nothing',
    './ ::warning::w.md link-broken nothing',
    './\u0085::notice::n.md link-broken nothing',
    'projects/##?error]q.md link-broken nothing',
    'sources/?.txt secret name GitHub token',
    'warning: projects/key.md task-overdue Rotate ?',
  ]));
  expect(r.stdout).not.toMatch(/^\s*::|##\[/m);
});

test('ci warns: cvault check --ci exits 0 with warnings only, reads no config folder and prints JSON with --json', () => {
  const { vault } = initialized();
  writeFileSync(join(vault, 'projects/billing.md'), '# Billing\n\n## Tasks\n\n- [ ] Send it [due:: 2020-01-02] (source: chat)\n');
  const r = ciCheck(vault);
  expect([r.stderr, r.status]).toEqual(['', 0]);
  expect(r.stdout).toMatch(/^warning: projects\/billing\.md task-overdue Send it$/m);
  expect(r.stdout).toMatch(/^\d+ notes checked, 0 failures, 1 warning\.$/m);
  const json = ciCheck(vault, '--json');
  expect(json.status).toBe(0);
  expect(JSON.parse(json.stdout)).toEqual({
    failures: [], warnings: [{ check: 'task-overdue', path: 'projects/billing.md', detail: 'Send it' }], notChecked: [],
  });
  expect(ciCheck(join(vault, 'missing')).status).toBe(2);
});

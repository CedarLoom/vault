import { spawnSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile, withSchema } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const tests = join(repo, 'test');
const product = join(tests, 'fixtures/product');
const fixture = join(tests, 'fixtures/validate');
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const old = new Date(2020, 0, 1, 12);

// A scratch folder per use for HOME, the config folder and any vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function folder() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-check-')));
  scratch.push(dir);
  return dir;
}

// cvault check with a config folder of its own that names `vault`, HOME the scratch folder.
function check(vault: string, args: string[], config: Record<string, unknown> = {}) {
  const home = folder();
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/config.json'), JSON.stringify({ vault, ...config }));
  const env = { PATH: process.env.PATH, HOME: home, SECOND_BRAIN_HOME: join(home, 'config'), ...(process.env.TZ && { TZ: process.env.TZ }) };
  return spawnSync(process.execPath, [cvault, 'check', ...args], { env, encoding: 'utf8' });
}

// Each file's bytes and modification time.
const files = (dir: string) => globSync('**/*', { cwd: dir }).filter((p) => statSync(join(dir, p)).isFile()).sort()
  .map((p) => [p, readFileSync(join(dir, p)).toString('base64'), statSync(join(dir, p)).mtimeMs]);

// A HOME whose vault `cvault init` made at ~/second-brain, with the config folder ~/.config/second-brain, and a plugin
// folder with core.md.
function initialized(config = '.config/second-brain') {
  const home = folder();
  const plugin = join(home, 'plugin');
  mkdirSync(join(plugin, 'templates'), { recursive: true });
  cpSync(join(product, 'templates/core.md'), join(plugin, 'templates/core.md'));
  // No git identity, so init starts no repository and uncommitted prints its not-checked line.
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', SECOND_BRAIN_HOME: join(home, config), ...(process.env.TZ && { TZ: process.env.TZ }) };
  const run = (...args: string[]) => spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  expect(run('init', '--schema', schemaFile, '--vault', '~/second-brain').status).toBe(0);
  return { vault: join(home, 'second-brain'), plugin, run };
}

test('cvault check has no cadence: it runs every check also after the day\'s run wrote its Health block', () => {
  const { vault, plugin, run } = initialized();
  writeFileSync(join(vault, 'projects/billing.md'), '---\nstatus: active\nproject: billing\ndate: 2020-01-01\npeople: []\nsource: chat\n---\n# Billing\n');
  utimesSync(join(vault, 'projects/billing.md'), old, old);
  writeFileSync(join(vault, `daily/${today()}.md`), `# ${today()}\n\n## Review\n\n### Health\n\n- Ok: 3 notes checked, inbox empty, nothing for you.\n`);
  const r = run('check', '--dir', plugin);
  expect(r.status).toBe(1);
  expect(r.stdout).toMatch(/^projects\/billing\.md project-stale$/m);
  expect(r.stdout).not.toMatch(/^Not checked/m);
  expect(Object.keys(JSON.parse(run('check', '--dir', plugin, '--json').stdout).health)).toEqual(['date', 'notes', 'inbox', 'counts', 'unreadable', 'notChecked', 'findings']);
});

test('cvault check prints a schema finding, a health finding and uncommitted status, and exits 1', () => {
  const { vault, plugin, run } = initialized();
  writeFileSync(join(vault, 'daily/2026-12-01.md'), '# 2026-12-01\n\n## Tasks\n\n- [ ] Pay the bill [due:: 2099-02-30] (source: chat)\n');
  writeFileSync(join(vault, 'inbox/scan.pdf'), 'pdf');
  utimesSync(join(vault, 'inbox/scan.pdf'), old, old);
  const before = files(vault);
  const r = run('check', '--dir', plugin);
  expect([r.stdout, r.stderr, r.status]).toEqual([[
    'daily/2026-12-01.md:5 schema task fields.due: Invalid ISO date',
    'inbox/scan.pdf inbox-old 2020-01-01',
    '3 notes checked, 1 findings.',
    'Uncommitted: not checked: not a git repository',
    '',
  ].join('\n'), '', 1]);
  expect(files(vault)).toEqual(before);
});

test('cvault check on a clean vault made by cvault init exits 0', () => {
  const { plugin, run } = initialized();
  const r = run('check', '--dir', plugin);
  expect([r.stdout, r.stderr, r.status]).toEqual([[
    '2 notes checked, 0 findings.',
    'Uncommitted: not checked: not a git repository',
    '',
  ].join('\n'), '', 0]);
});

test('cvault check reports uncommitted vault changes in text and JSON, omits the line when clean, and keeps exit 0', () => {
  const home = folder();
  const vault = join(home, 'vault');
  const plugin = join(home, 'plugin');
  mkdirSync(join(plugin, 'templates'), { recursive: true });
  cpSync(join(product, 'templates/core.md'), join(plugin, 'templates/core.md'));
  const env = {
    PATH: process.env.PATH, HOME: home, SECOND_BRAIN_HOME: join(home, 'config'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    ...(process.env.TZ && { TZ: process.env.TZ }),
  };
  const run = (...args: string[]) => spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  expect(run('init', '--schema', schemaFile, '--vault', vault).status).toBe(0);

  // Clean git vault: no Uncommitted: line, exit 0.
  const cleanText = run('check', '--dir', plugin);
  expect([cleanText.stdout, cleanText.stderr, cleanText.status]).toEqual([[
    '2 notes checked, 0 findings.',
    '',
  ].join('\n'), '', 0]);
  const cleanJson = run('check', '--dir', plugin, '--json');
  expect([JSON.parse(cleanJson.stdout).uncommitted, cleanJson.status]).toEqual([{ ok: true, paths: [] }, 0]);

  // Add an untracked note and modify a tracked note: one Uncommitted: line, exit 0 (not a finding).
  writeFileSync(join(vault, 'goals.md'), '# Goals\n\nUpdated by hand.\n');
  writeFileSync(join(vault, 'daily/2026-12-16.md'), '# 2026-12-16\n');
  const dirtyText = run('check', '--dir', plugin);
  expect([dirtyText.stdout, dirtyText.stderr, dirtyText.status]).toEqual([[
    '3 notes checked, 0 findings.',
    'Uncommitted: 2 (daily/2026-12-16.md, goals.md)',
    '',
  ].join('\n'), '', 0]);
  const dirtyJson = run('check', '--dir', plugin, '--json');
  expect([JSON.parse(dirtyJson.stdout).uncommitted, dirtyJson.status]).toEqual([
    { ok: true, paths: ['daily/2026-12-16.md', 'goals.md'] },
    0,
  ]);
});

test('cvault check --json on the golden health vault: the three keys, the health golden without questions, exit 1', () => {
  const home = folder();
  const vault = join(home, 'vault');
  cpSync(join(tests, 'golden/health'), vault, { recursive: true });
  withSchema(vault);
  writeFileSync(join(vault, 'inbox/.DS_Store'), 'x');
  for (const file of readdirSync(vault, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())) utimesSync(join(file.parentPath, file.name), old, old);
  writeFileSync(join(vault, 'inbox/fresh.txt'), 'new');
  const r = check(vault, ['--dir', product, '--json']);
  expect([r.stderr, r.status]).toEqual(['', 1]);
  const out = JSON.parse(r.stdout);
  expect(Object.keys(out)).toEqual(['validate', 'health', 'uncommitted']);
  expect(out.uncommitted).toEqual({ ok: false, reason: 'not a git repository' });
  expect(out.health).toEqual({ ...JSON.parse(readFileSync(join(tests, 'golden/health.json'), 'utf8')), date: today() });
  expect(out.health.findings.filter((f: object) => 'ask' in f || 'change' in f)).toEqual([]);
  // A broken block is a validate parse finding and a health front-matter-broken finding both.
  expect(out.validate.map((f: { note: string; line: number; kind: string }) => `${f.note}:${f.line} ${f.kind}`)).toEqual([
    'people/Riya.md:4 schema', 'poc/list.md:1 parse', 'poc/rule.md:1 parse', 'projects/billing.md:2 schema', 'research/broken.md:1 parse',
  ]);
});

test('validate golden: the validate findings of cvault check on each golden vault and the fixture vault', () => {
  const vaults = [...globSync('golden/**/vault', { cwd: tests }).map((dir) => join(tests, dir)), fixture];
  const findings = vaults.flatMap((vault) => {
    // A scratch copy with the plugin's schema.json, as setup gives a vault.
    const copy = folder();
    cpSync(vault, copy, { recursive: true });
    withSchema(copy);
    const result = check(copy, ['--dir', product, '--json']);
    expect(result.stderr).toBe('');
    return (JSON.parse(result.stdout).validate as { note: string }[]).map((f) => ({ ...f, note: `${relative(tests, vault)}/${f.note}` }));
  });
  findings.sort((a, b) => (a.note < b.note ? -1 : a.note > b.note ? 1 : 0));
  expect(vaults).toHaveLength(5);
  expect(findings).toEqual(JSON.parse(readFileSync(join(fixture, 'findings.json'), 'utf8')));
});

test('cvault check exit codes: 1 with findings, 2 on a bad call or an error, and the vault unchanged; the old commands are gone', () => {
  const broken = folder();
  cpSync(fixture, broken, { recursive: true });
  withSchema(broken);
  const before = files(broken);
  const found = check(broken, ['--dir', product]);
  expect(found.stdout.split('\n').slice(0, 2)).toEqual([
    'daily/2026-12-01.md:1 parse front matter: the front matter opened on line 1 has no closing ---',
    'projects/shop.md:2 schema front matter status: Invalid option: expected one of "active"|"paused"|"done"',
  ]);
  expect(found.status).toBe(1);
  for (const args of [[], [broken, '--dir', product], ['--dir', product, '--yes'], ['--dir']]) {
    expect(check(broken, args)).toMatchObject({ stderr: 'usage: cvault check --dir <plugin folder> [--json]\n', status: 2 });
  }
  expect(check(join(broken, 'missing'), ['--dir', product])).toMatchObject({ stderr: `cvault check: the vault folder ${join(broken, 'missing')} is missing\n`, status: 2 });
  const env = { PATH: process.env.PATH, HOME: folder(), SECOND_BRAIN_HOME: 'brain' };
  const relativeHome = spawnSync(process.execPath, [cvault, 'check', '--dir', product], { env, encoding: 'utf8' });
  expect([relativeHome.stderr, relativeHome.status]).toEqual(['cvault check: SECOND_BRAIN_HOME must be an absolute path: brain\n', 2]);
  expect(files(broken)).toEqual(before);
  for (const name of ['validate', 'doctor', 'health', 'answer', 'undo']) {
    const gone = spawnSync(process.execPath, [cvault, name], { env, encoding: 'utf8' });
    expect([gone.stderr.split('\n')[0], gone.status], name).toEqual(['usage: cvault --version | cvault <command>', 1]);
  }
});

test('cvault check people health in a team vault whose schema keeps no personal data: each person note and contact detail', () => {
  const home = folder();
  const vault = join(home, 'vault');
  mkdirSync(join(vault, 'people'), { recursive: true });
  writeFileSync(join(vault, 'schema.json'), JSON.stringify({ ...JSON.parse(readFileSync(schemaFile, 'utf8')), noPersonalData: ['team'] }));
  writeFileSync(join(vault, 'people/Riya.md'), '# Riya\n\nPhone: +49 30 1234 5678\n');
  const lines = (profile: string) => check(vault, ['--dir', product], { profile }).stdout.split('\n').filter((line) => /person-note|contact-detail/.test(line));
  expect(lines('team')).toEqual(['people/Riya.md person-note', 'people/Riya.md contact-detail phone number on line 3']);
  expect(lines('personal')).toEqual([]);
});

test('cvault check stale report in a team vault: a project note committed 90 days ago or more is printed with its date', () => {
  const home = folder();
  const vault = join(home, 'vault');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  withSchema(vault);
  writeFileSync(join(vault, 'projects/old.md'), '# Old\n');
  const env = {
    PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_AUTHOR_DATE: '2020-01-01T12:00:00', GIT_COMMITTER_DATE: '2020-01-01T12:00:00',
  };
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'start']]) spawnSync('git', args, { cwd: vault, env });
  const stale = (profile: string) => check(vault, ['--dir', product], { profile }).stdout.split('\n').filter((line) => line.includes('note-stale'));
  expect(stale('team')).toEqual(['projects/old.md note-stale 2020-01-01']);
  expect(stale('personal')).toEqual([]);
});

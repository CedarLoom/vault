import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const tests = join(repo, 'test');
const fixture = join(tests, 'fixtures/validate');
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const old = new Date(2020, 0, 1, 12);

// A scratch folder per use for HOME, the config folder and any vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function folder() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sb-check-')));
  scratch.push(dir);
  return dir;
}

// sb check with a config folder of its own that names `vault`, HOME the scratch folder.
function check(vault: string, args: string[], config: Record<string, unknown> = {}) {
  const home = folder();
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/config.json'), JSON.stringify({ vault, ...config }));
  const env = { PATH: process.env.PATH, HOME: home, SECOND_BRAIN_HOME: join(home, 'config'), ...(process.env.TZ && { TZ: process.env.TZ }) };
  return spawnSync(process.execPath, [sb, 'check', ...args], { env, encoding: 'utf8' });
}

// Each file's bytes and modification time.
const files = (dir: string) => globSync('**/*', { cwd: dir }).filter((p) => statSync(join(dir, p)).isFile()).sort()
  .map((p) => [p, readFileSync(join(dir, p)).toString('base64'), statSync(join(dir, p)).mtimeMs]);

// A HOME whose vault `sb init` made at ~/second-brain, with the config folder ~/.config/second-brain, and a plugin
// folder with core.md and a tools.json of fake paths and commands: a bin folder is the whole PATH, so no real installer
// or app is found.
function initialized(config = '.config/second-brain') {
  const home = folder();
  const plugin = join(home, 'plugin');
  mkdirSync(join(plugin, 'templates'), { recursive: true });
  cpSync(join(repo, 'templates/core.md'), join(plugin, 'templates/core.md'));
  const fake = { detect: { paths: ['~/Apps/Fake.app'], commands: ['fake-obsidian'] }, install: ['fake-installer', '--cask', 'fake'], verify: ['fake-verify'] };
  writeFileSync(join(plugin, 'tools.json'), JSON.stringify({ obsidian: { name: 'Fake', purpose: 'A test tool', download: 'https://example.com/fake', darwin: fake, linux: fake } }));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'fake-installer'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'fake-installer'), 0o755);
  const env = { PATH: bin, HOME: home, SECOND_BRAIN_HOME: join(home, config), ...(process.env.TZ && { TZ: process.env.TZ }) };
  const run = (...args: string[]) => spawnSync(process.execPath, [sb, ...args], { env, encoding: 'utf8' });
  expect(run('init', '--vault', '~/second-brain').status).toBe(0);
  return { vault: join(home, 'second-brain'), plugin, run };
}

// The crontab line for ~/second-brain and ~/.config/second-brain, as README shows it.
const cron = '0 7 * * * cd "$HOME/second-brain" && PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" ' +
  'SECOND_BRAIN_HOME="$HOME/.config/second-brain" claude -p "/second-brain:daily" --permission-mode acceptEdits ' +
  '--add-dir "$HOME/.config/second-brain" --allowedTools "Bash(sb *)" Read >> /tmp/second-brain-daily.log 2>&1';

test('sb check runs every check also after the day\'s run recorded its Health block', () => {
  const { vault, plugin, run } = initialized();
  mkdirSync(join(vault, 'research'), { recursive: true });
  writeFileSync(join(vault, 'research/lonely.md'), '# Lonely\n');
  utimesSync(join(vault, 'research/lonely.md'), old, old);
  // Today's record makes the daily run's own cadence daily, which leaves out the weekly and monthly checks.
  writeFileSync(join(vault, `daily/${today()}.md`), `# ${today()}\n\n## Review\n\n### Health\n\n- Ok: 3 notes checked, inbox empty, nothing for you.\n<!-- health {"counts":{}} -->\n`);
  const r = run('check', '--dir', plugin);
  expect(r.status).toBe(1);
  expect(r.stdout).toMatch(/^research\/lonely\.md orphan$/m);
  expect(r.stdout).not.toMatch(/^Not checked: weekly/m);
});

test('sb check prints a schema finding, a health finding, the tools and the Scheduler line, and exits 1', () => {
  const { vault, plugin, run } = initialized();
  writeFileSync(join(vault, 'daily/2026-12-01.md'), '# 2026-12-01\n\n## Tasks\n\n- [ ] Pay the bill [due:: 2099-02-30] (source: chat)\n');
  writeFileSync(join(vault, 'inbox/scan.pdf'), 'pdf');
  utimesSync(join(vault, 'inbox/scan.pdf'), old, old);
  const before = files(vault);
  const r = run('check', '--dir', plugin);
  expect([r.stdout, r.stderr, r.status]).toEqual([[
    'daily/2026-12-01.md:5 schema task fields.due: Invalid ISO date',
    'inbox/scan.pdf inbox-old 2020-01-01',
    '3 notes checked (monthly), 1 findings.',
    'Optional tool: Fake missing, install: fake-installer --cask fake',
    `Scheduler: ${cron}`,
    '',
  ].join('\n'), '', 1]);
  expect(files(vault)).toEqual(before);
});

test('sb check on a clean vault made by sb init exits 0, and README shows its Scheduler line', () => {
  const { plugin, run } = initialized();
  const r = run('check', '--dir', plugin);
  expect([r.stdout, r.stderr, r.status]).toEqual([[
    '2 notes checked (monthly), 0 findings.',
    'Optional tool: Fake missing, install: fake-installer --cask fake',
    `Scheduler: ${cron}`,
    '',
  ].join('\n'), '', 0]);
  const readme = readFileSync(join(repo, 'README.md'), 'utf8');
  expect(readme).toContain(`\n\`\`\`text\n${cron}\n\`\`\`\n`);
});

test('sb check reports a Scheduler line a crontab cannot hold without changing the exit code, in text and JSON', () => {
  const { plugin, run } = initialized('conf%ig');
  const text = run('check', '--dir', plugin);
  expect([text.stdout.trimEnd().split('\n').at(-1), text.stderr, text.status])
    .toEqual([`Scheduler: not available: a crontab line cannot hold this folder: ${JSON.stringify(join(plugin, '../conf%ig'))}`, '', 0]);
  const json = run('check', '--dir', plugin, '--json');
  expect(json.status, json.stderr).toBe(0);
  expect(JSON.parse(json.stdout).scheduler).toEqual({ line: null, error: `a crontab line cannot hold this folder: ${JSON.stringify(join(plugin, '../conf%ig'))}` });
});

test('on macOS sb check prints the privacy warning on stderr in text and as scheduler.warning in JSON', { skip: process.platform !== 'darwin' }, () => {
  const { vault, plugin, run } = initialized();
  const home = join(vault, '..');
  mkdirSync(join(home, 'Documents'));
  cpSync(vault, join(home, 'Documents/vault'), { recursive: true });
  writeFileSync(join(home, '.config/second-brain/config.json'), JSON.stringify({ vault: '~/Documents/vault' }));
  const warning = 'the vault is under ~/Documents: macOS privacy protection blocks scheduled jobs there, so a scheduled daily run could not read or write it';
  const line = cron.replace('"$HOME/second-brain"', '"$HOME/Documents/vault"');
  const text = run('check', '--dir', plugin);
  expect([text.stdout.trimEnd().split('\n').at(-1), text.stderr, text.status]).toEqual([`Scheduler: ${line}`, `${warning}\n`, 0]);
  const json = run('check', '--dir', plugin, '--json');
  expect([JSON.parse(json.stdout).scheduler, json.stderr, json.status]).toEqual([{ line, warning }, '', 0]);
});

test('sb check --json on the golden health vault: the four keys, the health golden without questions, exit 1', () => {
  const home = folder();
  const vault = join(home, 'vault');
  cpSync(join(tests, 'golden/health'), vault, { recursive: true });
  writeFileSync(join(vault, 'inbox/.DS_Store'), 'x');
  for (const file of readdirSync(vault, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())) utimesSync(join(file.parentPath, file.name), old, old);
  writeFileSync(join(vault, 'inbox/fresh.txt'), 'new');
  const r = check(vault, ['--dir', repo, '--json'], { thresholds: { noteLines: 20 } });
  expect([r.stderr, r.status]).toEqual(['', 1]);
  const out = JSON.parse(r.stdout);
  expect(Object.keys(out)).toEqual(['validate', 'health', 'tools', 'scheduler']);
  expect(out.health).toEqual({ ...JSON.parse(readFileSync(join(tests, 'golden/health.json'), 'utf8')), date: today() });
  expect(out.health.findings.filter((f: object) => 'ask' in f || 'change' in f)).toEqual([]);
  // A broken block is a validate parse finding and a health front-matter-broken finding both.
  expect(out.validate.map((f: { note: string; line: number; kind: string }) => `${f.note}:${f.line} ${f.kind}`)).toEqual([
    'people/Riya.md:4 schema', 'poc/list.md:1 parse', 'poc/rule.md:1 parse', 'projects/billing.md:2 schema', 'research/broken.md:1 parse',
  ]);
  expect(out.tools.map((t: { id: string }) => t.id)).toEqual(['obsidian']);
  expect(out.scheduler).toEqual({ line: `0 7 * * * cd "${vault}" && PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" ` +
    'SECOND_BRAIN_HOME="$HOME/config" claude -p "/second-brain:daily" --permission-mode acceptEdits --add-dir "$HOME/config" ' +
    '--allowedTools "Bash(sb *)" Read >> /tmp/second-brain-daily.log 2>&1' });
});

test('validate golden: the validate findings of sb check on each golden vault and the fixture vault', () => {
  const vaults = [...globSync('golden/**/vault', { cwd: tests }).map((dir) => join(tests, dir)), fixture];
  const findings = vaults.flatMap((vault) => {
    const result = check(vault, ['--dir', repo, '--json']);
    expect(result.stderr).toBe('');
    return (JSON.parse(result.stdout).validate as { note: string }[]).map((f) => ({ ...f, note: `${relative(tests, vault)}/${f.note}` }));
  });
  findings.sort((a, b) => (a.note < b.note ? -1 : a.note > b.note ? 1 : 0));
  expect(vaults).toHaveLength(5);
  expect(findings).toEqual(JSON.parse(readFileSync(join(fixture, 'findings.json'), 'utf8')));
});

test('sb check exit codes: 1 with findings, 2 on a bad call or an error, and the vault unchanged; the old commands are gone', () => {
  const broken = folder();
  cpSync(fixture, broken, { recursive: true });
  const before = files(broken);
  const found = check(broken, ['--dir', repo]);
  expect(found.stdout.split('\n').slice(0, 2)).toEqual([
    'daily/2026-12-01.md:1 parse front matter: the front matter opened on line 1 has no closing ---',
    'projects/shop.md:2 schema front matter status: Invalid option: expected one of "active"|"paused"|"done"',
  ]);
  expect(found.status).toBe(1);
  for (const args of [[], [broken, '--dir', repo], ['--dir', repo, '--yes'], ['--dir']]) {
    expect(check(broken, args)).toMatchObject({ stderr: 'usage: sb check --dir <plugin folder> [--json]\n', status: 2 });
  }
  expect(check(join(broken, 'missing'), ['--dir', repo])).toMatchObject({ stderr: `sb check: the vault folder ${join(broken, 'missing')} is missing\n`, status: 2 });
  const env = { PATH: process.env.PATH, HOME: folder(), SECOND_BRAIN_HOME: 'brain' };
  const relativeHome = spawnSync(process.execPath, [sb, 'check', '--dir', repo], { env, encoding: 'utf8' });
  expect([relativeHome.stderr, relativeHome.status]).toEqual(['sb check: SECOND_BRAIN_HOME must be an absolute path: brain\n', 2]);
  expect(files(broken)).toEqual(before);
  for (const name of ['validate', 'doctor', 'health', 'answer', 'undo']) {
    const gone = spawnSync(process.execPath, [sb, name], { env, encoding: 'utf8' });
    expect([gone.stderr.split('\n')[0], gone.status], name).toEqual(['usage: sb --version | sb <command>', 1]);
  }
});

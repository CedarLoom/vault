import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A scratch HOME and config folder with the golden health vault, every file last changed on 2020-01-01 but
// inbox/fresh.txt, as the script's golden output was captured.
function vaultOf(config: Record<string, unknown>) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sb-health-')));
  scratch.push(home);
  const vault = join(home, 'vault');
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/config.json'), JSON.stringify({ vault, ...config }));
  cpSync(join(repo, 'test/golden/health'), vault, { recursive: true });
  writeFileSync(join(vault, 'inbox/.DS_Store'), 'x');
  const old = new Date(2020, 0, 1, 12);
  for (const file of files(vault)) utimesSync(join(vault, file), old, old);
  writeFileSync(join(vault, 'inbox/fresh.txt'), 'new');
  const env = { PATH: process.env.PATH, HOME: home, SECOND_BRAIN_HOME: join(home, 'config'), ...(process.env.TZ && { TZ: process.env.TZ }) };
  const run = (...args: string[]) => spawnSync(process.execPath, [sb, ...args], { env, encoding: 'utf8' });
  return { home, vault, run };
}
const files = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name))).sort();
// Every file of the vault with its bytes.
const tree = (vault: string) => Object.fromEntries(files(vault).map((file) => [file, readFileSync(join(vault, file), 'utf8')]));

test('health golden: sb health prints the result of the health script, with each missing front matter key a question', () => {
  const { run } = vaultOf({ templates: ['crm'], thresholds: { noteLines: 20 } });
  const r = run('health', '--dir', repo);
  expect(r.status, r.stderr).toBe(0);
  const [json, summary, ...tools] = r.stdout.trimEnd().split('\n');
  const golden = JSON.parse(readFileSync(join(repo, 'test/golden/health.json'), 'utf8'));
  // The one change the owner approved: front-matter-missing asks instead of fixing.
  for (const f of golden.findings.filter((x: { check: string; fix?: string }) => x.check === 'front-matter-missing' && x.fix)) {
    delete f.fix;
    f.ask = `Add "${f.change[0].line}" to the front matter of ${f.path}?`;
  }
  expect(JSON.parse(json)).toEqual({ ...golden, date: today() });
  expect(summary).toBe('13 notes checked (monthly), 27 findings, 0 fixes without a yes, 8 questions.');
  expect(tools.length).toBe(Object.keys(JSON.parse(readFileSync(join(repo, 'tools.json'), 'utf8'))).length);
  expect(tools.every((line) => /^Optional tool: .+ (present|missing, install: .+)$/.test(line))).toBe(true);
  expect(run('health').status).toBe(2);
});

test('answer then undo: a merge made with the token of its preview, then reversed with its own, leaves every note as it was', () => {
  const { vault, run } = vaultOf({ templates: ['crm'], thresholds: { noteLines: 20 }, consent: { crm: '2020-01-01' } });
  const before = tree(vault);
  const id = 'H-fde185c5';
  // answer without token: the preview prints the changes and a token and writes nothing.
  const preview = run('answer', id, 'yes', '--dir', repo);
  expect(preview.status, preview.stderr).toBe(0);
  const { changes, token } = JSON.parse(preview.stdout);
  expect(changes).toEqual([
    { op: 'change', path: 'people/Sam Lee.md', from: 'aliases: [Sammy]', to: 'aliases: ["Sammy", "sam-lee"]' },
    { op: 'add', path: 'people/sam-lee.md', line: 'merged_into: "[[Sam Lee]]"' },
  ]);
  expect(tree(vault)).toEqual(before);

  const yes = run('answer', id, 'yes', '--dir', repo, '--token', token);
  expect(yes.status, yes.stderr).toBe(0);
  expect(readFileSync(join(vault, 'people/Sam Lee.md'), 'utf8')).toContain('aliases: ["Sammy", "sam-lee"]\n');
  expect(readFileSync(join(vault, 'people/sam-lee.md'), 'utf8')).toMatch(/^---\nmerged_into: "\[\[Sam Lee\]\]"\n---\n/);
  // The token works once.
  expect(run('answer', id, 'yes', '--dir', repo, '--token', token).status).toBe(1);

  // undo without token: a preview that writes nothing.
  const after = tree(vault);
  const undoPreview = run('undo', id);
  expect(undoPreview.status, undoPreview.stderr).toBe(0);
  expect(tree(vault)).toEqual(after);
  const undone = run('undo', id, '--token', JSON.parse(undoPreview.stdout).token);
  expect(undone.status, undone.stderr).toBe(0);

  const day = `daily/${today()}.md`;
  const now = tree(vault);
  expect(Object.keys(now)).toEqual(Object.keys({ ...before, [day]: '' }).sort());
  for (const file of Object.keys(before)) expect(now[file], file).toBe(before[file]);
  expect(now[day]).toBe([
    `# ${today()}`, '', '## Review', '', '### Health', '',
    `- ${id}: yes`,
    `- Done ${id}: changed "aliases: [Sammy]" to "aliases: [\\"Sammy\\", \\"sam-lee\\"]" in "people/Sam Lee.md"`,
    `- Done ${id}: added "---\\nmerged_into: \\"[[Sam Lee]]\\"\\n---" to "people/sam-lee.md"`,
    `- ${id}: no`, '',
  ].join('\n'));
});

test('stale token: a token of another question, or of a question whose change differs now, is refused and changes nothing', () => {
  const { vault, run } = vaultOf({ templates: ['crm'], thresholds: { noteLines: 20 }, consent: { crm: '2020-01-01' } });
  const alias = JSON.parse(run('answer', 'H-ff8a70a1', 'yes', '--dir', repo).stdout).token;
  const other = run('answer', 'H-5064258b', 'yes', '--dir', repo, '--token', alias);
  expect(other).toMatchObject({ status: 1, stderr: 'sb answer: refused: the token is not for an answer to H-5064258b\n' });
  // The same question, whose aliases row changed after the preview.
  const file = join(vault, 'people/Sam Lee.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace('aliases: [Sammy]', 'aliases: [Sammy, Samuel]'));
  const before = tree(vault);
  const stale = run('answer', 'H-ff8a70a1', 'yes', '--dir', repo, '--token', alias);
  expect(stale).toMatchObject({ status: 1, stderr: 'sb answer: refused: the question changed after its preview; preview it again\n' });
  expect(tree(vault)).toEqual(before);
});

test('answer no records the answer without a token, and the question is closed for good', () => {
  const { vault, run } = vaultOf({ templates: ['crm'], thresholds: { noteLines: 20 } });
  const no = run('answer', 'H-5064258b', 'no', '--dir', repo);
  expect(no).toMatchObject({ status: 0, stdout: `recorded H-5064258b: no in daily/${today()}.md\n` });
  expect(readFileSync(join(vault, `daily/${today()}.md`), 'utf8')).toBe(`# ${today()}\n\n## Review\n\n### Health\n\n- H-5064258b: no\n`);
  expect(run('answer', 'H-5064258b', 'yes', '--dir', repo)).toMatchObject({ status: 2, stderr: 'sb answer: H-5064258b is no open question\n' });
  expect(run('answer', 'H-5064258b', 'no', '--dir', repo, '--token', 'x').status).toBe(2);
});

test('sb health lists each optional tool as information, not as a finding', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sb-health-')));
  scratch.push(home);
  const plugin = join(home, 'plugin');
  mkdirSync(join(plugin, 'templates'), { recursive: true });
  cpSync(join(repo, 'templates/core.md'), join(plugin, 'templates/core.md'));
  // A tools.json of fake paths and commands, and a bin folder as the whole PATH, so no real installer or app is found.
  const fake = { detect: { paths: ['~/Apps/Fake.app'], commands: ['fake-obsidian'] }, install: ['fake-installer', '--cask', 'fake'], verify: ['fake-verify'] };
  writeFileSync(join(plugin, 'tools.json'), JSON.stringify({ obsidian: { name: 'Fake', purpose: 'A test tool', download: 'https://example.com/fake', darwin: fake, linux: fake } }));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'fake-installer'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'fake-installer'), 0o755);
  const env = { PATH: bin, HOME: home };
  expect(spawnSync(process.execPath, [sb, 'init', '--vault', '~/brain'], { env, encoding: 'utf8' }).status).toBe(0);
  const r = spawnSync(process.execPath, [sb, 'health', '--dir', plugin], { env, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  const lines = r.stdout.trim().split('\n');
  expect(JSON.parse(lines[0]).findings).toEqual([]);
  expect(lines.at(-1)).toBe('Optional tool: Fake missing, install: fake-installer --cask fake');
});

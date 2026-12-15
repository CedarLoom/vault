import { spawnSync } from 'node:child_process';
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const tests = fileURLToPath(new URL('../../../test/', import.meta.url));
const fixture = join(tests, 'fixtures/validate');

// A scratch folder per use for HOME, the config folder and any vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-validate-'));
  scratch.push(dir);
  return dir;
}

function validate(args: string[], config?: string) {
  const home = folder();
  const env = { PATH: process.env.PATH, HOME: home, SECOND_BRAIN_HOME: config ?? home };
  return spawnSync(process.execPath, [sb, 'validate', ...args], { env, encoding: 'utf8' });
}

// Each file's bytes and modification time.
const files = (dir: string) => globSync('**/*', { cwd: dir }).filter((p) => statSync(join(dir, p)).isFile()).sort()
  .map((p) => [p, readFileSync(join(dir, p)).toString('base64'), statSync(join(dir, p)).mtimeMs]);

test('validate golden: the findings on each golden vault and the fixture vault', () => {
  const vaults = [...globSync('golden/**/vault', { cwd: tests }).map((dir) => join(tests, dir)), fixture];
  const findings = vaults.flatMap((vault) => {
    const result = validate([vault, '--json']);
    expect(result.stderr).toBe('');
    return (JSON.parse(result.stdout) as { note: string }[]).map((f) => ({ ...f, note: `${relative(tests, vault)}/${f.note}` }));
  });
  findings.sort((a, b) => (a.note < b.note ? -1 : a.note > b.note ? 1 : 0));
  expect(vaults).toHaveLength(5);
  expect(findings).toEqual(JSON.parse(readFileSync(join(fixture, 'findings.json'), 'utf8')));
});

test('validate exit codes: 1 with findings, 0 without, 2 on a bad call, and the vault unchanged', () => {
  const broken = folder();
  cpSync(fixture, broken, { recursive: true });
  const clean = folder();
  cpSync(join(tests, 'golden/second-brain/daily/vault'), clean, { recursive: true });
  const before = [files(broken), files(clean)];

  const found = validate([broken]);
  expect(found.stdout.split('\n').slice(0, 2)).toEqual([
    'daily/2026-12-01.md:1 parse front matter: the front matter opened on line 1 has no closing ---',
    'projects/shop.md:2 schema front matter status: Invalid option: expected one of "active"|"paused"|"done"',
  ]);
  expect(found.status).toBe(1);

  // Without a folder, the vault of the config folder.
  const config = folder();
  writeFileSync(join(config, 'config.json'), JSON.stringify({ vault: clean }));
  const none = validate([], config);
  expect([none.stdout, none.stderr, none.status]).toEqual(['', '', 0]);

  const relativeHome = validate([], 'brain');
  expect([relativeHome.stderr, relativeHome.status]).toEqual(['sb validate: SECOND_BRAIN_HOME must be an absolute path: brain\n', 2]);
  expect(validate([broken, clean]).status).toBe(2);
  expect(validate([join(broken, 'missing')]).status).toBe(2);
  expect([files(broken), files(clean)]).toEqual(before);
});

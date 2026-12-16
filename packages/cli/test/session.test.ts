import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { schemaFile } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const templates = join(repo, 'test/fixtures/product/templates');

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(config: Record<string, unknown>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-session-')));
  scratch.push(dir);
  const vault = join(dir, 'vault');
  const configDir = join(dir, 'config');
  mkdirSync(vault);
  mkdirSync(configDir);
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ vault, ...config }, null, 2));
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: configDir };
  const start = () => spawnSync(process.execPath, [cvault, 'session', 'start', '--templates', templates, '--schema', schemaFile], {
    env, input: JSON.stringify({ folders: [vault] }), encoding: 'utf8',
  });
  const readCfg = () => JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'));
  return { start, readCfg, vault };
}

test('people key: a session start leaves a config with a people key as it is and prints no notice for it', () => {
  const { start, readCfg } = setup({ profile: 'personal', people: 'roles' });
  const run = start();
  expect([run.stderr, run.status]).toEqual(['', 0]);
  expect(run.stdout).not.toContain('roles');
  expect(readCfg()).toEqual(expect.objectContaining({ people: 'roles', profile: 'personal' }));
});

test('schema.json session start: a session start writes a missing schema.json, keeps one that is there and names an invalid one', () => {
  const { start, vault } = setup({});
  const schema = join(vault, 'schema.json');
  expect(readdirSync(vault)).not.toContain('schema.json');
  const first = start();
  expect([first.stderr, first.status]).toEqual(['', 0]);
  expect(first.stdout).toMatch(/^second-brain vault: /);
  expect(readFileSync(schema, 'utf8')).toBe(readFileSync(schemaFile, 'utf8'));
  writeFileSync(schema, '{}');
  const second = start();
  expect([second.stdout, second.stderr, second.status]).toEqual([`second-brain: ${schema}: type: Invalid input: expected string, received undefined\n`, '', 0]);
  expect(readFileSync(schema, 'utf8')).toBe('{}');
});

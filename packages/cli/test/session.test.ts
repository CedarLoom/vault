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

test('roles notice once: people "roles" prints one notice and drops the key; other values drop quietly; missing key gets none', () => {
  const notice = 'second-brain notice: roles mode is gone; real names are written in the vault from now on. Tell the user once.';

  // With people: "roles", the first session start prints the notice and removes the key; the second prints none.
  const roles = setup({ profile: 'personal', people: 'roles' });
  const first = roles.start();
  expect([first.stderr, first.status]).toEqual(['', 0]);
  expect(first.stdout).toContain(notice);
  expect(roles.readCfg()).not.toHaveProperty('people');
  expect(roles.readCfg().profile).toBe('personal');

  const second = roles.start();
  expect([second.stderr, second.status]).toEqual(['', 0]);
  expect(second.stdout).not.toContain('roles mode is gone');

  // With another people value, the key is dropped silently with no notice.
  const names = setup({ people: 'names' });
  const namesRun = names.start();
  expect([namesRun.stderr, namesRun.status]).toEqual(['', 0]);
  expect(namesRun.stdout).not.toContain('roles mode is gone');
  expect(names.readCfg()).not.toHaveProperty('people');

  // Without a people key, no notice is printed.
  const plain = setup({});
  const plainRun = plain.start();
  expect([plainRun.stderr, plainRun.status]).toEqual(['', 0]);
  expect(plainRun.stdout).not.toContain('roles mode is gone');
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

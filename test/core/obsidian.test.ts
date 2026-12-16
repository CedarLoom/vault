import assert from 'node:assert/strict';
import { closeSync, cpSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test, vi } from 'vitest';
import { prepareVault } from '../../src/core/index.ts';
import { newVault } from './shipped.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

// What a step printed and whether it failed, as the command prints it: its lines, or its error as stderr with status 1.
async function step(work: () => string | Promise<string>) {
  try {
    return { status: 0, stdout: `${await work()}\n`, stderr: '' };
  } catch (error) {
    return { status: 1, stdout: '', stderr: `${(error as Error).message}\n` };
  }
}

// A scratch HOME with a plugin folder holding obsidian/.
function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'second-brain-')));
  dirs.push(home);
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', '');
  const plugin = join(home, 'plugin');
  cpSync(join(root, 'test/fixtures/product/obsidian'), join(plugin, 'obsidian'), { recursive: true });
  const vaultAt = (path: string) => newVault(path.replace(/^~/, home));
  const vault = join(home, 'brain');
  return { home, vault, plugin, vaultAt };
}

// Path, modification time and content of every file under the folder, dot files included.
function snapshot(dir: string, out: Record<string, [number, string]> = {}) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) snapshot(p, out);
    else {
      const fd = openSync(p);
      try { out[p] = [fstatSync(fd).mtimeMs, readFileSync(fd, 'utf8')]; } finally { closeSync(fd); }
    }
  }
  return out;
}

test('a fresh vault gets the two views and the home note, and a rerun changes nothing', async () => {
  const { vaultAt, vault, plugin } = setup();
  vaultAt('~/brain');
  const prepared = await step(() => prepareVault(vault, plugin));
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(prepared.stdout, 'created Projects.base\ncreated People.base\ncreated Home.md\n');
  assert.match(readFileSync(join(vault, 'Projects.base'), 'utf8'), /file\.inFolder\("projects"\)[\s\S]*?views:\n {2}- type: cards\n[^-]*?property: note\.status\n[\s\S]*?- type: table\n/);
  assert.match(readFileSync(join(vault, 'People.base'), 'utf8'), /file\.inFolder\("people"\)[\s\S]*property: note\.relation/);
  const home = readFileSync(join(vault, 'Home.md'), 'utf8');
  assert.ok(home.startsWith('# Home\n\n![[Projects.base]]\n'), home);
  assert.deepEqual([...home.matchAll(/^```query\n(.*)\n```$/gm)].map((m) => m[1]), [
    'path:/^(projects|daily)\\// task-todo:/./',
    'path:/^(projects|daily)\\// task-todo:"owe::"',
    'path:/^(projects|daily)\\// task-todo:"wait::"',
    'path:/^projects\\// "[status:: accepted]"',
  ]);

  const before = snapshot(vault);
  const again = await step(() => prepareVault(vault, plugin));
  assert.equal(again.status, 0);
  assert.equal(again.stdout, 'kept Projects.base\nkept People.base\nkept Home.md\n');
  assert.deepEqual(snapshot(vault), before);
});

test('settings and views the user changed are kept and named, never overwritten', async () => {
  const { vaultAt, vault, plugin } = setup();
  vaultAt('~/brain');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, '.obsidian/core-plugins.json'), '{"bases":false,"graph":true}');
  writeFileSync(join(vault, 'Projects.base'), 'my own view\n');
  writeFileSync(join(vault, 'Home.md'), '# My home\n');
  const before = snapshot(join(vault, '.obsidian'));

  const prepared = await step(() => prepareVault(vault, plugin));
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(prepared.stdout, 'kept Projects.base\ncreated People.base\nkept Home.md\nBases is off in .obsidian/core-plugins.json: switch it on under Settings > Core plugins\n');
  assert.equal(readFileSync(join(vault, 'Projects.base'), 'utf8'), 'my own view\n');
  assert.equal(readFileSync(join(vault, 'Home.md'), 'utf8'), '# My home\n');
  const after = snapshot(join(vault, '.obsidian'));
  for (const [p, v] of Object.entries(before)) assert.deepEqual(after[p], v, p);
});

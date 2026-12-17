import assert from 'node:assert/strict';
import { chmodSync, closeSync, cpSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

// prepareVault with a config folder of its own, outside the vault, which holds the vault lock.
function prep(vault: string, plugin: string) {
  const config = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-config-')));
  dirs.push(config);
  return prepareVault(config, vault, plugin, { client: 'cli' });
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

// Path, modification time and content of every file under the folder, dot files included; a link is left out.
function snapshot(dir: string, out: Record<string, [number, string]> = {}) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) snapshot(p, out);
    else if (e.isFile()) {
      const fd = openSync(p);
      try { out[p] = [fstatSync(fd).mtimeMs, readFileSync(fd, 'utf8')]; } finally { closeSync(fd); }
    }
  }
  return out;
}

test('a fresh vault gets the two views and the home note, and a rerun changes nothing', async () => {
  const { vaultAt, vault, plugin } = setup();
  vaultAt('~/brain');
  const prepared = await step(() => prep(vault, plugin));
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(prepared.stdout, 'created Home.md\ncreated People.base\ncreated Projects.base\n');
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
  const again = await step(() => prep(vault, plugin));
  assert.equal(again.status, 0);
  assert.equal(again.stdout, 'kept Home.md\nkept People.base\nkept Projects.base\n');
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

  const prepared = await step(() => prep(vault, plugin));
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(prepared.stdout, 'kept Home.md\ncreated People.base\nkept Projects.base\nBases is off in .obsidian/core-plugins.json: switch it on under Settings > Core plugins\n');
  assert.equal(readFileSync(join(vault, 'Projects.base'), 'utf8'), 'my own view\n');
  assert.equal(readFileSync(join(vault, 'Home.md'), 'utf8'), '# My home\n');
  const after = snapshot(join(vault, '.obsidian'));
  for (const [p, v] of Object.entries(before)) assert.deepEqual(after[p], v, p);
});

test('obsidian prepare copies every file of obsidian/, subfolders and .obsidian/ included, and keeps them on a rerun', async () => {
  const { vaultAt, vault, plugin } = setup();
  vaultAt('~/brain');
  mkdirSync(join(plugin, 'obsidian', '.obsidian'));
  mkdirSync(join(plugin, 'obsidian', 'maps'));
  writeFileSync(join(plugin, 'obsidian', 'Topics.base'), 'views:\n  - type: table\n');
  writeFileSync(join(plugin, 'obsidian', '.obsidian', 'graph.json'), '{"colorGroups":[]}\n');
  writeFileSync(join(plugin, 'obsidian', 'maps', 'Map.canvas'), '{"nodes":[],"edges":[]}\n');
  const prepared = await step(() => prep(vault, plugin));
  assert.equal(prepared.stdout, 'created .obsidian/graph.json\ncreated Home.md\ncreated People.base\ncreated Projects.base\n' +
    'created Topics.base\ncreated maps/Map.canvas\n', prepared.stderr);
  assert.equal(readFileSync(join(vault, 'Topics.base'), 'utf8'), 'views:\n  - type: table\n');
  assert.equal(readFileSync(join(vault, '.obsidian', 'graph.json'), 'utf8'), '{"colorGroups":[]}\n');
  assert.equal(readFileSync(join(vault, 'maps', 'Map.canvas'), 'utf8'), '{"nodes":[],"edges":[]}\n');
  const before = snapshot(vault);
  const again = await step(() => prep(vault, plugin));
  assert.equal(again.stdout, 'kept .obsidian/graph.json\nkept Home.md\nkept People.base\nkept Projects.base\nkept Topics.base\nkept maps/Map.canvas\n');
  assert.deepEqual(snapshot(vault), before);
});

test('obsidian prepare never overwrites a file, and refuses a link, a raw folder or an unreadable file before any copy', async () => {
  const { vaultAt, vault, plugin, home } = setup();
  vaultAt('~/brain');
  const source = (rel: string, text: string) => {
    mkdirSync(join(plugin, 'obsidian', rel, '..'), { recursive: true });
    writeFileSync(join(plugin, 'obsidian', rel), text);
  };
  source('.obsidian/app.json', '{"attachmentFolderPath":"attachments"}\n');
  source('.DS_Store', 'finder');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, '.obsidian', 'app.json'), '{"vimMode":true}');
  // A link at a file's own path is kept, never written through.
  writeFileSync(join(home, 'mine.md'), '# Mine\n');
  symlinkSync(join(home, 'mine.md'), join(vault, 'Home.md'));
  const kept = await step(() => prep(vault, plugin));
  assert.equal(kept.stdout, 'kept .obsidian/app.json\nkept Home.md\ncreated People.base\ncreated Projects.base\n', kept.stderr);
  assert.equal(readFileSync(join(vault, '.obsidian', 'app.json'), 'utf8'), '{"vimMode":true}');
  assert.equal(readFileSync(join(home, 'mine.md'), 'utf8'), '# Mine\n');
  assert.equal(readdirSync(vault).includes('.DS_Store'), false);

  // Each refusal copies nothing into a fresh vault.
  const fresh = join(home, 'fresh');
  vaultAt('~/fresh');
  const before = snapshot(fresh);
  const refused = async (message: string) => {
    const prior = snapshot(fresh);
    const result = await step(() => prep(fresh, plugin));
    assert.deepEqual([result.status, result.stderr], [1, `${message}\n`]);
    assert.deepEqual(snapshot(fresh), prior);
  };
  writeFileSync(join(home, 'secret.txt'), 'secret\n');
  symlinkSync(join(home, 'secret.txt'), join(plugin, 'obsidian', 'Linked.base'));
  await refused('obsidian/Linked.base is a symbolic link: obsidian/ may hold only files and folders');
  rmSync(join(plugin, 'obsidian', 'Linked.base'));
  source('inbox/x.md', '# X\n');
  await refused('obsidian/inbox/x.md would land in inbox/, a raw folder or a folder of the schema: nothing was copied');
  rmSync(join(plugin, 'obsidian', 'inbox'), { recursive: true });
  source('Projects/X.md', '# X\n');
  await refused('obsidian/Projects/X.md would land in Projects/, a raw folder or a folder of the schema: nothing was copied');
  rmSync(join(plugin, 'obsidian', 'Projects'), { recursive: true });
  const settings = join(plugin, 'obsidian', '.obsidian');
  const moved = join(home, 'settings');
  cpSync(settings, moved, { recursive: true });
  rmSync(settings, { recursive: true });
  symlinkSync(moved, settings);
  await refused('obsidian/.obsidian is a symbolic link: obsidian/ may hold only files and folders');
  rmSync(settings);
  cpSync(moved, settings, { recursive: true });
  if (process.getuid?.() !== 0) {
    source('Locked.base', 'views:\n');
    chmodSync(join(plugin, 'obsidian', 'Locked.base'), 0o000);
    const locked = await step(() => prep(fresh, plugin));
    assert.match(locked.stderr, /EACCES/);
    assert.deepEqual(snapshot(fresh), before);
    rmSync(join(plugin, 'obsidian', 'Locked.base'));
  }
  const outside = join(home, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(fresh, '.obsidian'));
  await refused('.obsidian in the vault is a symbolic link: nothing was copied');
  assert.deepEqual(readdirSync(outside), []);
  rmSync(join(fresh, '.obsidian'));
  writeFileSync(join(fresh, '.obsidian'), '');
  await refused('.obsidian in the vault is no folder: nothing was copied');
  rmSync(join(fresh, '.obsidian'));
  mkdirSync(join(fresh, 'Home.md'));
  await refused('Home.md in the vault is a folder: nothing was copied');
});

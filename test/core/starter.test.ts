import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createStarter, ensureVault, vaultFolder } from '../../src/core/index.ts';
import { withSchema } from './shipped.ts';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

test('a starter whose notes share a new folder writes them all in one commit', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-starter-')));
  dirs.push(home);
  writeFileSync(join(home, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  const config = join(home, 'config');
  mkdirSync(config);
  const vault = vaultFolder(join(home, 'brain'), '/c/config.json', true);
  withSchema(vault);
  ensureVault(vault, '/c/config.json');
  const git = (...args: string[]) => spawnSync('git', args, { cwd: vault, encoding: 'utf8' }).stdout;
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  const plugin = join(home, 'plugin');
  for (const [path, text] of [['a/One.md', '# One\n'], ['a/deep/Two.md', '# Two\n'], ['a/Three.md', '# Three\n'], ['b/Four.md', '# Four\n']]) {
    mkdirSync(join(plugin, 'starters/team', path, '..'), { recursive: true });
    writeFileSync(join(plugin, 'starters/team', path), text);
  }
  expect(await createStarter(config, vault, plugin, 'team', { client: 'cvault' }))
    .toBe('created a/One.md\ncreated a/Three.md\ncreated a/deep/Two.md\ncreated b/Four.md');
  expect(git('show', '--name-only', '--format=%s', 'HEAD'))
    .toBe('cvault: starter in a/One.md, a/Three.md, a/deep/Two.md, b/Four.md\n\na/One.md\na/Three.md\na/deep/Two.md\nb/Four.md\n');
  expect(readFileSync(join(vault, 'a/deep/Two.md'), 'utf8')).toBe('# Two\n');
  expect(git('status', '--porcelain')).toBe('');
});

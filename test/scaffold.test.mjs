import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkManifests, writeManifests } from '../hosts/manifests.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function readJson(relPath) {
  return JSON.parse(readFileSync(join(repoRoot, relPath), 'utf8'));
}

describe('monorepo scaffold', () => {
  it('has no manifest drift, stale files, or symlinks', () => {
    expect(checkManifests(repoRoot)).toEqual([]);
  });

  it('has no plugin.json at the repository root', () => {
    for (const relPath of [
      'plugin.json',
      '.claude-plugin/plugin.json',
      '.codex-plugin/plugin.json',
      '.antigravity-plugin/plugin.json',
      '.github/plugin/plugin.json',
    ]) {
      expect(existsSync(join(repoRoot, relPath))).toBe(false);
    }
  });

  it('generates all three root marketplace catalogs for both packs', () => {
    const claude = readJson('.claude-plugin/marketplace.json');
    expect(claude.name).toBe('cedarloom-knowledge');
    expect(claude.plugins.map((p) => [p.name, p.source])).toEqual([
      ['cedarloom-second-brain', './packs/second-brain'],
      ['cedarloom-wiki', './packs/wiki'],
    ]);

    const codex = readJson('.agents/plugins/marketplace.json');
    expect(codex.name).toBe('cedarloom-knowledge');
    expect(codex.interface).toEqual({ displayName: 'CedarLoom Knowledge' });
    expect(codex.plugins.map((p) => [p.name, p.source, p.policy, p.category])).toEqual([
      [
        'cedarloom-second-brain',
        { source: 'local', path: './packs/second-brain' },
        { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        'Productivity',
      ],
      [
        'cedarloom-wiki',
        { source: 'local', path: './packs/wiki' },
        { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        'Productivity',
      ],
    ]);

    const copilot = readJson('.github/plugin/marketplace.json');
    expect(copilot.name).toBe('cedarloom-knowledge');
    expect(copilot.metadata).toEqual({ description: claude.description });
    expect(copilot.plugins.map((p) => [p.name, p.source, p.version])).toEqual([
      ['cedarloom-second-brain', './packs/second-brain', '1.0.0'],
      ['cedarloom-wiki', './packs/wiki', '1.0.0'],
    ]);
  });

  it('generates SessionStart-only hooks for second-brain and none for wiki', () => {
    const claudeHooks = readJson('packs/second-brain/hooks/hooks.json');
    expect(Object.keys(claudeHooks.hooks)).toEqual(['SessionStart']);
    expect(claudeHooks.hooks.SessionStart[0].hooks[0].command).toBe(
      'node "${CLAUDE_PLUGIN_ROOT}/hooks/hook.mjs" --host claude-code start',
    );

    const codexHooks = readJson('packs/second-brain/hooks/codex.json');
    expect(Object.keys(codexHooks.hooks)).toEqual(['SessionStart']);
    expect(codexHooks.hooks.SessionStart[0].hooks[0].command).toBe(
      'node "$PLUGIN_ROOT/hooks/hook.mjs" --host codex start',
    );

    const agyHooks = readJson('packs/second-brain/hooks.json');
    expect(Object.keys(agyHooks['cedarloom-second-brain'])).toEqual(['SessionStart']);
    expect(agyHooks['cedarloom-second-brain'].SessionStart[0].command).toBe(
      'node ./hooks/hook.mjs --host antigravity start',
    );

    const copilotHooks = readJson('packs/second-brain/hooks/copilot.json');
    expect(copilotHooks.version).toBe(1);
    expect(Object.keys(copilotHooks.hooks)).toEqual(['sessionStart']);
    expect(copilotHooks.hooks.sessionStart[0].bash).toBe(
      'node "$PLUGIN_ROOT/hooks/hook.mjs" --host copilot start',
    );

    const wikiCodex = readJson('packs/wiki/.codex-plugin/plugin.json');
    const wikiCopilot = readJson('packs/wiki/.github/plugin/plugin.json');
    expect(wikiCodex.hooks).toBeUndefined();
    expect(wikiCopilot.hooks).toBeUndefined();
    for (const relPath of [
      'packs/wiki/hooks.json',
      'packs/wiki/hooks/hooks.json',
      'packs/wiki/hooks/codex.json',
      'packs/wiki/hooks/copilot.json',
    ]) {
      expect(existsSync(join(repoRoot, relPath))).toBe(false);
    }
  });

  it('keeps yaml as the sole runtime dependency of @cedarloom/vault', () => {
    const cliPkg = readJson('cli/package.json');
    expect(cliPkg.name).toBe('@cedarloom/vault');
    expect(cliPkg.version).toBe('1.0.0');
    expect(cliPkg.dependencies).toEqual({ yaml: '2.9.1' });
  });

  it('syncs hermes/ as real files, prunes stale files, and flags symlinks', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'vault-manifests-'));
    try {
      mkdirSync(join(scratch, 'hosts'), { recursive: true });
      copyFileSync(join(repoRoot, 'hosts/plugins.json'), join(scratch, 'hosts/plugins.json'));
      mkdirSync(join(scratch, 'hermes/guard'), { recursive: true });
      writeFileSync(join(scratch, 'hermes/guard/plugin.yaml'), 'name: cedarloom-guard\n');
      writeFileSync(join(scratch, 'hermes/old.txt'), 'remove me\n');

      writeManifests(scratch);
      expect(checkManifests(scratch)).toEqual([]);
      expect(lstatSync(join(scratch, 'packs/second-brain/hermes/guard/plugin.yaml')).isFile()).toBe(true);
      expect(lstatSync(join(scratch, 'packs/wiki/hermes/guard/plugin.yaml')).isSymbolicLink()).toBe(false);

      // Drift detection on synced file.
      writeFileSync(join(scratch, 'packs/wiki/hermes/guard/plugin.yaml'), 'changed\n');
      expect(checkManifests(scratch)).toContain('drift: packs/wiki/hermes/guard/plugin.yaml');

      // Stale pruning when source file is removed.
      unlinkSync(join(scratch, 'hermes/old.txt'));
      expect(checkManifests(scratch)).toContain('stale: packs/second-brain/hermes/old.txt');
      writeManifests(scratch);
      expect(existsSync(join(scratch, 'packs/second-brain/hermes/old.txt'))).toBe(false);
      expect(checkManifests(scratch)).toEqual([]);

      // Symlink detection inside packs/.
      symlinkSync(join(scratch, 'hosts/plugins.json'), join(scratch, 'packs/wiki/link.json'));
      expect(checkManifests(scratch)).toContain('symlink: packs/wiki/link.json');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

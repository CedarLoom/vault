import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkManifests, generateManifests, loadSource, writeManifests } from '../hosts/manifests.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const requireFromCli = createRequire(new URL('../cli/package.json', import.meta.url));
const YAML = requireFromCli('yaml');

const SHA_PIN_RE = /^[^@\s]+@[0-9a-f]{40}$/;

function readJson(relPath) {
  return JSON.parse(readFileSync(join(repoRoot, relPath), 'utf8'));
}

function walkEntries(relDir) {
  const absDir = join(repoRoot, relDir);
  const out = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    out.push({ rel, entry });
    if (entry.isDirectory()) out.push(...walkEntries(rel));
  }
  return out;
}

describe('manifests and repository contracts', () => {
  it('exits 0 from node hosts/manifests.mjs --check with zero drift', () => {
    const res = spawnSync(process.execPath, [join(repoRoot, 'hosts/manifests.mjs'), '--check'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(res.status, res.stderr || res.stdout).toBe(0);
    expect(checkManifests(repoRoot)).toEqual([]);
  });

  it('has zero symlinks anywhere under packs/', () => {
    const symlinks = walkEntries('packs')
      .filter(({ entry }) => entry.isSymbolicLink())
      .map(({ rel }) => rel);
    expect(symlinks).toEqual([]);
  });

  it('keeps all skill folder names unique across both packs', () => {
    const listSkills = (pack) =>
      readdirSync(join(repoRoot, 'packs', pack, 'skills'), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();

    const brainSkills = listSkills('second-brain');
    const wikiSkills = listSkills('wiki');
    expect(brainSkills).toEqual(['brain-ask', 'brain-daily', 'brain-ingest', 'brain-setup', 'brain-weekly']);
    expect(wikiSkills).toEqual(['wiki-ask', 'wiki-ingest', 'wiki-lint', 'wiki-setup']);

    const combined = [...brainSkills, ...wikiSkills];
    expect(new Set(combined).size).toBe(combined.length);
  });

  it('has no hooks directory or hooks.json inside packs/wiki/', () => {
    expect(existsSync(join(repoRoot, 'packs/wiki/hooks'))).toBe(false);
    expect(existsSync(join(repoRoot, 'packs/wiki/hooks.json'))).toBe(false);
    const hookFiles = walkEntries('packs/wiki')
      .map(({ rel }) => rel)
      .filter((rel) => rel === 'packs/wiki/hooks' || rel.startsWith('packs/wiki/hooks/') || rel.endsWith('/hooks.json'));
    expect(hookFiles).toEqual([]);
  });

  it('keeps second-brain hook.mjs under 50 lines and session.md under 600 chars', () => {
    const hookText = readFileSync(join(repoRoot, 'packs/second-brain/hooks/hook.mjs'), 'utf8');
    const hookLines = hookText.trimEnd().split(/\r?\n/).length;
    expect(hookLines).toBeLessThan(50);

    const sessionText = readFileSync(join(repoRoot, 'packs/second-brain/templates/session.md'), 'utf8');
    expect(sessionText.length).toBeLessThan(600);
  });

  it('parses Brain.base as valid YAML without kanban or file.mtime', () => {
    const raw = readFileSync(join(repoRoot, 'packs/second-brain/obsidian/Brain.base'), 'utf8');
    expect(raw.toLowerCase()).not.toContain('kanban');
    expect(raw).not.toContain('file.mtime');

    const doc = YAML.parseDocument(raw);
    expect(doc.errors).toEqual([]);
    const parsed = doc.toJS();
    expect(parsed).toBeTypeOf('object');
    expect(Array.isArray(parsed.views)).toBe(true);
    expect(parsed.views.length).toBeGreaterThan(0);
    for (const view of parsed.views) {
      expect(view.type).not.toBe('kanban');
    }
  });

  it('parses wiki-checks.yml as valid YAML with all uses pinned to 40-char SHAs', () => {
    const raw = readFileSync(join(repoRoot, 'packs/wiki/templates/wiki-checks.yml'), 'utf8');
    const doc = YAML.parseDocument(raw);
    expect(doc.errors).toEqual([]);
    const parsed = doc.toJS();
    expect(parsed?.jobs).toBeTypeOf('object');

    const uses = [];
    for (const job of Object.values(parsed.jobs)) {
      if (typeof job?.uses === 'string') uses.push(job.uses);
      for (const step of job?.steps ?? []) {
        if (typeof step?.uses === 'string') uses.push(step.uses);
      }
    }
    expect(uses.length).toBeGreaterThan(0);
    for (const ref of uses) {
      expect(ref, `unpinned action: ${ref}`).toMatch(SHA_PIN_RE);
    }
  });

  it('contains only valid JSON files under packs/, .claude-plugin/, .agents/, .github/plugin/, and hosts/', () => {
    const jsonFiles = [];
    for (const dir of ['packs', '.claude-plugin', '.agents', '.github/plugin', 'hosts']) {
      for (const { rel, entry } of walkEntries(dir)) {
        if (entry.isFile() && rel.endsWith('.json')) jsonFiles.push(rel);
      }
    }
    expect(jsonFiles.length).toBeGreaterThan(0);
    for (const rel of jsonFiles) {
      expect(() => JSON.parse(readFileSync(join(repoRoot, rel), 'utf8')), rel).not.toThrow();
    }
  });

  it('has no plugin.json at the repository root', () => {
    for (const relPath of [
      'plugin.json',
      '.claude-plugin/plugin.json',
      '.codex-plugin/plugin.json',
      '.antigravity-plugin/plugin.json',
      '.github/plugin/plugin.json',
    ]) {
      expect(existsSync(join(repoRoot, relPath)), relPath).toBe(false);
    }
  });

  it('has zero em dashes or private company names across packs/, hermes/, and cli/src/', () => {
    const forbidden = [
      ['em dash', /\u2014/],
      ['private name 1', new RegExp(`\\b${['S', 'A', 'P'].join('')}\\b`)],
      ['private name 2', new RegExp(['Pi', 'Metry'].join(''), 'i')],
      ['private name 3', new RegExp(['Sand', 'castle'].join(''), 'i')],
    ];
    const hits = [];
    for (const dir of ['packs', 'hermes', 'cli/src']) {
      for (const { rel, entry } of walkEntries(dir)) {
        if (!entry.isFile()) continue;
        const text = readFileSync(join(repoRoot, rel), 'utf8');
        for (const [label, re] of forbidden) {
          if (re.test(text)) hits.push(`${rel}: ${label}`);
        }
      }
    }
    expect(hits).toEqual([]);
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

    const expectedVersion = readJson('.release-please-manifest.json')['.'];
    expect(expectedVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(readJson('hosts/plugins.json').version).toBe(expectedVersion);

    const copilot = readJson('.github/plugin/marketplace.json');
    expect(copilot.name).toBe('cedarloom-knowledge');
    expect(copilot.metadata).toEqual({ description: claude.description });
    expect(copilot.plugins.map((p) => [p.name, p.source, p.version])).toEqual([
      ['cedarloom-second-brain', './packs/second-brain', expectedVersion],
      ['cedarloom-wiki', './packs/wiki', expectedVersion],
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
  });

  it('keeps yaml as the sole runtime dependency of @cedarloom/vault', () => {
    const cliPkg = readJson('cli/package.json');
    const expectedVersion = readJson('.release-please-manifest.json')['.'];
    expect(cliPkg.name).toBe('@cedarloom/vault');
    expect(cliPkg.version).toBe(expectedVersion);
    expect(cliPkg.dependencies).toEqual({ yaml: '2.9.1' });
  });

  it('lists every versioned generated manifest in release-please-config.json extra-files', () => {
    const source = loadSource(repoRoot);
    const v1 = generateManifests({ ...source, version: '0.0.1' });
    const v2 = generateManifests({ ...source, version: '99.98.97' });
    const versionedGenerated = Object.keys(v1)
      .filter((relPath) => v1[relPath] !== v2[relPath])
      .sort();

    const rpConfig = readJson('release-please-config.json');
    const extraFiles = rpConfig.packages?.['.']?.['extra-files'] ?? [];
    const byPath = new Map(extraFiles.map((entry) => [entry.path, entry]));

    expect(versionedGenerated).toHaveLength(9);
    for (const relPath of ['cli/package.json', 'hosts/plugins.json', ...versionedGenerated]) {
      const entry = byPath.get(relPath);
      expect(entry, `missing from release-please-config.json extra-files: ${relPath}`).toBeDefined();
      expect(entry.type).toBe('json');
      if (relPath === '.github/plugin/marketplace.json') {
        expect(entry.jsonpath).toBe('$.plugins[*].version');
      } else {
        expect(entry.jsonpath).toBe('$.version');
      }
    }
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

      writeFileSync(join(scratch, 'packs/wiki/hermes/guard/plugin.yaml'), 'changed\n');
      expect(checkManifests(scratch)).toContain('drift: packs/wiki/hermes/guard/plugin.yaml');

      unlinkSync(join(scratch, 'hermes/old.txt'));
      expect(checkManifests(scratch)).toContain('stale: packs/second-brain/hermes/old.txt');
      writeManifests(scratch);
      expect(existsSync(join(scratch, 'packs/second-brain/hermes/old.txt'))).toBe(false);
      expect(checkManifests(scratch)).toEqual([]);

      symlinkSync(join(scratch, 'hosts/plugins.json'), join(scratch, 'packs/wiki/link.json'));
      expect(checkManifests(scratch)).toContain('symlink: packs/wiki/link.json');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

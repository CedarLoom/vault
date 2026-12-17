import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseYaml } from '../packs/second-brain/skills/brain-setup/scripts/check.mjs';

const requireFromCli = createRequire(new URL('../cli/package.json', import.meta.url));
const { parse: parseYamlLib } = requireFromCli('yaml');

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const hookPath = join(repoRoot, 'packs/second-brain/hooks/hook.mjs');
const sessionPath = join(repoRoot, 'packs/second-brain/templates/session.md');
const checkPath = join(repoRoot, 'packs/second-brain/skills/brain-setup/scripts/check.mjs');
const packSkillsDir = join(repoRoot, 'packs/second-brain/skills');

const HINT = 'second-brain: run /brain-setup to configure your vault.';
const HOSTS = ['claude-code', 'codex', 'antigravity', 'copilot'];

function runHook(host, cvaultHome) {
  const res = spawnSync(process.execPath, [hookPath, '--host', host, 'start'], {
    encoding: 'utf8',
    env: { ...process.env, CVAULT_HOME: cvaultHome },
  });
  expect(res.error).toBeUndefined();
  expect(res.status).toBe(0);
  expect(res.stderr).toBe('');
  return JSON.parse(res.stdout);
}

function expectHostShape(host, payload, expectedText) {
  if (host === 'claude-code' || host === 'codex') {
    expect(payload).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: expectedText,
      },
    });
  } else if (host === 'antigravity') {
    expect(payload).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: expectedText } }],
    });
  } else {
    expect(payload).toEqual({ additionalContext: expectedText });
  }
}

function withScratch(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sb-hooks-test-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('second-brain SessionStart hook', () => {
  it('stays under 50 lines and session.md stays under 600 chars', () => {
    const hookSrc = readFileSync(hookPath, 'utf8');
    const lineCount = hookSrc.split('\n').length - (hookSrc.endsWith('\n') ? 1 : 0);
    expect(lineCount).toBeLessThan(50);

    const sessionSrc = readFileSync(sessionPath, 'utf8');
    expect(sessionSrc.length).toBeLessThan(600);
    expect(Buffer.byteLength(sessionSrc, 'utf8')).toBeLessThan(600);
  });

  it('outputs exact host JSON with vault context when configured in personal mode', () => {
    const session = readFileSync(sessionPath, 'utf8').trimEnd();
    withScratch((dir) => {
      const vault = join(dir, 'my-vault');
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ vault, mode: 'personal' }));
      const expected = `vault: ${vault}\ninbox: ${vault}/inbox/\nrules: ${vault}/rules.md\n${session}`;
      for (const host of HOSTS) {
        expectHostShape(host, runHook(host, dir), expected);
      }
    });
  });

  it('outputs setup hint when unconfigured', () => {
    withScratch((dir) => {
      const missing = join(dir, 'does-not-exist');
      for (const host of HOSTS) {
        expectHostShape(host, runHook(host, missing), HINT);
      }
    });
  });

  it('outputs setup hint when mode is not personal', () => {
    withScratch((dir) => {
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ vault: '/tmp/wiki', mode: 'team' }));
      for (const host of HOSTS) {
        expectHostShape(host, runHook(host, dir), HINT);
      }
    });
  });

  it('outputs setup hint when config.json is malformed JSON', () => {
    withScratch((dir) => {
      writeFileSync(join(dir, 'config.json'), '{ not valid json');
      for (const host of HOSTS) {
        expectHostShape(host, runHook(host, dir), HINT);
      }
    });
  });
});

describe('second-brain Obsidian views', () => {
  it('parses Brain.base as valid YAML with three table views and no kanban or file.mtime', () => {
    const raw = readFileSync(join(repoRoot, 'packs/second-brain/obsidian/Brain.base'), 'utf8');
    expect(raw).not.toContain('kanban');
    expect(raw).not.toContain('file.mtime');
    const parsed = parseYamlLib(raw);
    expect(Array.isArray(parsed.views)).toBe(true);
    expect(parsed.views.map((v) => v.name)).toEqual(['Active topics', 'Research', 'Decisions']);
    for (const view of parsed.views) {
      expect(view.type).toBe('table');
    }
  });

  it('ships valid app.json and bookmarks.json', () => {
    const app = JSON.parse(readFileSync(join(repoRoot, 'packs/second-brain/obsidian/.obsidian/app.json'), 'utf8'));
    expect(app).toEqual({
      attachmentFolderPath: 'assets',
      userIgnoreFilters: ['inbox/', 'archive/'],
    });

    const bookmarks = JSON.parse(
      readFileSync(join(repoRoot, 'packs/second-brain/obsidian/.obsidian/bookmarks.json'), 'utf8'),
    );
    expect(Array.isArray(bookmarks.items)).toBe(true);
    expect(bookmarks.items.map((item) => item.path)).toEqual(['Home.md', 'Brain.base', 'rules.md']);
  });
});

describe('brain-setup check.mjs', () => {
  it('parses structured YAML accurately and ignores comments and wrong sections', () => {
    const doc = parseYaml([
      '# write_approval: true',
      'skills:',
      '  external_dirs:',
      '    - "/path/with spaces/skills" # inline comment',
      '  write_approval: true',
      'plugins:',
      '  enabled: [cedarloom-guard]',
      '  hook_callback_timeout: 5',
      'terminal:',
      '  env_passthrough:',
      "    - 'CVAULT_HOME'",
    ].join('\n'));
    expect(doc).toEqual({
      skills: { external_dirs: ['/path/with spaces/skills'], write_approval: true },
      plugins: { enabled: ['cedarloom-guard'], hook_callback_timeout: 5 },
      terminal: { env_passthrough: ['CVAULT_HOME'] },
    });

    expect(() => parseYaml('skills:\n\twrite_approval: true\n')).toThrow();
    expect(() => parseYaml('skills: [unclosed\n')).toThrow();
  });

  it('passes against a valid scratch vault and Hermes profile with --skip-binaries', () => {
    withScratch((dir) => {
      const cvaultHome = join(dir, 'cvault-home');
      const vault = join(dir, 'vault');
      const hermesRoot = join(dir, 'hermes');
      const profile = join(hermesRoot, 'profiles', 'second-brain');

      mkdirSync(cvaultHome, { recursive: true });
      mkdirSync(vault, { recursive: true });
      mkdirSync(join(profile, 'plugins', 'cedarloom-guard'), { recursive: true });
      mkdirSync(join(profile, 'scripts'), { recursive: true });

      spawnSync('git', ['init'], { cwd: vault, stdio: 'ignore' });
      spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: vault, stdio: 'ignore' });
      spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: vault, stdio: 'ignore' });
      writeFileSync(join(vault, '.gitignore'), '/inbox/\n/archive/\n/skipped.log\n/.obsidian/workspace*.json\n');
      const hookFile = join(vault, '.git', 'hooks', 'pre-commit');
      mkdirSync(join(vault, '.git', 'hooks'), { recursive: true });
      writeFileSync(hookFile, '#!/bin/sh\nexec cvault check --staged\n');
      chmodSync(hookFile, 0o755);

      writeFileSync(join(cvaultHome, 'config.json'), JSON.stringify({ vault, mode: 'personal' }));
      writeFileSync(join(profile, '.env'), `CVAULT_HOME="${cvaultHome}"\n`);
      writeFileSync(join(profile, 'plugins', 'cedarloom-guard', 'plugin.yaml'), 'name: cedarloom-guard\n');
      writeFileSync(join(profile, 'plugins', 'cedarloom-guard', '__init__.py'), 'def register(ctx): pass\n');
      const checkSh = join(profile, 'scripts', 'vault-check.sh');
      writeFileSync(checkSh, '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(checkSh, 0o755);
      writeFileSync(
        join(profile, 'config.yaml'),
        [
          'skills:',
          '  external_dirs:',
          `    - ${JSON.stringify(packSkillsDir)}`,
          '  write_approval: true',
          'plugins:',
          '  enabled:',
          '    - cedarloom-guard',
          'terminal:',
          '  env_passthrough:',
          '    - CVAULT_HOME',
        ].join('\n') + '\n',
      );

      const res = spawnSync(
        process.execPath,
        [checkPath, '--json', '--skip-binaries', '--cvault-home', cvaultHome, '--hermes-root', hermesRoot],
        { encoding: 'utf8' },
      );
      expect(res.status, res.stdout + res.stderr).toBe(0);
      const report = JSON.parse(res.stdout);
      expect(report.ok).toBe(true);

      // Verify commented-out key fails instead of matching by substring.
      writeFileSync(
        join(profile, 'config.yaml'),
        [
          'skills:',
          `  external_dirs: [${JSON.stringify(packSkillsDir)}]`,
          '  # write_approval: true',
          'plugins:',
          '  enabled: [cedarloom-guard]',
          'terminal:',
          '  env_passthrough: [CVAULT_HOME]',
        ].join('\n') + '\n',
      );
      const bad = spawnSync(
        process.execPath,
        [checkPath, '--json', '--skip-binaries', '--cvault-home', cvaultHome, '--hermes-root', hermesRoot],
        { encoding: 'utf8' },
      );
      expect(bad.status).toBe(1);
      const badReport = JSON.parse(bad.stdout);
      expect(badReport.ok).toBe(false);
      expect(badReport.results.find((r) => r.id === 'hermes-config-yaml')?.status).toBe('fail');
    });
  });
});

import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const distBin = join(repoRoot, 'cli/dist/cvault.js');

function setupEnv() {
  const root = mkdtempSync(join(tmpdir(), 'cvault-wg-'));
  const home = join(root, 'home');
  const cvaultHome = join(root, 'cvault-home');
  const vault = join(root, 'vault');
  const binDir = join(root, 'bin');
  const hookLog = join(root, 'hook.log');
  mkdirSync(home, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  const shim = join(binDir, 'cvault');
  writeFileSync(
    shim,
    `#!/bin/sh\necho "$*" >> ${JSON.stringify(hookLog)}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(distBin)} "$@"\n`,
    { mode: 0o755 },
  );
  chmodSync(shim, 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    CVAULT_HOME: cvaultHome,
    CVAULT_NO_GITLEAKS: '1',
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
  };
  const runCli = (args: string[], opts: { cwd?: string; input?: string } = {}) =>
    spawnSync(process.execPath, [distBin, ...args], { env, encoding: 'utf8', cwd: opts.cwd ?? root, input: opts.input });
  const runGit = (args: string[]) =>
    spawnSync('git', ['-C', vault, ...args], { env, encoding: 'utf8' });
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  return { root, home, cvaultHome, vault, hookLog, env, runCli, runGit, cleanup };
}

function setGitIdentity(runGit: (args: string[]) => unknown): void {
  runGit(['config', 'user.name', 'Test User']);
  runGit(['config', 'user.email', 'test@example.com']);
}

describe('write and git integration', () => {
  it('initializes idempotently, merges gitignore, and installs executable hook', () => {
    const ctx = setupEnv();
    try {
      const obs = join(ctx.root, 'obsidian');
      mkdirSync(obs, { recursive: true });
      writeFileSync(join(obs, 'Home.md'), '# Home\n');

      const r1 = ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal', '--obsidian', obs, '--json']);
      expect(r1.status, r1.stderr).toBe(0);
      expect(existsSync(join(ctx.vault, 'topics'))).toBe(true);
      expect(existsSync(join(ctx.vault, 'Home.md'))).toBe(true);
      const gi = readFileSync(join(ctx.vault, '.gitignore'), 'utf8');
      expect(gi).toContain('/inbox/');
      expect(gi).toContain('/archive/');
      expect(gi).toContain('/skipped.log');
      expect(gi).toContain('/.obsidian/workspace*.json');
      const hook = join(ctx.vault, '.git/hooks/pre-commit');
      const hookFd = openSync(hook, 'r');
      try {
        expect((fstatSync(hookFd).mode & 0o111) !== 0).toBe(true);
      } finally {
        closeSync(hookFd);
      }

      // Idempotent second run does not overwrite existing Home.md.
      writeFileSync(join(ctx.vault, 'Home.md'), '# Custom\n');
      expect(ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal']).status).toBe(0);
      expect(readFileSync(join(ctx.vault, 'Home.md'), 'utf8')).toBe('# Custom\n');
    } finally {
      ctx.cleanup();
    }
  });

  it('refuses overwriting an existing custom pre-commit hook', () => {
    const ctx = setupEnv();
    try {
      expect(ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal']).status).toBe(0);
      const customHook = join(ctx.vault, '.git/hooks/pre-commit');
      writeFileSync(customHook, '#!/bin/sh\necho custom\n', { mode: 0o755 });
      const r3 = ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal']);
      expect(r3.status).toBe(2);
      expect(readFileSync(customHook, 'utf8')).toContain('echo custom');
    } finally {
      ctx.cleanup();
    }
  });

  it('refuses a core.hooksPath that skips the check, and screens commits in a linked worktree', () => {
    const ctx = setupEnv();
    try {
      const elsewhere = join(ctx.root, 'hooks');
      mkdirSync(elsewhere);
      mkdirSync(ctx.vault);
      ctx.runGit(['init']);
      setGitIdentity(ctx.runGit);
      ctx.runGit(['config', 'core.hooksPath', elsewhere]);
      const refused = ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal']);
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain('core.hooksPath');

      ctx.runGit(['config', '--unset', 'core.hooksPath']);
      ctx.runGit(['commit', '--allow-empty', '-m', 'init']);
      const linked = join(ctx.root, 'linked');
      ctx.runGit(['worktree', 'add', linked]);
      expect(ctx.runCli(['init', '--vault', linked, '--mode', 'personal']).status).toBe(0);
      writeFileSync(join(linked, 'topics/leak.md'), `${['ghp_', 'x'.repeat(36)].join('')}\n`);
      expect(ctx.runCli(['commit']).status).toBe(1);
    } finally {
      ctx.cleanup();
    }
  });

  it('handles note add, dup exit 3, symlink block, note append dedup, and runs pre-commit hook', () => {
    const ctx = setupEnv();
    try {
      expect(ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal']).status).toBe(0);
      setGitIdentity(ctx.runGit);

      const noteFile = join(ctx.root, 'n.md');
      writeFileSync(noteFile, '---\ntitle: Alpha\nstatus: active\n---\n\n## Notes\n\n- point (source: [[s1]])\n');
      const add1 = ctx.runCli(['note', 'add', 'topics/alpha.md', '--from', noteFile]);
      expect(add1.status, add1.stderr).toBe(0);
      expect(readFileSync(join(ctx.vault, 'topics/alpha.md'), 'utf8')).toMatch(/\(source: \[\[s1\]\]\) \^[0-9a-f]{7}/);

      // Pre-commit hook executed during cvault commit.
      expect(readFileSync(ctx.hookLog, 'utf8')).toContain('check --staged');

      // Duplicate returns exit 3.
      expect(ctx.runCli(['note', 'add', 'topics/alpha.md', '--from', noteFile]).status).toBe(3);

      // Symlink blocked on destination parent.
      const outside = join(ctx.root, 'outside');
      mkdirSync(outside);
      symlinkSync(outside, join(ctx.vault, 'topics/linked'));
      expect(ctx.runCli(['note', 'add', 'topics/linked/escape.md', '--from', noteFile]).status).toBe(2);

      // Append deduplicates existing line and adds ^id to new line.
      const plan = join(ctx.root, 'append.json');
      writeFileSync(plan, JSON.stringify({
        edits: [{ path: 'topics/alpha.md', heading: '## Notes', lines: ['- point (source: [[s1]])', '- two (source: [[s2]])'] }],
      }));
      const app = ctx.runCli(['note', 'append', '--from', plan, '--json']);
      expect(app.status, app.stderr).toBe(0);
      expect(JSON.parse(app.stdout).updated).toEqual([{ path: 'topics/alpha.md', added: 1 }]);
      expect(readFileSync(join(ctx.vault, 'topics/alpha.md'), 'utf8')).toMatch(/- two \(source: \[\[s2\]\]\) \^[0-9a-f]{7}/);

      // Rewrite refused in personal mode.
      const rw = join(ctx.root, 'rw.json');
      writeFileSync(rw, JSON.stringify({ edits: [{ path: 'topics/alpha.md', property: 'status', value: 'done' }] }));
      expect(ctx.runCli(['note', 'rewrite', '--from', rw]).status).toBe(1);
    } finally {
      ctx.cleanup();
    }
  });

  it('enforces team note rewrite preview, --yes, keptIn, default branch refusal, and source add guards', () => {
    const ctx = setupEnv();
    try {
      expect(ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'team']).status).toBe(0);
      setGitIdentity(ctx.runGit);
      writeFileSync(join(ctx.vault, 'rules.md'), '# Rules\nSkip: forbiddenword\n');
      ctx.runGit(['add', 'rules.md']);
      ctx.runGit(['commit', '-m', 'init rules']);
      ctx.runGit(['branch', '-M', 'main']);

      // Source add guards.
      const validSrc = join(ctx.root, 'doc.md');
      writeFileSync(validSrc, '# Source doc\nClean text.\n');
      expect(ctx.runCli(['source', 'add', validSrc, '--to', 'sources/doc.md']).status).toBe(0);
      expect(ctx.runCli(['source', 'add', validSrc, '--to', 'sources/doc.md']).status).toBe(3);
      expect(ctx.runCli(['source', 'add', validSrc, '--to', 'sources/doc.pdf']).status).toBe(1);

      const binSrc = join(ctx.root, 'bin.md');
      writeFileSync(binSrc, Buffer.from([0x23, 0x20, 0x00, 0x41]));
      expect(ctx.runCli(['source', 'add', binSrc, '--to', 'sources/bin.md']).status).toBe(1);

      const bigSrc = join(ctx.root, 'big.md');
      writeFileSync(bigSrc, 'a'.repeat(262_145));
      expect(ctx.runCli(['source', 'add', bigSrc, '--to', 'sources/big.md']).status).toBe(1);

      const linkSrc = join(ctx.root, 'link.md');
      symlinkSync(validSrc, linkSrc);
      expect(ctx.runCli(['source', 'add', linkSrc, '--to', 'sources/link.md']).status).toBe(2);

      // Seed note and archive.
      writeFileSync(join(ctx.root, 'page.md'), '---\ntitle: Page\nstatus: draft\n---\n\n## TL;DR\n\nold\n\n## 2026-11\n\n- entry one\n');
      expect(ctx.runCli(['note', 'add', 'topics/page.md', '--from', join(ctx.root, 'page.md')]).status).toBe(0);
      writeFileSync(join(ctx.root, 'arch.md'), '---\ntitle: Arch\n---\n\n## 2026-11\n\n- entry one\n');
      expect(ctx.runCli(['note', 'add', 'views/arch.md', '--from', join(ctx.root, 'arch.md')]).status).toBe(0);

      // Refused on default branch main.
      const rwPlan = join(ctx.root, 'rw.json');
      writeFileSync(rwPlan, JSON.stringify({
        edits: [
          { path: 'topics/page.md', heading: '## TL;DR', lines: ['new summary'] },
          { path: 'topics/page.md', property: 'status', value: 'active' },
          { path: 'topics/page.md', heading: '## 2026-11', remove: true, keptIn: 'views/arch.md' },
        ],
      }));
      expect(ctx.runCli(['note', 'rewrite', '--from', rwPlan]).status).toBe(1);

      // Switch to review branch.
      ctx.runGit(['checkout', '-b', 'review/update']);

      // keptIn guard rejects missing line.
      writeFileSync(join(ctx.root, 'empty.md'), '---\ntitle: Empty\n---\n\n## 2026-11\n\n- other\n');
      expect(ctx.runCli(['note', 'add', 'views/empty.md', '--from', join(ctx.root, 'empty.md')]).status).toBe(0);
      const badRw = join(ctx.root, 'bad-rw.json');
      writeFileSync(badRw, JSON.stringify({
        edits: [{ path: 'topics/page.md', heading: '## 2026-11', remove: true, keptIn: 'views/empty.md' }],
      }));
      expect(ctx.runCli(['note', 'rewrite', '--from', badRw, '--yes']).status).toBe(1);

      // Preview exits 0 without writing.
      const preview = ctx.runCli(['note', 'rewrite', '--from', rwPlan]);
      expect(preview.status, preview.stderr).toBe(0);
      expect(readFileSync(join(ctx.vault, 'topics/page.md'), 'utf8')).toContain('status: draft');

      // Apply with --yes.
      const applied = ctx.runCli(['note', 'rewrite', '--from', rwPlan, '--yes']);
      expect(applied.status, applied.stderr).toBe(0);
      const after = readFileSync(join(ctx.vault, 'topics/page.md'), 'utf8');
      expect(after).toContain('status: active');
      expect(after).toContain('new summary');
      expect(after).not.toContain('## 2026-11');
    } finally {
      ctx.cleanup();
    }
  });

  it('commits staged renames and deletions', () => {
    const ctx = setupEnv();
    try {
      expect(ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal']).status).toBe(0);
      setGitIdentity(ctx.runGit);
      for (const name of ['old', 'gone']) writeFileSync(join(ctx.vault, `topics/${name}.md`), `# ${name}\n\nA line of text.\n`);
      expect(ctx.runCli(['commit']).status).toBe(0);
      ctx.runGit(['mv', 'topics/old.md', 'topics/new.md']);
      ctx.runGit(['rm', 'topics/gone.md']);
      const res = ctx.runCli(['commit']);
      expect(res.status, res.stderr).toBe(0);
      expect(ctx.runGit(['ls-tree', '-r', '--name-only', 'HEAD']).stdout).toBe('topics/new.md\n');
    } finally {
      ctx.cleanup();
    }
  });

  it('keeps a staged move whole and commits awkward deletions', () => {
    const ctx = setupEnv();
    try {
      expect(ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal']).status).toBe(0);
      setGitIdentity(ctx.runGit);
      const tracked = () => ctx.runGit(['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'HEAD']).stdout;
      mkdirSync(join(ctx.vault, 'topics/dir'), { recursive: true });
      mkdirSync(join(ctx.vault, 'archive'), { recursive: true });
      // A decomposed accent: with this setting Git on macOS, as on Linux, only knows this exact spelling.
      ctx.runGit(['config', 'core.precomposeunicode', 'false']);
      for (const name of ['kept', 'dir/old', 'cafe\u0301', 'gone']) {
        writeFileSync(join(ctx.vault, `topics/${name}.md`), `# ${name}\n\nA line of text.\n`);
      }
      expect(ctx.runCli(['commit']).status).toBe(0);

      ctx.runGit(['mv', 'topics/kept.md', 'archive/kept.md']);
      ctx.runGit(['mv', 'topics/cafe\u0301.md', 'topics/new.md']);
      rmSync(join(ctx.vault, 'topics/dir'), { recursive: true });
      writeFileSync(join(ctx.vault, 'topics/dir'), 'now a file\n');
      const res = ctx.runCli(['commit']);
      expect(res.status, res.stderr).toBe(0);
      expect(tracked()).toContain('topics/kept.md');
      expect(tracked()).toContain('topics/new.md');
      expect(tracked()).not.toContain('topics/caf');
      expect(tracked()).not.toContain('topics/dir/old.md');

      // A refused commit leaves the deletion the user staged.
      ctx.runGit(['rm', '-q', 'topics/gone.md']);
      writeFileSync(join(ctx.vault, 'topics/leak.md'), `# Leak\n${['ghp_', 'x'.repeat(36)].join('')}\n`);
      expect(ctx.runCli(['commit']).status).not.toBe(0);
      expect(ctx.runGit(['diff', '--cached', '--name-only']).stdout).toContain('topics/gone.md');
    } finally {
      ctx.cleanup();
    }
  });

  it('rejects secrets via pre-commit hook on both direct git commit and cvault commit', () => {
    const ctx = setupEnv();
    try {
      expect(ctx.runCli(['init', '--vault', ctx.vault, '--mode', 'personal']).status).toBe(0);
      setGitIdentity(ctx.runGit);

      const secret = ['ghp_', 'x'.repeat(36)].join('');
      writeFileSync(join(ctx.vault, 'topics/leak.md'), `# Leak\n${secret}\n`);

      // Direct git commit blocked by pre-commit hook.
      ctx.runGit(['add', 'topics/leak.md']);
      const direct = ctx.runGit(['commit', '-m', 'direct leak']);
      expect(direct.status).not.toBe(0);
      expect(direct.stdout + direct.stderr).not.toContain(secret);

      // cvault commit also blocked.
      ctx.runGit(['rm', '--cached', 'topics/leak.md']);
      const cmd = ctx.runCli(['commit', '-m', 'via cvault']);
      expect(cmd.status).not.toBe(0);
      expect(cmd.stdout + cmd.stderr).not.toContain(secret);
    } finally {
      ctx.cleanup();
    }
  });
});

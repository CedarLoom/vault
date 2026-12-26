import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkVault, formatFindings } from '../../cli/src/check.ts';

function withRepo(fn: (dir: string, git: (...args: string[]) => string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-check-'));
  const prevGitleaks = process.env.CVAULT_NO_GITLEAKS;
  process.env.CVAULT_NO_GITLEAKS = '1';
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  try {
    git('init');
    git('config', 'user.name', 'Test User');
    git('config', 'user.email', 'test@example.com');
    fn(dir, git);
  } finally {
    if (prevGitleaks === undefined) delete process.env.CVAULT_NO_GITLEAKS;
    else process.env.CVAULT_NO_GITLEAKS = prevGitleaks;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('check', () => {
  it('--staged reads the staged git blob, not modified disk content (TOCTOU safe)', () => {
    withRepo((dir, git) => {
      mkdirSync(join(dir, 'topics'));
      const secret = ['npm_', 'k'.repeat(36)].join('');
      const file = join(dir, 'topics/a.md');
      writeFileSync(file, `token ${secret}\n`);
      git('add', 'topics/a.md');
      // Overwrite on disk with clean text after staging.
      writeFileSync(file, 'clean now\n');

      const res = checkVault({ path: dir, staged: true, mode: 'personal' });
      expect(res.ok).toBe(false);
      expect(res.findings.some((f) => f.code === 'screen-secret')).toBe(true);
      expect(formatFindings(res, true)).not.toContain(secret);
    });
  });

  it('reads a note whose file name holds a decomposed accent', () => {
    withRepo((dir) => {
      mkdirSync(join(dir, 'topics'));
      const secret = ['npm_', 'k'.repeat(36)].join('');
      writeFileSync(join(dir, 'topics/cafe\u0301.md'), `token ${secret}\n`);
      writeFileSync(join(dir, 'topics/link.md'), 'See [[caf\u00e9]].\n');
      const codes = () => checkVault({ path: dir, mode: 'personal' }).findings.map((f) => f.code);
      expect(codes()).toContain('screen-secret');
      expect(codes()).not.toContain('broken-wikilink');
      rmSync(join(dir, '.git'), { recursive: true });
      expect(codes()).toContain('screen-secret');
    });
  });

  it('--ci restores rules.md from --base so a PR cannot weaken its own Skip rules', () => {
    withRepo((dir, git) => {
      mkdirSync(join(dir, 'topics'));
      mkdirSync(join(dir, 'sources'));
      writeFileSync(join(dir, 'rules.md'), '## Keep out\nSkip: secretcodename\n');
      writeFileSync(join(dir, 'topics/ok.md'), '# Ok\nSee [[topics/ok]].\n');
      git('add', '.');
      git('commit', '-m', 'base');
      const baseSha = git('rev-parse', 'HEAD');

      // PR deletes the Skip term and adds a note containing it.
      writeFileSync(join(dir, 'rules.md'), '## Keep out\n');
      writeFileSync(join(dir, 'topics/bad.md'), '# Bad\nMentions secretcodename.\n');
      git('add', '.');
      git('commit', '-m', 'pr weaken');

      const res = checkVault({ path: dir, ci: true, base: baseSha });
      expect(res.ok).toBe(false);
      expect(res.findings.some((f) => f.code === 'screen-rule' && f.path === 'topics/bad.md')).toBe(true);
    });
  });

  it('applies Skip rules to notes only (#91) and checks non-.md contact details in team CI', () => {
    withRepo((dir, git) => {
      mkdirSync(join(dir, 'topics'));
      mkdirSync(join(dir, 'sources'));
      mkdirSync(join(dir, '.github'), { recursive: true });
      writeFileSync(join(dir, 'rules.md'), '## Keep out\nSkip: bannedterm\n');
      writeFileSync(join(dir, 'AGENTS.md'), 'Do not mention bannedterm in notes.\n');
      writeFileSync(join(dir, '.github/guide.md'), 'bannedterm example\n');
      writeFileSync(join(dir, 'data.json'), '{"email": "alice@example.com"}\n');
      git('add', '.');
      git('commit', '-m', 'init');

      const res = checkVault({ path: dir, ci: true });
      expect(res.findings.some((f) => f.code === 'screen-rule' && f.path === 'AGENTS.md')).toBe(false);
      expect(res.findings.some((f) => f.code === 'screen-rule' && f.path === '.github/guide.md')).toBe(false);
      expect(res.findings.some((f) => f.code === 'screen-personal' && f.path === 'data.json')).toBe(true);
    });
  });

  it('ignores inbound links from index.md and log.md for note-orphan and uses frontmatter date for note-stale', () => {
    withRepo((dir, git) => {
      mkdirSync(join(dir, 'topics'));
      mkdirSync(join(dir, 'sources'));
      writeFileSync(join(dir, 'rules.md'), '## Rules\n');
      writeFileSync(join(dir, 'index.md'), '- [[orphan]]\n- [[linked]]\n');
      writeFileSync(join(dir, 'log.md'), '- 2026-12-17 [[orphan]]\n');
      writeFileSync(join(dir, 'topics/orphan.md'), '---\ntitle: Orphan\nupdated: 2026-12-10\n---\n\nNo peer links.\n');
      writeFileSync(join(dir, 'topics/linked.md'), '---\ntitle: Linked\nupdated: 2025-01-01\n---\n\nLinks to [[hub]].\n');
      writeFileSync(join(dir, 'topics/hub.md'), '---\ntitle: Hub\nupdated: 2026-12-15\n---\n\nLinks to [[linked]].\n');
      git('add', '.');
      git('commit', '-m', 'notes');

      const res = checkVault({ path: dir, now: new Date('2026-12-17T00:00:00Z') });
      expect(res.findings.some((f) => f.code === 'note-orphan' && f.path === 'topics/orphan.md')).toBe(true);
      expect(res.findings.some((f) => f.code === 'note-orphan' && f.path === 'topics/linked.md')).toBe(false);
      expect(res.findings.some((f) => f.code === 'note-stale' && f.path === 'topics/linked.md')).toBe(true);
      expect(res.findings.some((f) => f.code === 'note-stale' && f.path === 'topics/orphan.md')).toBe(false);
    });
  });

  it('escapes workflow command characters in CI output', () => {
    const out = formatFindings({
      ok: false,
      mode: 'personal',
      findings: [{ code: 'note-orphan', path: 'topics/a%b.md', line: 3, message: 'bad\nline\rhere', severity: 'error' }],
    }, true);
    expect(out).toBe('::error file=topics/a%25b.md,line=3,title=note-orphan::bad%0Aline%0Dhere');
  });

  it('resolves embeds and wikilinks to non-.md tracked files while flagging missing ones', () => {
    withRepo((dir, git) => {
      mkdirSync(join(dir, 'assets'));
      writeFileSync(join(dir, 'rules.md'), '## Rules\n');
      writeFileSync(join(dir, 'Brain.base'), 'views: []\n');
      writeFileSync(join(dir, 'assets/diagram.png'), 'png');
      writeFileSync(
        join(dir, 'Home.md'),
        '# Home\n\n![[Brain.base]]\n![[assets/diagram.png]]\n![[diagram.png]]\n![[missing.base]]\n',
      );
      git('add', '.');
      git('commit', '-m', 'embeds');

      const res = checkVault({ path: dir, mode: 'personal' });
      const broken = res.findings.filter((f) => f.code === 'broken-wikilink').map((f) => f.message);
      expect(broken).toEqual(['broken wikilink [[missing.base]]']);
    });
  });
});

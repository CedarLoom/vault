import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cvaultJs = join(repoRoot, 'cli/dist/cvault.js');
const configureJs = join(repoRoot, 'hermes/configure.mjs');
const brainPack = join(repoRoot, 'packs/second-brain');
const wikiPack = join(repoRoot, 'packs/wiki');
const brainCheckJs = join(brainPack, 'skills/brain-setup/scripts/check.mjs');
const wikiCheckJs = join(wikiPack, 'skills/wiki-setup/scripts/check.mjs');

const scratchDirs = [];

function createEnv() {
  const root = mkdtempSync(join(tmpdir(), 'cvault-pack-e2e-'));
  scratchDirs.push(root);
  const binDir = join(root, 'bin');
  const cvaultHome = join(root, 'cvault-home');
  const hermesRoot = join(root, 'hermes-root');
  const vault = join(root, 'vault');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(cvaultHome, { recursive: true });
  mkdirSync(hermesRoot, { recursive: true });

  const cvaultBin = join(binDir, 'cvault');
  writeFileSync(
    cvaultBin,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cvaultJs)} "$@"\n`,
  );
  chmodSync(cvaultBin, 0o755);

  const hermesBin = join(binDir, 'hermes');
  writeFileSync(
    hermesBin,
    [
      '#!/bin/sh',
      'case "$1" in',
      '  --version)',
      '    echo "hermes 0.1.0-mock"',
      '    exit 0',
      '    ;;',
      'esac',
      'if [ "$1" = "-p" ]; then shift 2; fi',
      'if [ "$1" = "cron" ] && [ "$2" = "list" ]; then',
      '  if [ "$3" = "--json" ]; then',
      `    exec ${JSON.stringify(process.execPath)} -e 'const items=(process.env.MOCK_HERMES_CRON||"").split(",").filter(Boolean).map(name=>({name})); console.log(JSON.stringify(items));'`,
      '  fi',
      '  printf "%s\\n" "$MOCK_HERMES_CRON" | tr "," "\\n"',
      '  exit 0',
      'fi',
      'if [ "$1" = "gateway" ] && [ "$2" = "status" ]; then',
      '  echo "Gateway is running via the default-profile multiplexer"',
      '  exit 0',
      'fi',
      'echo "unexpected mock hermes args: $*" >&2',
      'exit 1',
      '',
    ].join('\n'),
  );
  chmodSync(hermesBin, 0o755);

  const baseEnv = {
    ...process.env,
    HOME: root,
    PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
    CVAULT_HOME: cvaultHome,
    CVAULT_NO_GITLEAKS: '1',
    MOCK_HERMES_CRON: '',
  };

  const run = (cmd, args, opts = {}) =>
    spawnSync(cmd, args, {
      cwd: opts.cwd ?? root,
      env: { ...baseEnv, ...(opts.env ?? {}) },
      encoding: 'utf8',
    });

  const cvault = (args, opts = {}) => run(process.execPath, [cvaultJs, ...args], opts);
  const git = (args, opts = {}) => run('git', ['-C', opts.vault ?? vault, ...args], opts);

  return { root, binDir, cvaultHome, hermesRoot, vault, baseEnv, run, cvault, git };
}

afterEach(() => {
  while (scratchDirs.length > 0) {
    rmSync(scratchDirs.pop(), { recursive: true, force: true });
  }
});

describe('second-brain pack E2E', () => {
  it('initializes personal vault, checks Brain.base embed, enforces pre-commit, and passes setup checks', () => {
    const { root, cvaultHome, hermesRoot, vault, run, cvault, git } = createEnv();

    const init = cvault(['init', '--vault', vault, '--mode', 'personal', '--obsidian', join(brainPack, 'obsidian'), '--json']);
    expect(init.status, init.stderr).toBe(0);
    expect(existsSync(join(vault, 'Home.md'))).toBe(true);
    expect(existsSync(join(vault, 'Brain.base'))).toBe(true);

    expect(git(['config', 'user.name', 'Test User']).status).toBe(0);
    expect(git(['config', 'user.email', 'test@example.com']).status).toBe(0);

    writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Private\n\nSkip: forbidden-topic\n');
    expect(git(['add', '.gitignore', 'Home.md', 'Brain.base', 'rules.md', '.obsidian']).status).toBe(0);
    const initialCommit = git(['commit', '-m', 'init vault']);
    expect(initialCommit.status, initialCommit.stderr).toBe(0);

    // Home.md embeds ![[Brain.base]]; cvault check must not flag it as a broken wikilink.
    const check = cvault(['check', '--json']);
    expect(check.status, check.stdout + check.stderr).toBe(0);
    const checkJson = JSON.parse(check.stdout);
    expect(checkJson.ok).toBe(true);
    expect(checkJson.findings.filter((f) => f.code === 'broken-wikilink')).toEqual([]);

    // note add + note append
    mkdirSync(join(vault, 'inbox'), { recursive: true });
    const draft = join(vault, 'inbox/.draft.md');
    writeFileSync(
      draft,
      '---\ntitle: Alpha\nstatus: active\ncreated: 2026-12-17\nupdated: 2026-12-17\nconfidence: high\n---\n\n# Alpha\n\nSee [[Home]].\n\n## Log\n',
    );
    const addRes = cvault(['note', 'add', 'topics/alpha.md', '--from', draft, '--json']);
    expect(addRes.status, addRes.stderr).toBe(0);

    const plan = join(vault, 'inbox/.plan.json');
    writeFileSync(
      plan,
      JSON.stringify({
        edits: [
          {
            path: 'topics/alpha.md',
            heading: '## Log',
            lines: ['- 2026-12-17: Initialized topic. (source: inbox/2026-12-17-note.md)'],
          },
        ],
      }),
    );
    const appendRes = cvault(['note', 'append', '--from', plan, '--json']);
    expect(appendRes.status, appendRes.stderr).toBe(0);
    expect(readFileSync(join(vault, 'topics/alpha.md'), 'utf8')).toMatch(/Initialized topic\. \(source: inbox\/2026-12-17-note\.md\) \^[0-9a-f]{7}/);

    // Direct git commit with a secret is blocked by .git/hooks/pre-commit.
    const fakeSecret = ['npm_', 'a'.repeat(36)].join('');
    writeFileSync(join(vault, 'topics/secret.md'), `# Secret\n\n${fakeSecret}\n`);
    expect(git(['add', 'topics/secret.md']).status).toBe(0);
    const secretCommit = git(['commit', '-m', 'add secret']);
    expect(secretCommit.status).not.toBe(0);
    expect(git(['reset', 'HEAD', 'topics/secret.md']).status).toBe(0);
    unlinkSync(join(vault, 'topics/secret.md'));

    // Direct git commit with a Skip: rule term is blocked by .git/hooks/pre-commit.
    writeFileSync(join(vault, 'topics/skip.md'), '# Skip\n\nMentions forbidden-topic.\n');
    expect(git(['add', 'topics/skip.md']).status).toBe(0);
    const skipCommit = git(['commit', '-m', 'add skipped topic']);
    expect(skipCommit.status).not.toBe(0);
    expect(git(['reset', 'HEAD', 'topics/skip.md']).status).toBe(0);
    unlinkSync(join(vault, 'topics/skip.md'));

    // Configure Hermes profile in scratch hermesRoot.
    const cfgRes = run(process.execPath, [
      configureJs,
      '--profile',
      'second-brain',
      '--vault',
      vault,
      '--cvault-home',
      cvaultHome,
      '--skills-dir',
      join(brainPack, 'skills'),
      '--pack',
      'second-brain',
      '--hermes-root',
      hermesRoot,
    ]);
    expect(cfgRes.status, cfgRes.stderr).toBe(0);

    // brain-setup/scripts/check.mjs passes with mock hermes when all 4 cron jobs exist.
    const allJobs = 'brain-check,brain-daily,brain-morning,brain-weekly';
    const checkOk = run(
      process.execPath,
      [brainCheckJs, '--profile', 'second-brain', '--hermes-root', hermesRoot, '--cvault-home', cvaultHome, '--json'],
      { cwd: root, env: { MOCK_HERMES_CRON: allJobs } },
    );
    expect(checkOk.status, checkOk.stdout + checkOk.stderr).toBe(0);
    expect(JSON.parse(checkOk.stdout).ok).toBe(true);

    // Fails when a required cron job is missing.
    const checkMissingCron = run(
      process.execPath,
      [brainCheckJs, '--profile', 'second-brain', '--hermes-root', hermesRoot, '--cvault-home', cvaultHome, '--json'],
      { cwd: root, env: { MOCK_HERMES_CRON: 'brain-check,brain-daily' } },
    );
    expect(checkMissingCron.status).toBe(1);
    const cronReport = JSON.parse(checkMissingCron.stdout);
    expect(cronReport.results.find((r) => r.id === 'hermes-cron-jobs')?.status).toBe('fail');

    // Fails when the cedarloom-guard plugin is missing.
    unlinkSync(join(hermesRoot, 'profiles/second-brain/plugins/cedarloom-guard/__init__.py'));
    const checkMissingGuard = run(
      process.execPath,
      [brainCheckJs, '--profile', 'second-brain', '--hermes-root', hermesRoot, '--cvault-home', cvaultHome, '--json'],
      { cwd: root, env: { MOCK_HERMES_CRON: allJobs } },
    );
    expect(checkMissingGuard.status).toBe(1);
    const guardReport = JSON.parse(checkMissingGuard.stdout);
    expect(guardReport.results.find((r) => r.id === 'hermes-guard-plugin')?.status).toBe('fail');
  });
});

describe('wiki pack E2E', () => {
  it('initializes team vault, enforces branch/source/rewrite/screening/CI rules, and checks setup', () => {
    const { root, cvaultHome, hermesRoot, vault, run, cvault, git } = createEnv();

    const init = cvault(['init', '--vault', vault, '--mode', 'team', '--obsidian', join(wikiPack, 'starters'), '--json']);
    expect(init.status, init.stderr).toBe(0);
    const initJson = JSON.parse(init.stdout);
    expect(initJson.copiedObsidian.sort()).toEqual([
      '.obsidian/app.json',
      '.obsidian/bookmarks.json',
      'AGENTS.md',
      'Home.md',
      'index.md',
      'log.md',
      'rules.md',
    ]);

    expect(git(['config', 'user.name', 'Alice']).status).toBe(0);
    expect(git(['config', 'user.email', 'alice@example.org']).status).toBe(0);
    expect(git(['branch', '-M', 'main']).status).toBe(0);

    mkdirSync(join(vault, '.github/workflows'), { recursive: true });
    copyFileSync(join(wikiPack, 'templates/wiki-checks.yml'), join(vault, '.github/workflows/wiki-checks.yml'));
    writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Skip\n\nSkip: project-nightfall\n');
    expect(git(['add', '.']).status).toBe(0);
    const baseCommit = git(['commit', '-m', 'init team wiki']);
    expect(baseCommit.status, baseCommit.stderr).toBe(0);
    const baseSha = git(['rev-parse', 'HEAD']).stdout.trim();

    // Freshly initialized team vault passes cvault check --ci with no false positives.
    const freshCi = cvault(['check', '--ci', vault, '--json']);
    expect(freshCi.status, freshCi.stdout + freshCi.stderr).toBe(0);
    expect(JSON.parse(freshCi.stdout).ok).toBe(true);

    // Configure Hermes profile and check default branch refusal in wiki-setup/scripts/check.mjs.
    const cfgRes = run(process.execPath, [
      configureJs,
      '--profile',
      'wiki',
      '--vault',
      vault,
      '--cvault-home',
      cvaultHome,
      '--skills-dir',
      join(wikiPack, 'skills'),
      '--pack',
      'wiki',
      '--hermes-root',
      hermesRoot,
    ]);
    expect(cfgRes.status, cfgRes.stderr).toBe(0);

    const wikiJobs = 'wiki-check,wiki-ingest,wiki-lint';
    const checkDefaultBranch = run(
      process.execPath,
      [wikiCheckJs, '--profile', 'wiki', '--hermes-root', hermesRoot, '--cvault-home', cvaultHome, '--json'],
      { cwd: root, env: { MOCK_HERMES_CRON: wikiJobs } },
    );
    expect(checkDefaultBranch.status).toBe(1);
    const defaultReport = JSON.parse(checkDefaultBranch.stdout);
    expect(defaultReport.checks.find((c) => c.name === 'branch')?.ok).toBe(false);

    // note rewrite is refused on the default branch (exit 1).
    mkdirSync(join(vault, 'inbox'), { recursive: true });
    const rewriteOnMain = join(vault, 'inbox/.rewrite-main.json');
    writeFileSync(
      rewriteOnMain,
      JSON.stringify({ edits: [{ path: 'index.md', heading: '## Topics', lines: ['- [[topics/guide]]'] }] }),
    );
    const mainRewriteRes = cvault(['note', 'rewrite', '--from', rewriteOnMain]);
    expect(mainRewriteRes.status).toBe(1);
    unlinkSync(rewriteOnMain);

    // Switch to review branch `alice`.
    expect(git(['switch', '-c', 'alice']).status).toBe(0);

    // wiki-setup/scripts/check.mjs passes on review branch with mock hermes.
    const checkReviewBranch = run(
      process.execPath,
      [wikiCheckJs, '--profile', 'wiki', '--hermes-root', hermesRoot, '--cvault-home', cvaultHome, '--json'],
      { cwd: root, env: { MOCK_HERMES_CRON: wikiJobs } },
    );
    expect(checkReviewBranch.status, checkReviewBranch.stdout + checkReviewBranch.stderr).toBe(0);
    expect(JSON.parse(checkReviewBranch.stdout).ok).toBe(true);

    // Fails when core.hooksPath makes git run other hooks.
    expect(git(['config', 'core.hooksPath', join(root, 'other-hooks')]).status).toBe(0);
    const checkHooksPath = run(
      process.execPath,
      [wikiCheckJs, '--profile', 'wiki', '--hermes-root', hermesRoot, '--cvault-home', cvaultHome, '--json'],
      { cwd: root, env: { MOCK_HERMES_CRON: wikiJobs } },
    );
    expect(JSON.parse(checkHooksPath.stdout).checks.find((c) => c.name === 'pre-commit')?.ok).toBe(false);
    expect(git(['config', '--unset', 'core.hooksPath']).status).toBe(0);

    // note add into topics/
    const draft = join(vault, 'inbox/.wiki-draft.md');
    writeFileSync(
      draft,
      '---\ntitle: Guide\nstatus: active\ncreated: 2026-12-17\nupdated: 2026-12-17\nconfidence: high\n---\n\n# Guide\n\n## TL;DR\n\nInitial summary.\n\n## Sources\n\n- (source: https://example.org/doc)\n',
    );
    expect(cvault(['note', 'add', 'topics/guide.md', '--from', draft]).status).toBe(0);
    unlinkSync(draft);

    // note rewrite preview (exit 0, no file change) and --yes (updates section + commits).
    const beforeRewrite = readFileSync(join(vault, 'topics/guide.md'), 'utf8');
    const headBefore = git(['rev-parse', 'HEAD']).stdout.trim();
    const rewritePlan = join(vault, 'inbox/.wiki-rewrite.json');
    writeFileSync(
      rewritePlan,
      JSON.stringify({
        edits: [{ path: 'topics/guide.md', heading: '## TL;DR', lines: ['Updated summary.'] }],
      }),
    );
    const previewRes = cvault(['note', 'rewrite', '--from', rewritePlan]);
    expect(previewRes.status, previewRes.stderr).toBe(0);
    expect(readFileSync(join(vault, 'topics/guide.md'), 'utf8')).toBe(beforeRewrite);
    expect(git(['rev-parse', 'HEAD']).stdout.trim()).toBe(headBefore);

    const applyRes = cvault(['note', 'rewrite', '--from', rewritePlan, '--yes']);
    expect(applyRes.status, applyRes.stderr).toBe(0);
    expect(readFileSync(join(vault, 'topics/guide.md'), 'utf8')).toContain('Updated summary.');
    expect(git(['rev-parse', 'HEAD']).stdout.trim()).not.toBe(headBefore);
    unlinkSync(rewritePlan);

    // source add checks: valid (0), duplicate (3), non-.md (1), binary/NUL (1), >256 KB (1), symlink (2).
    const validSrc = join(vault, 'inbox/spec.md');
    writeFileSync(validSrc, '# Spec\n\nClean UTF-8 source.\n');
    expect(cvault(['source', 'add', validSrc, '--to', 'sources/2026-12-17-spec.md']).status).toBe(0);
    expect(cvault(['source', 'add', validSrc, '--to', 'sources/2026-12-17-spec.md']).status).toBe(3);

    const txtSrc = join(vault, 'inbox/notes.txt');
    writeFileSync(txtSrc, 'plain text\n');
    expect(cvault(['source', 'add', txtSrc, '--to', 'sources/notes.txt']).status).toBe(1);

    const binSrc = join(vault, 'inbox/bin.md');
    writeFileSync(binSrc, Buffer.from([0x23, 0x20, 0x00, 0x41]));
    expect(cvault(['source', 'add', binSrc, '--to', 'sources/bin.md']).status).toBe(1);

    const bigSrc = join(vault, 'inbox/big.md');
    writeFileSync(bigSrc, 'x'.repeat(262_145));
    expect(cvault(['source', 'add', bigSrc, '--to', 'sources/big.md']).status).toBe(1);

    const linkSrc = join(vault, 'inbox/link.md');
    symlinkSync(validSrc, linkSrc);
    expect(cvault(['source', 'add', linkSrc, '--to', 'sources/link.md']).status).toBe(2);

    // Direct git commit with an email address is blocked by pre-commit (noPersonalData).
    writeFileSync(join(vault, 'topics/contact.md'), '# Contact\n\nReach bob@example.org.\n');
    expect(git(['add', 'topics/contact.md']).status).toBe(0);
    const emailCommit = git(['commit', '-m', 'add email']);
    expect(emailCommit.status).not.toBe(0);
    expect(git(['reset', 'HEAD', 'topics/contact.md']).status).toBe(0);
    unlinkSync(join(vault, 'topics/contact.md'));

    // check ignores index.md / log.md backlinks when detecting note-orphan.
    const indexAppend = join(vault, 'inbox/.index-append.json');
    writeFileSync(
      indexAppend,
      JSON.stringify({
        edits: [
          { path: 'index.md', heading: '## Topics', lines: ['- [[topics/guide]]'] },
          { path: 'log.md', heading: '## 2026-12', lines: ['- Added [[topics/guide]].'] },
        ],
      }),
    );
    expect(cvault(['note', 'append', '--from', indexAppend]).status).toBe(0);
    unlinkSync(indexAppend);

    const orphanCheck = cvault(['check', '--json']);
    expect(orphanCheck.status).toBe(1);
    const orphanJson = JSON.parse(orphanCheck.stdout);
    expect(orphanJson.findings.some((f) => f.code === 'note-orphan' && f.path === 'topics/guide.md')).toBe(true);

    // check --ci detects tampered rules.md using --base <sha>.
    writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## Skip\n');
    expect(git(['add', 'rules.md']).status).toBe(0);
    expect(git(['commit', '-m', 'weaken rules']).status).toBe(0);

    const tamperedDraft = join(vault, 'inbox/.tampered.md');
    writeFileSync(
      tamperedDraft,
      '---\ntitle: Leaked\nstatus: active\ncreated: 2026-12-17\nupdated: 2026-12-17\n---\n\nMentions project-nightfall.\n',
    );
    expect(cvault(['note', 'add', 'topics/leaked.md', '--from', tamperedDraft]).status).toBe(0);
    unlinkSync(tamperedDraft);

    const ciRes = cvault(['check', '--ci', vault, '--base', baseSha, '--json']);
    expect(ciRes.status).toBe(1);
    const ciJson = JSON.parse(ciRes.stdout);
    expect(ciJson.findings.some((f) => f.code === 'screen-rule' && f.path === 'topics/leaked.md')).toBe(true);
  });
});

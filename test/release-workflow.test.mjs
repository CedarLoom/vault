// Verifies .github/workflows/release.yml gating, security boundaries, and step scripts in scratch directories.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const workflow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');

const dirs = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'vault-release-wf-'));
  dirs.push(dir);
  return dir;
}

// Extracts the literal block scalar of `run: |` for a named step in release.yml.
function extractStepRun(stepName) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  assert.ok(start >= 0, `missing step: ${stepName}`);
  let runIndex = -1;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s{6}- /.test(lines[i])) break;
    if (/^\s{8}run: \|\s*$/.test(lines[i])) {
      runIndex = i;
      break;
    }
  }
  assert.ok(runIndex >= 0, `missing run: | in step: ${stepName}`);
  const body = [];
  for (let i = runIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      body.push('');
      continue;
    }
    if (!line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n') + '\n';
}

// Extracts every `run:` script (single-line or YAML block scalar) in the workflow.
function allRunBlocks() {
  const lines = workflow.split('\n');
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^(\s+)run:(.*)$/);
    if (!match) continue;
    const indent = match[1].length;
    const rest = match[2].trim();
    if (/^[|>][-+]?$/.test(rest)) {
      const body = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') {
          body.push('');
          continue;
        }
        const curIndent = lines[j].match(/^(\s*)/)[1].length;
        if (curIndent <= indent) break;
        body.push(lines[j].slice(indent + 2));
        i = j;
      }
      blocks.push(body.join('\n'));
    } else {
      blocks.push(rest);
    }
  }
  return blocks;
}

// Extracts a top-level job block (`  <name>:` through the next job or EOF).
function jobBlock(name) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.ok(start >= 0, `missing job: ${name}`);
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  [a-z0-9-]+:$/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n');
}

// Extracts the normalized `if:` expression of a job block (single-line or multiline block scalar).
function jobIf(block) {
  const lines = block.split('\n');
  const idx = lines.findIndex((line) => /^    if:/.test(line));
  assert.ok(idx >= 0, 'missing job if:');
  const rest = lines[idx].slice('    if:'.length).trim();
  if (!/^[|>][-+]?$/.test(rest)) return rest.replace(/\s+/g, ' ').trim();
  const body = [];
  for (let i = idx + 1; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    if (!lines[i].startsWith('      ')) break;
    body.push(lines[i].trim());
  }
  return body.join(' ').replace(/\s+/g, ' ').trim();
}

const sq = (value) => `'${value.replace(/'/g, "'\\''")}'`;

// Creates a stub `gh` that looks up canned JSON responses by API path and runs real `jq` for `--jq`.
function writeGhStub(binDir, responses) {
  mkdirSync(binDir, { recursive: true });
  const mapFile = join(binDir, 'gh-responses.json');
  writeFileSync(mapFile, JSON.stringify(responses));
  const script = join(binDir, 'gh.mjs');
  writeFileSync(
    script,
    `import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] !== 'api') process.exit(2);
const endpoint = args[1];
const jqIdx = args.indexOf('--jq');
const jqExpr = jqIdx >= 0 ? args[jqIdx + 1] : null;
const map = JSON.parse(readFileSync(${JSON.stringify(mapFile)}, 'utf8'));
const entry = map[endpoint];
if (!entry || entry.status !== 200) {
  process.stderr.write('gh: Not Found (HTTP 404)\\n');
  process.exit(1);
}
const payload = JSON.stringify(entry.body);
if (jqExpr === null) {
  process.stdout.write(payload + '\\n');
  process.exit(0);
}
const r = spawnSync('jq', ['-r', jqExpr], { input: payload, encoding: 'utf8' });
process.stdout.write(r.stdout ?? '');
process.stderr.write(r.stderr ?? '');
process.exit(r.status ?? 1);
`,
  );
  const bin = join(binDir, 'gh');
  writeFileSync(bin, `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(script)} "$@"\n`);
  chmodSync(bin, 0o755);
}

// Creates a stub `npm` recording every invocation and replying to `npm view` per env config.
function writeNpmStub(binDir, logFile) {
  mkdirSync(binDir, { recursive: true });
  const script = join(binDir, 'npm.mjs');
  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n');
if (args[0] === 'view') {
  if (process.env.NPM_VIEW_STDOUT) process.stdout.write(process.env.NPM_VIEW_STDOUT);
  if (process.env.NPM_VIEW_STDERR) process.stderr.write(process.env.NPM_VIEW_STDERR);
  process.exit(Number(process.env.NPM_VIEW_EXIT ?? '0'));
}
if (args[0] === 'publish') {
  process.stdout.write('published\\n');
  process.exit(0);
}
process.exit(2);
`,
  );
  const bin = join(binDir, 'npm');
  writeFileSync(bin, `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(script)} "$@"\n`);
  chmodSync(bin, 0o755);
}

test('release.yml declares dispatch tag input, release environment, grouped job gating, step order, and safe interpolation', () => {
  assert.match(workflow, /workflow_dispatch:\n\s+inputs:\n\s+tag:\n[\s\S]*?required: false\n\s+type: string/);

  const rp = jobBlock('release-please');
  assert.equal(
    jobIf(rp),
    "github.repository == 'CedarLoom/vault' && github.ref == 'refs/heads/main' && !(github.event_name == 'workflow_dispatch' && inputs.tag != '')",
  );
  assert.match(rp, /\n    environment: release\n/);

  const npm = jobBlock('npm');
  assert.match(npm, /\n    needs: release-please\n/);
  assert.match(npm, /\n    environment: release\n/);
  assert.equal(
    jobIf(npm),
    "!cancelled() && github.repository == 'CedarLoom/vault' && github.ref == 'refs/heads/main' && ( (needs.release-please.result == 'success' && needs.release-please.outputs.release_created == 'true') || (needs.release-please.result == 'skipped' && github.event_name == 'workflow_dispatch' && inputs.tag != '') )",
  );
  assert.match(npm, /ref: \$\{\{ steps\.target\.outputs\.commit \}\}/);

  const targetIdx = npm.indexOf('id: target');
  const checkoutIdx = npm.indexOf('uses: actions/checkout@');
  const verifyIdx = npm.indexOf('- name: Verify package version');
  const pnpmSetupIdx = npm.indexOf('uses: pnpm/action-setup@');
  assert.ok(targetIdx > 0 && checkoutIdx > targetIdx, 'id: target must precede actions/checkout');
  assert.ok(verifyIdx > checkoutIdx && pnpmSetupIdx > verifyIdx, 'Verify package version must run right after checkout and before pnpm/action-setup');

  const finish = jobBlock('finish');
  assert.match(finish, /\n    needs: release-please\n/);
  assert.equal(jobIf(finish), "${{ needs.release-please.outputs.release_created == 'true' }}");

  // Every run: script passes inputs and outputs via env:, never interpolating them directly into shell text.
  const runs = allRunBlocks();
  assert.ok(runs.length >= 5);
  for (const script of runs) {
    assert.doesNotMatch(script, /\$\{\{\s*(inputs|github\.event\.inputs|steps\.target\.outputs|needs\.release-please\.outputs)\./);
  }

  // Every action in release.yml is pinned to a 40-char commit SHA with a version comment.
  const uses = [...workflow.matchAll(/uses:\s+([^\n]+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 6);
  for (const u of uses) {
    assert.match(u, /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, u);
  }
});

test('Resolve and validate release tag accepts lightweight and annotated tags on main and rejects invalid, missing, draft, prerelease, or off-main tags', () => {
  const script = extractStepRun('Resolve and validate release tag');
  const dir = scratch();
  const binDir = join(dir, 'bin');
  const mainSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const prevMainSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const tagObjSha = 'cccccccccccccccccccccccccccccccccccccccc';
  const sideSha = 'dddddddddddddddddddddddddddddddddddddddd';
  const aheadSha = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const rpSha = '1111111111111111111111111111111111111111';

  writeGhStub(binDir, {
    'repos/CedarLoom/vault/git/ref/heads/main': { status: 200, body: { ref: 'refs/heads/main', object: { type: 'commit', sha: mainSha } } },
    // Lightweight tag at main HEAD (identical).
    'repos/CedarLoom/vault/git/ref/tags/v0.1.0': { status: 200, body: { ref: 'refs/tags/v0.1.0', object: { type: 'commit', sha: mainSha } } },
    'repos/CedarLoom/vault/releases/tags/v0.1.0': { status: 200, body: { tag_name: 'v0.1.0', draft: false, prerelease: false } },
    [`repos/CedarLoom/vault/compare/${mainSha}...${mainSha}`]: { status: 200, body: { status: 'identical' } },
    // Annotated tag pointing to an earlier commit on main (ahead).
    'repos/CedarLoom/vault/git/ref/tags/v0.1.1': { status: 200, body: { ref: 'refs/tags/v0.1.1', object: { type: 'tag', sha: tagObjSha } } },
    [`repos/CedarLoom/vault/git/tags/${tagObjSha}`]: { status: 200, body: { object: { type: 'commit', sha: prevMainSha } } },
    'repos/CedarLoom/vault/releases/tags/v0.1.1': { status: 200, body: { tag_name: 'v0.1.1', draft: false, prerelease: false } },
    [`repos/CedarLoom/vault/compare/${prevMainSha}...${mainSha}`]: { status: 200, body: { status: 'ahead' } },
    // Prefix-array response from GitHub git/ref API when a tag name is only a prefix of other tags.
    'repos/CedarLoom/vault/git/ref/tags/v0.2.0': { status: 200, body: [{ ref: 'refs/tags/v0.2.0-rc.1', object: { type: 'commit', sha: mainSha } }] },
    'repos/CedarLoom/vault/releases/tags/v0.2.0': { status: 200, body: { tag_name: 'v0.2.0', draft: false, prerelease: false } },
    // Draft GitHub Release.
    'repos/CedarLoom/vault/git/ref/tags/v0.3.0': { status: 200, body: { ref: 'refs/tags/v0.3.0', object: { type: 'commit', sha: mainSha } } },
    'repos/CedarLoom/vault/releases/tags/v0.3.0': { status: 200, body: { tag_name: 'v0.3.0', draft: true, prerelease: false } },
    // Prerelease GitHub Release.
    'repos/CedarLoom/vault/git/ref/tags/v0.4.0': { status: 200, body: { ref: 'refs/tags/v0.4.0', object: { type: 'commit', sha: mainSha } } },
    'repos/CedarLoom/vault/releases/tags/v0.4.0': { status: 200, body: { tag_name: 'v0.4.0', draft: false, prerelease: true } },
    // Git tag exists without a GitHub Release.
    'repos/CedarLoom/vault/git/ref/tags/v0.5.0': { status: 200, body: { ref: 'refs/tags/v0.5.0', object: { type: 'commit', sha: mainSha } } },
    // GitHub Release exists without its git tag ref.
    'repos/CedarLoom/vault/releases/tags/v0.6.0': { status: 200, body: { tag_name: 'v0.6.0', draft: false, prerelease: false } },
    // Tag on a diverged side branch (not an ancestor of main).
    'repos/CedarLoom/vault/git/ref/tags/v0.7.0': { status: 200, body: { ref: 'refs/tags/v0.7.0', object: { type: 'commit', sha: sideSha } } },
    'repos/CedarLoom/vault/releases/tags/v0.7.0': { status: 200, body: { tag_name: 'v0.7.0', draft: false, prerelease: false } },
    [`repos/CedarLoom/vault/compare/${sideSha}...${mainSha}`]: { status: 200, body: { status: 'diverged' } },
    // Tag ahead of main (compare returns behind).
    'repos/CedarLoom/vault/git/ref/tags/v0.8.0': { status: 200, body: { ref: 'refs/tags/v0.8.0', object: { type: 'commit', sha: aheadSha } } },
    'repos/CedarLoom/vault/releases/tags/v0.8.0': { status: 200, body: { tag_name: 'v0.8.0', draft: false, prerelease: false } },
    [`repos/CedarLoom/vault/compare/${aheadSha}...${mainSha}`]: { status: 200, body: { status: 'behind' } },
    // release-please tag on main.
    'repos/CedarLoom/vault/git/ref/tags/v1.2.3': { status: 200, body: { ref: 'refs/tags/v1.2.3', object: { type: 'commit', sha: rpSha } } },
    [`repos/CedarLoom/vault/compare/${rpSha}...${mainSha}`]: { status: 200, body: { status: 'identical' } },
  });

  const runTarget = (env) => {
    const outFile = join(dir, `out-${Math.random().toString(36).slice(2)}`);
    writeFileSync(outFile, '');
    const r = spawnSync('bash', ['-c', script], {
      cwd: dir,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        GITHUB_REPOSITORY: 'CedarLoom/vault',
        GITHUB_OUTPUT: outFile,
        EVENT_NAME: 'workflow_dispatch',
        DISPATCH_TAG: '',
        RP_TAG: '',
        RP_VERSION: '',
        GH_TOKEN: 'stub',
        ...env,
      },
      encoding: 'utf8',
    });
    return { ...r, output: readFileSync(outFile, 'utf8') };
  };

  // Valid lightweight tag at main HEAD.
  const okLight = runTarget({ EVENT_NAME: 'workflow_dispatch', DISPATCH_TAG: 'v0.1.0' });
  assert.equal(okLight.status, 0, okLight.stderr);
  assert.equal(okLight.output, `tag=v0.1.0\nversion=0.1.0\ncommit=${mainSha}\n`);

  // Valid annotated tag on earlier main commit.
  const okAnnotated = runTarget({ EVENT_NAME: 'workflow_dispatch', DISPATCH_TAG: 'v0.1.1' });
  assert.equal(okAnnotated.status, 0, okAnnotated.stderr);
  assert.equal(okAnnotated.output, `tag=v0.1.1\nversion=0.1.1\ncommit=${prevMainSha}\n`);

  // Invalid syntax / injection / newline dispatch tags.
  for (const bad of [
    'main',
    '0.1.0',
    'v01.0.0',
    'v0.1.0-alpha.1',
    'v0.1.0; id',
    'v0.1.0$(id)',
    '../v0.1.0',
    '   ',
    'v0.1.0\nevil=1',
    'v0.1.0\n',
    'v0.1.0 ',
  ]) {
    const r = runTarget({ EVENT_NAME: 'workflow_dispatch', DISPATCH_TAG: bad });
    assert.notEqual(r.status, 0, `expected failure for ${JSON.stringify(bad)}`);
    assert.equal(r.output, '', `expected no GITHUB_OUTPUT for ${JSON.stringify(bad)}`);
  }

  // Missing, prefix-only, draft, prerelease, tag-without-release, release-without-tag, diverged, behind.
  for (const tag of ['v9.9.9', 'v0.2.0', 'v0.3.0', 'v0.4.0', 'v0.5.0', 'v0.6.0', 'v0.7.0', 'v0.8.0']) {
    const r = runTarget({ EVENT_NAME: 'workflow_dispatch', DISPATCH_TAG: tag });
    assert.notEqual(r.status, 0, `expected failure for ${tag}`);
    assert.equal(r.output, '', `expected no GITHUB_OUTPUT for ${tag}`);
  }

  // Valid release-please output on push (and empty-tag dispatch).
  for (const eventName of ['push', 'workflow_dispatch']) {
    const okRp = runTarget({ EVENT_NAME: eventName, DISPATCH_TAG: '', RP_TAG: 'v1.2.3', RP_VERSION: '1.2.3' });
    assert.equal(okRp.status, 0, okRp.stderr);
    assert.equal(okRp.output, `tag=v1.2.3\nversion=1.2.3\ncommit=${rpSha}\n`);
  }

  // Mismatched or missing release-please outputs fail before checkout.
  for (const [rpTag, rpVersion] of [
    ['', ''],
    ['v1.2.3', '1.2.4'],
    ['1.2.3', '1.2.3'],
    ['v1.2.3\nevil=1', '1.2.3\nevil=1'],
  ]) {
    const r = runTarget({ EVENT_NAME: 'push', RP_TAG: rpTag, RP_VERSION: rpVersion });
    assert.notEqual(r.status, 0, `expected failure for ${rpTag}/${rpVersion}`);
    assert.equal(r.output, '');
  }
});

test('Verify package version checks both checked-out HEAD SHA and packages/cli/package.json version', () => {
  const script = extractStepRun('Verify package version');
  const dir = scratch();
  mkdirSync(join(dir, 'packages/cli'), { recursive: true });
  writeFileSync(join(dir, 'packages/cli/package.json'), JSON.stringify({ name: '@cedarloom/vault', version: '0.1.0' }));
  const gitEnv = {
    PATH: process.env.PATH ?? '',
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir, env: gitEnv }).status, 0);
  assert.equal(spawnSync('git', ['add', 'packages/cli/package.json'], { cwd: dir, env: gitEnv }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir, env: gitEnv }).status, 0);
  const headSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, env: gitEnv, encoding: 'utf8' }).stdout.trim();

  const ok = spawnSync('bash', ['-c', script], { cwd: dir, env: { ...gitEnv, VERSION: '0.1.0', COMMIT_SHA: headSha }, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);

  const badSha = spawnSync('bash', ['-c', script], {
    cwd: dir,
    env: { ...gitEnv, VERSION: '0.1.0', COMMIT_SHA: '0'.repeat(40) },
    encoding: 'utf8',
  });
  assert.notEqual(badSha.status, 0);
  assert.match(badSha.stderr, /does not match validated tag commit/);

  const badVersion = spawnSync('bash', ['-c', script], { cwd: dir, env: { ...gitEnv, VERSION: '0.2.0', COMMIT_SHA: headSha }, encoding: 'utf8' });
  assert.notEqual(badVersion.status, 0);
  assert.match(badVersion.stderr, /does not match release tag version/);
});

test('Publish @cedarloom/vault skips already-published versions, publishes on E404 or empty exit-0 view, and fails on other errors', () => {
  const script = extractStepRun('Publish @cedarloom/vault');
  const runPublish = (npmEnv) => {
    const dir = scratch();
    const binDir = join(dir, 'bin');
    const logFile = join(dir, 'npm.jsonl');
    writeNpmStub(binDir, logFile);
    const r = spawnSync('bash', ['-c', script], {
      cwd: dir,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        RUNNER_TEMP: dir,
        VERSION: '0.1.0',
        ...npmEnv,
      },
      encoding: 'utf8',
    });
    const calls = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    return { ...r, calls };
  };

  // Already published -> exits 0 and does not call npm publish.
  const already = runPublish({ NPM_VIEW_EXIT: '0', NPM_VIEW_STDOUT: '0.1.0\n', NPM_VIEW_STDERR: '' });
  assert.equal(already.status, 0, already.stderr);
  assert.match(already.stdout, /@cedarloom\/vault 0\.1\.0 is on npm already/);
  assert.deepEqual(already.calls, [['view', '@cedarloom/vault@0.1.0', 'version']]);

  // E404 (brand-new package or unpublished version) -> calls npm publish ./packages/cli --provenance.
  const notFound = runPublish({ NPM_VIEW_EXIT: '1', NPM_VIEW_STDOUT: '', NPM_VIEW_STDERR: 'npm error code E404\n' });
  assert.equal(notFound.status, 0, notFound.stderr);
  assert.deepEqual(notFound.calls, [
    ['view', '@cedarloom/vault@0.1.0', 'version'],
    ['publish', './packages/cli', '--provenance'],
  ]);

  // Package exists on npm, requested version does not (exit 0, empty stdout) -> publishes.
  const emptyOk = runPublish({ NPM_VIEW_EXIT: '0', NPM_VIEW_STDOUT: '', NPM_VIEW_STDERR: '' });
  assert.equal(emptyOk.status, 0, emptyOk.stderr);
  assert.deepEqual(emptyOk.calls, [
    ['view', '@cedarloom/vault@0.1.0', 'version'],
    ['publish', './packages/cli', '--provenance'],
  ]);

  // Non-404 registry/network error (including incidental E404 substring without `code E404`) -> exits non-zero and does NOT publish.
  for (const stderr of ['npm error code E503\n', 'proxy error req-E404-timeout\n']) {
    const transient = runPublish({ NPM_VIEW_EXIT: '1', NPM_VIEW_STDOUT: '', NPM_VIEW_STDERR: stderr });
    assert.notEqual(transient.status, 0, stderr);
    assert.deepEqual(transient.calls, [['view', '@cedarloom/vault@0.1.0', 'version']], stderr);
  }

  // Unexpected stdout version mismatch with exit 0 -> exits non-zero and does NOT publish.
  const mismatch = runPublish({ NPM_VIEW_EXIT: '0', NPM_VIEW_STDOUT: '0.2.0\n', NPM_VIEW_STDERR: '' });
  assert.notEqual(mismatch.status, 0);
  assert.deepEqual(mismatch.calls, [['view', '@cedarloom/vault@0.1.0', 'version']]);
});

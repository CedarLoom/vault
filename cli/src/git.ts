import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { CvError, errCode } from './config.ts';

export const GIT_TIMEOUT_MS = 60_000;
const IN_PROGRESS = ['MERGE_HEAD', 'REBASE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];

function scrubbedEnv(root: string, keepIndex: boolean): NodeJS.ProcessEnv {
  const savedIndex = keepIndex ? process.env.GIT_INDEX_FILE : undefined;
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_')) env[k] = v;
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CEILING_DIRECTORIES = dirname(root);
  if (savedIndex) env.GIT_INDEX_FILE = savedIndex;
  return env;
}

export function gitRun(
  root: string,
  args: string[],
  opts: { timeout?: number; keepIndex?: boolean; allowFail?: boolean } = {},
): { status: number; stdout: string; stderr: string } {
  const timeout = opts.timeout ?? GIT_TIMEOUT_MS;
  const res = spawnSync('git', ['--literal-pathspecs', '-C', root, ...args], {
    env: scrubbedEnv(root, opts.keepIndex === true),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
  });
  if (errCode(res.error) === 'ETIMEDOUT') {
    throw new CvError(2, `git timed out after ${timeout / 1000}s`);
  }
  if (errCode(res.error) === 'ENOENT') throw new CvError(2, 'git is not installed');
  if (res.error) throw new CvError(2, `git failed: ${res.error.message}`);
  const status = res.status ?? 1;
  if (status !== 0 && !opts.allowFail) {
    throw new CvError(2, `git failed: ${res.stderr.trim() || `exit ${status}`}`);
  }
  return { status, stdout: res.stdout, stderr: res.stderr };
}

export function gitRunBuffer(root: string, args: string[], keepIndex = false): Buffer | null {
  const res = spawnSync('git', ['--literal-pathspecs', '-C', root, ...args], {
    env: scrubbedEnv(root, keepIndex),
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
  });
  if (res.error || res.status !== 0) return null;
  return res.stdout;
}

export function gitDirOf(root: string): string {
  const raw = gitRun(root, ['rev-parse', '--git-dir']).stdout.trim();
  return isAbsolute(raw) ? raw : resolve(root, raw);
}

export function hasGitRepo(vault: string): boolean {
  return existsSync(join(vault, '.git'));
}

export function assertGitRepo(vault: string): string {
  let root: string;
  try {
    root = realpathSync(vault);
  } catch (error) {
    throw new CvError(2, `cannot access vault ${vault}: ${(error as Error).message}`);
  }
  if (!existsSync(join(root, '.git'))) {
    throw new CvError(2, `vault is not a git repository: ${root}`);
  }
  const gitDir = gitDirOf(root);
  for (const marker of IN_PROGRESS) {
    if (existsSync(join(gitDir, marker))) {
      throw new CvError(2, `git merge or rebase is in progress in ${root}`);
    }
  }
  return root;
}

export function gitInit(root: string): boolean {
  if (existsSync(join(root, '.git'))) return false;
  gitRun(root, ['init']);
  return true;
}

export function hasHead(root: string): boolean {
  return gitRun(root, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true }).status === 0;
}

export function defaultBranch(root: string): string {
  const origin = gitRun(root, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], { allowFail: true });
  if (origin.status === 0) {
    const ref = origin.stdout.trim().replace(/^refs\/remotes\/origin\//, '');
    if (ref) return ref;
  }
  for (const name of ['main', 'master']) {
    if (gitRun(root, ['show-ref', '--verify', '-q', `refs/heads/${name}`], { allowFail: true }).status === 0) {
      return name;
    }
  }
  return 'main';
}

export function currentBranch(root: string): string | null {
  const res = gitRun(root, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true });
  return res.status === 0 ? res.stdout.trim() || null : null;
}

export function requireReviewBranch(vault: string): string {
  const root = assertGitRepo(vault);
  const branch = currentBranch(root);
  if (!branch) throw new CvError(1, 'detached HEAD is not allowed; switch to a review branch');
  const def = defaultBranch(root);
  if (branch === def) {
    throw new CvError(1, `refused on default branch "${def}"; switch to a review branch`);
  }
  return branch;
}

// ENOTDIR: a parent of the deleted path is now a file.
function isPresent(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (errCode(error) === 'ENOENT' || errCode(error) === 'ENOTDIR') return false;
    throw error;
  }
}

export function commitPaths(vault: string, paths: string[], message: string): void {
  const root = assertGitRepo(vault);
  if (paths.length === 0) return;
  // `git add` refuses a path whose deletion is staged; `git commit` records deletions by itself.
  const present = paths.filter((rel) => isPresent(join(root, rel)));
  for (let i = 0; i < present.length; i += 500) {
    gitRun(root, ['add', '--', ...present.slice(i, i + 500)]);
  }
  const res = gitRun(root, ['commit', '-m', message, '--', ...paths], { allowFail: true });
  if (res.status !== 0) {
    // Absent paths were not staged here, and a reset without paths would unstage everything.
    if (present.length > 0) {
      const unstage = hasHead(root) ? ['reset', '-q', 'HEAD'] : ['rm', '--cached', '-q', '-f', '--ignore-unmatch'];
      gitRun(root, [...unstage, '--', ...present], { allowFail: true });
    }
    const detail = (res.stderr || res.stdout).trim();
    const isRefusal = /refused|error \[|check failed|gitleaks|finding/i.test(detail);
    throw new CvError(isRefusal ? 1 : 2, `git commit failed: ${detail || `exit ${res.status}`}`);
  }
}

// A rename's source is listed only when `keep` takes its destination, so a commit never splits the two.
export function changedPaths(root: string, keep: (rel: string) => boolean = () => true): Set<string> {
  const res = gitRun(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const fields = res.stdout.split('\0');
  const out = new Set<string>();
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3).normalize('NFC');
    out.add(path);
    if (xy.includes('R') || xy.includes('C')) {
      const from = fields[++i];
      // As Git spells it: a normalized source can name no tracked file.
      if (from && xy.includes('R') && keep(path)) out.add(from);
    }
  }
  return out;
}

export function stageAndCommitMarkdown(vault: string, message: string): string[] {
  const root = assertGitRepo(vault);
  const isNote = (rel: string): boolean => {
    if (!rel.endsWith('.md')) return false;
    const parts = rel.split('/');
    if (parts.some((p) => p.startsWith('.'))) return false;
    return parts[0] !== 'inbox' && parts[0] !== 'archive';
  };
  const files = [...changedPaths(root, isNote)].filter(isNote).sort();
  if (files.length === 0) return [];
  commitPaths(root, files, message);
  return files;
}

export interface StagedBlob {
  path: string;
  status: string;
  data: Buffer;
}

export function stagedBlobs(vault: string): StagedBlob[] {
  const root = assertGitRepo(vault);
  const res = gitRun(root, ['diff', '--cached', '--name-status', '-z', '--diff-filter=ACMR'], { keepIndex: true });
  const tokens = res.stdout.split('\0');
  const blobs: StagedBlob[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i];
    if (!status) continue;
    let rel: string | undefined;
    if (status.startsWith('R') || status.startsWith('C')) {
      rel = tokens[i + 2];
      i += 2;
    } else {
      rel = tokens[i + 1];
      i += 1;
    }
    if (!rel) continue;
    const data = gitRunBuffer(root, ['show', `:0:${rel}`], true);
    if (data !== null) blobs.push({ path: rel.normalize('NFC'), status, data });
  }
  return blobs;
}

export function resolveBaseRef(root: string, base?: string): string | null {
  if (base) {
    const check = gitRun(root, ['rev-parse', '--verify', '-q', `${base}^{commit}`], { allowFail: true });
    if (check.status !== 0) throw new CvError(2, `invalid base commit: ${base}`);
    return base;
  }
  const candidate = `origin/${defaultBranch(root)}`;
  const check = gitRun(root, ['rev-parse', '--verify', '-q', `${candidate}^{commit}`], { allowFail: true });
  return check.status === 0 ? candidate : null;
}

export function readBaseFile(root: string, base: string, rel: string): string | null {
  const res = gitRun(root, ['show', `${base}:${rel}`], { allowFail: true });
  return res.status === 0 ? res.stdout : null;
}

export function trackedAndUnignoredFiles(root: string): string[] {
  const res = gitRun(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  return res.stdout
    .split('\0')
    .filter((entry) => entry.length > 0 && existsSync(join(root, entry)))
    .map((entry) => entry.normalize('NFC'))
    .sort();
}

export function gitPush(vault: string): void {
  const root = assertGitRepo(vault);
  const res = gitRun(root, ['push'], { allowFail: true });
  if (res.status !== 0) {
    throw new CvError(2, `git push failed: ${(res.stderr || res.stdout).trim() || `exit ${res.status}`}`);
  }
}

import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CvError, guardVaultPath, saveConfig } from './config.ts';
import { gitInit, gitRun } from './git.ts';
import { getPreset, type Mode } from './presets.ts';
import { readFileNoFollow, writeAtomic } from './write.ts';

export const REQUIRED_GITIGNORE = [
  '/inbox/',
  '/archive/',
  '/skipped.log',
  '/.obsidian/workspace*.json',
];

export const HOOK_MARKER = '# managed-by: cvault';
const HOOK_SCRIPT = `#!/bin/sh\n${HOOK_MARKER}\nexec cvault check --staged\n`;

export interface InitResult {
  vault: string;
  mode: Mode;
  createdFolders: string[];
  gitInitialized: boolean;
  hookInstalled: boolean;
  copiedObsidian: string[];
  warning?: string;
}

function mergeGitignore(root: string): void {
  const file = join(root, '.gitignore');
  let existing = '';
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    if (stat.isSymbolicLink()) throw new CvError(2, '.gitignore is a symbolic link');
    existing = readFileNoFollow(file, '.gitignore').toString('utf8');
  }
  const lines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
  const missing = REQUIRED_GITIGNORE.filter((entry) => !lines.has(entry));
  if (missing.length === 0) return;
  const prefix = existing.length > 0 && !existing.endsWith('\n') ? `${existing}\n` : existing;
  writeAtomic(file, `${prefix}${missing.join('\n')}\n`, 0o644);
}

function installPreCommitHook(root: string): boolean {
  // The common directory: a linked worktree runs the hooks of its main repository.
  const hooksDir = join(resolve(root, gitRun(root, ['rev-parse', '--git-common-dir']).stdout.trim()), 'hooks');
  mkdirSync(hooksDir, { recursive: true });
  const usedDir = resolve(root, gitRun(root, ['rev-parse', '--git-path', 'hooks']).stdout.trim());
  if (!existsSync(usedDir) || realpathSync(usedDir) !== realpathSync(hooksDir)) {
    const used = join(usedDir, 'pre-commit');
    if (existsSync(used) && readFileSync(used, 'utf8').includes('cvault check --staged')) return false;
    throw new CvError(2, `core.hooksPath makes git run the hooks in ${usedDir}, so the pre-commit check of this vault would never run; set it for this vault with: git -C ${JSON.stringify(root)} config core.hooksPath ${JSON.stringify(hooksDir)}`);
  }
  const hookPath = join(hooksDir, 'pre-commit');
  const stat = lstatSync(hookPath, { throwIfNoEntry: false });
  if (stat) {
    if (stat.isSymbolicLink()) throw new CvError(2, '.git/hooks/pre-commit is a symbolic link');
    const content = readFileNoFollow(hookPath, '.git/hooks/pre-commit').toString('utf8');
    if (!content.includes(HOOK_MARKER)) {
      throw new CvError(2, 'warning: existing custom .git/hooks/pre-commit was not created by cvault; refusing to overwrite');
    }
    if (content === HOOK_SCRIPT) {
      chmodSync(hookPath, 0o755);
      return false;
    }
  }
  writeAtomic(hookPath, HOOK_SCRIPT, 0o755);
  chmodSync(hookPath, 0o755);
  return true;
}

function copyMissingDir(srcDir: string, destDir: string, relBase = ''): string[] {
  const copied: string[] = [];
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      const dStat = lstatSync(dest, { throwIfNoEntry: false });
      if (dStat?.isSymbolicLink()) throw new CvError(2, `${rel}: destination is a symbolic link`);
      if (!dStat) mkdirSync(dest, { recursive: true });
      copied.push(...copyMissingDir(src, dest, rel));
    } else if (entry.isFile()) {
      if (existsSync(dest)) continue;
      const dStat = lstatSync(dest, { throwIfNoEntry: false });
      if (dStat?.isSymbolicLink()) throw new CvError(2, `${rel}: destination is a symbolic link`);
      const data = readFileNoFollow(src, rel);
      writeAtomic(dest, data, 0o644);
      copied.push(rel);
    }
  }
  return copied;
}

export function initVault(opts: { vault: string; mode: Mode; obsidian?: string }): InitResult {
  const { abs, warning } = guardVaultPath(opts.vault);
  mkdirSync(abs, { recursive: true });
  const preset = getPreset(opts.mode);
  const createdFolders: string[] = [];
  for (const folder of [...preset.folders, ...preset.refused]) {
    const target = join(abs, folder);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new CvError(2, `${folder}: symbolic link is not allowed`);
    if (!stat) {
      mkdirSync(target, { recursive: true });
      createdFolders.push(folder);
    }
  }
  mergeGitignore(abs);
  const gitInitialized = gitInit(abs);
  const hookInstalled = installPreCommitHook(abs);
  let copiedObsidian: string[] = [];
  if (opts.obsidian) {
    const src = resolve(opts.obsidian);
    if (!existsSync(src)) throw new CvError(2, `obsidian directory not found: ${src}`);
    copiedObsidian = copyMissingDir(src, abs);
  }
  saveConfig({ vault: abs, mode: opts.mode });
  return { vault: abs, mode: opts.mode, createdFolders, gitInitialized, hookInstalled, copiedObsidian, warning };
}

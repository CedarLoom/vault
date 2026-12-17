import { randomBytes } from 'node:crypto';
import { closeSync, constants, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { isMode, type Mode } from './presets.ts';

export class CvError extends Error {
  readonly exitCode: 1 | 2 | 3;

  constructor(exitCode: 1 | 2 | 3, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

export interface Config {
  vault: string;
  mode: Mode;
}

export function errCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null | undefined)?.code;
}

export function cvaultHome(): string {
  const env = process.env.CVAULT_HOME;
  return env && env.trim() !== '' ? resolve(env) : join(homedir(), '.config', 'cvault');
}

export function configPath(): string {
  return join(cvaultHome(), 'config.json');
}

export function lockPath(): string {
  return join(cvaultHome(), 'vault.lock');
}

export function guardVaultPath(vaultPath: string): { abs: string; warning?: string } {
  if (!vaultPath || vaultPath.trim() === '') {
    throw new CvError(2, 'vault path is required');
  }
  const abs = resolve(vaultPath);
  const home = resolve(homedir());
  if (abs === sep || abs === home || home.startsWith(abs.endsWith(sep) ? abs : abs + sep)) {
    throw new CvError(2, `vault path cannot be HOME or an ancestor of HOME: ${abs}`);
  }
  if (process.platform === 'darwin') {
    for (const folder of ['Desktop', 'Documents']) {
      const guarded = join(home, folder);
      if (abs === guarded || abs.startsWith(guarded + sep)) {
        return {
          abs,
          warning: `warning: macOS privacy restricts background jobs under ~/${folder}; consider moving the vault outside it`,
        };
      }
    }
  }
  return { abs };
}

export function loadConfig(): Config {
  const file = configPath();
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if (errCode(error) === 'ENOENT') {
      throw new CvError(2, `config not found at ${file}; run cvault init first`);
    }
    throw new CvError(2, `cannot read config ${file}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CvError(2, `invalid JSON in ${file}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CvError(2, `invalid config object in ${file}`);
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.vault !== 'string' || !isMode(record.mode)) {
    throw new CvError(2, `config ${file} must contain "vault" (string) and "mode" ("personal" or "team")`);
  }
  const { abs } = guardVaultPath(record.vault);
  return { vault: abs, mode: record.mode };
}

export function tryLoadConfig(): Config | undefined {
  try {
    return loadConfig();
  } catch {
    return undefined;
  }
}

export function saveConfig(cfg: Config): void {
  const file = configPath();
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.config.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  const payload = `${JSON.stringify({ vault: cfg.vault, mode: cfg.mode }, null, 2)}\n`;
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, payload, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    renameSync(temp, file);
  } catch (error) {
    try { closeSync(fd); } catch { /* already closed */ }
    try { unlinkSync(temp); } catch { /* ignore */ }
    throw new CvError(2, `cannot write config ${file}: ${(error as Error).message}`);
  }
}

export function validateRelPath(raw: string): string {
  if (!raw || raw.includes('\0') || raw.includes('\\')) {
    throw new CvError(2, `invalid relative path: ${raw}`);
  }
  const rel = raw.normalize('NFC');
  if (rel.startsWith('/') || rel.endsWith('/')) {
    throw new CvError(2, `path must be vault-relative without leading or trailing slash: ${raw}`);
  }
  const parts = rel.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..' || part.startsWith('.')) {
      throw new CvError(2, `invalid path segment in: ${raw}`);
    }
  }
  return rel;
}

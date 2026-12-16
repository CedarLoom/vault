import { spawn } from 'node:child_process';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));

// Runs cvault with `args` while the test holds the vault lock of the config folder `config`, and makes `change` once cvault
// waits for the lock, which it shows by its own lock file: after the edit computed its change, before its check under
// the lock.
export async function whileLocked(config: string, env: NodeJS.ProcessEnv, args: string[], change: () => void) {
  const lock = join(config, 'vault.lock');
  writeFileSync(lock, `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  const child = spawn(process.execPath, [cvault, ...args], { env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (data) => (stdout += data));
  child.stderr.on('data', (data) => (stderr += data));
  let ended = false;
  const status = new Promise<number | null>((resolve) => child.on('close', (code) => {
    ended = true;
    resolve(code);
  }));
  while (!ended && !readdirSync(config).some((name) => name.startsWith('.vault.lock.'))) await sleep(20);
  change();
  rmSync(lock);
  const code = await status;
  return { stdout, stderr, status: code };
}

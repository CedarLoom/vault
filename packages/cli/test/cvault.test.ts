import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));

test('prints the version', () => {
  // A fresh HOME, so cvault never reaches the real config or vault.
  const home = mkdtempSync(join(tmpdir(), 'cvault-'));
  try {
    const result = spawnSync(process.execPath, [cvault, '--version'], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
    expect(result.stdout).toBe('0.1.0\n'); // x-release-please-version
    expect(result.status).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

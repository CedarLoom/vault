import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { append, read } from '../src/index.ts';

// Fixed random bytes, so the test knows each temporary file name a write picks.
vi.mock('node:crypto', async (original) => ({ ...await original<typeof import('node:crypto')>(), randomBytes: (n: number) => Buffer.alloc(n) }));

// A scratch config folder and vault per test: never the real ones.
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'temp-'));
  mkdirSync(join(dir, 'vault/projects'), { recursive: true });
  mkdirSync(join(dir, 'home'));
  writeFileSync(join(dir, 'vault/projects/billing.md'), '# Billing\n\n## Log\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('a write whose temporary file name is taken fails and leaves the file there', async () => {
  for (const taken of [
    `home/.vault.lock.${process.pid}.00000000`,
    `home/.audit.pending.${process.pid}.00000000.tmp`,
    `vault/projects/.billing.md.${process.pid}.00000000.tmp`,
  ]) {
    writeFileSync(join(dir, taken), 'not this run\'s\n');
    const write = append(join(dir, 'home'), read(join(dir, 'vault'), 'projects/billing.md'), [
      { kind: 'log', text: '- 2026-12-12 Sent the invoices (source: chat)' },
    ], { client: 'test' });
    await expect(write, taken).rejects.toThrow(/EEXIST/);
    expect(readFileSync(join(dir, taken), 'utf8'), taken).toBe('not this run\'s\n');
    rmSync(join(dir, taken));
  }
  expect(readFileSync(join(dir, 'vault/projects/billing.md'), 'utf8')).toBe('# Billing\n\n## Log\n');
  expect(existsSync(join(dir, 'home/vault.lock'))).toBe(false);
});

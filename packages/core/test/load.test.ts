import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConflictError, read } from '../src/index.ts';

// A test sets `fault.afterOpen` to run right after the gateway opens a file, as another writer's rename would.
const fault = vi.hoisted(() => ({ afterOpen: undefined as ((path: string) => void) | undefined }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  type Open = (path: string, ...rest: unknown[]) => number;
  const open = fs.openSync as unknown as Open;
  return {
    ...fs,
    openSync: (path: string, ...rest: unknown[]) => {
      const fd = open(path, ...rest);
      const after = fault.afterOpen;
      fault.afterOpen = undefined;
      after?.(path);
      return fd;
    },
  };
});

let dir: string;
let vault: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'load-'));
  vault = join(dir, 'vault');
  mkdirSync(join(vault, 'projects'), { recursive: true });
  writeFileSync(join(vault, 'projects/billing.md'), '# Billing\n');
});
afterEach(() => {
  fault.afterOpen = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('a note another writer replaces while it is read is a ConflictError, not a refusal', () => {
  // The rename leaves the open file with no link, as when a second writer's write lands between the open and the stat.
  fault.afterOpen = (path) => {
    writeFileSync(`${path}.new`, '# Billing\n\n## Log\n');
    renameSync(`${path}.new`, path);
  };
  expect(() => read(vault, 'projects/billing.md')).toThrow(ConflictError);
  expect(readFileSync(join(vault, 'projects/billing.md'), 'utf8')).toBe('# Billing\n\n## Log\n');
});

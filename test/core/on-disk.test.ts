// onDisk when a file of the folder is removed between the listing and the scan, as another process may.
import { linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { onDisk } from '../../src/core/ops.ts';

const fault = vi.hoisted(() => ({ afterList: undefined as (() => void) | undefined }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  type List = (path: string, ...rest: unknown[]) => string[];
  const list = fs.readdirSync as unknown as List;
  return {
    ...fs,
    readdirSync: (path: string, ...rest: unknown[]) => {
      // Sorted, so the vanishing file comes first on any file system.
      const entries = list(path, ...rest).toSorted();
      const after = fault.afterList;
      fault.afterList = undefined;
      after?.();
      return entries;
    },
  };
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('onDisk skips a file removed during the scan and finds the note under its listed name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-on-disk-'));
  dirs.push(dir);
  // The vanishing file sorts first, so the scan reaches it before the match.
  writeFileSync(join(dir, '0-gone.md'), '');
  writeFileSync(join(dir, 'a.md'), '# A\n');
  // After the listing, 0-gone.md goes and b.md comes as a.md under a name the listing lacks, as another case of it
  // on a file system that ignores case.
  fault.afterList = () => {
    rmSync(join(dir, '0-gone.md'));
    linkSync(join(dir, 'a.md'), join(dir, 'b.md'));
  };
  expect(onDisk(dir, 'b.md')).toBe('a.md');
  // A note removed itself keeps its name; the write then reports it missing.
  expect(onDisk(dir, 'none.md')).toBe('none.md');
});

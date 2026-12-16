import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConflictError, parseSchema, read } from '../../src/core/index.ts';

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

// A minimal schema.json of version 2 with what `more` gives.
const schemaText = (more: object) => JSON.stringify({ type: 'test', version: 2, kinds: {}, views: {}, ...more });

test('schema.json version 1 is refused, naming version', () => {
  expect(() => parseSchema(schemaText({ version: 1 }), 'schema.json')).toThrow('schema.json: version: Invalid input: expected 2');
});

test('schema.json folders: a folder with a leading dot, such as .git, or a slash is refused', () => {
  for (const name of ['.git', '.obsidian', 'a/b']) {
    expect(() => parseSchema(schemaText({ folders: { [name]: {} } }), 'schema.json'), name).toThrow(/^schema\.json: folders\./);
  }
});

test('schema.json files path: a root file with .., a slash or a leading dot is refused; a plain name loads', () => {
  for (const name of ['..', 'notes/index.md', '.hidden.md', 'a\\b.md']) {
    expect(() => parseSchema(schemaText({ files: { [name]: '# x\n' } }), 'schema.json'), name).toThrow(/^schema\.json: files\./);
  }
  expect(parseSchema(schemaText({ files: { 'index.md': '# Index\n' } }), 'schema.json').files).toEqual({ 'index.md': '# Index\n' });
});

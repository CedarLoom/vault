import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));

test('prints the version', () => {
  // A fresh HOME, so cvault never reaches the real config or vault.
  const home = mkdtempSync(join(tmpdir(), 'cvault-'));
  try {
    const result = spawnSync(process.execPath, [cvault, '--version'], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
    expect(result.stdout).toBe('1.0.0\n'); // x-release-please-version
    expect(result.status).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a removed command such as open exits 1 with the usage that lists the commands', () => {
  const home = mkdtempSync(join(tmpdir(), 'cvault-'));
  try {
    const result = spawnSync(process.execPath, [cvault, 'open'], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
    expect([result.status, result.stdout, result.stderr]).toEqual([1, '', 'usage: cvault --version | cvault --help | cvault <command>\ncommands: add, ensure, init, starter, inbox, rules, daily, forget, note, source, check, decision, get, obsidian, search, session\n']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('--help and -h print the usage with the commands on stdout and exit 0', () => {
  const home = mkdtempSync(join(tmpdir(), 'cvault-'));
  try {
    for (const flag of ['--help', '-h']) {
      const result = spawnSync(process.execPath, [cvault, flag], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
      expect([result.status, result.stdout, result.stderr]).toEqual([0, 'usage: cvault --version | cvault --help | cvault <command>\ncommands: add, ensure, init, starter, inbox, rules, daily, forget, note, source, check, decision, get, obsidian, search, session\n', '']);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

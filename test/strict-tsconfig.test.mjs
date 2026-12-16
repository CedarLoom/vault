// The strict-tsconfig gate refuses a config missing a required flag or turning a strict sub-flag off, and accepts solution files.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { loosened } from '../.github/scripts/strict-tsconfig.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const full = {
  strict: true,
  noUncheckedIndexedAccess: true,
  noImplicitOverride: true,
  noFallthroughCasesInSwitch: true,
};

test('strict-tsconfig accepts a config with all strict flags and solution files', () => {
  assert.deepEqual(loosened({ compilerOptions: full }), []);
  assert.deepEqual(loosened({ compilerOptions: {}, references: [{ path: './packages/core' }] }), []);
});

test('strict-tsconfig reports missing required flags and turned-off strict sub-flags', () => {
  assert.deepEqual(loosened({ compilerOptions: { ...full, noUncheckedIndexedAccess: undefined } }), ['noUncheckedIndexedAccess']);
  assert.deepEqual(loosened({ compilerOptions: { ...full, strictNullChecks: false } }), ['strictNullChecks']);
});

test('strict-tsconfig passes on every tracked tsconfig in the repository', () => {
  const result = spawnSync(process.execPath, ['.github/scripts/strict-tsconfig.mjs'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^All \d+ TypeScript configs are strict\.\n$/);
});

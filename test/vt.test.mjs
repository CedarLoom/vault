// `pnpm vt` passes when a matching test passes and fails when the name matches no test.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const vt = (name) => spawnSync(process.execPath, ['.github/scripts/vt.mjs', 'packages/cli', name], { cwd: root, encoding: 'utf8' });

test('vt passes a matching test', () => {
  assert.equal(vt('prints the version').status, 0);
});

test('vt fails when no test matches', () => {
  assert.equal(vt('no test has this name').status, 1);
});

test('vt matches the name as written, not as a regular expression', () => {
  assert.equal(vt('prints the versio.').status, 1);
});

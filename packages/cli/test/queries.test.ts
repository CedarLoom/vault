import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { withSchema } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));
const golden = fileURLToPath(new URL('../../../test/golden/second-brain/ask/vault', import.meta.url));

// A scratch HOME per test that holds a copy of the golden ask vault and a config folder naming it: no test reaches the
// real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-queries-'));
  scratch.push(dir);
  cpSync(golden, join(dir, 'vault'), { recursive: true });
  withSchema(join(dir, 'vault'));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  return dir;
}

function run(dir: string, args: string[]) {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  const { stdout, stderr, status } = spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  return { stdout, stderr, status };
}

const testPlan = 'h:845df6ae0f1e24d9f867695e60cc77e0f8d368fa';
const notes = 'h:74162b4b0b8bf621f230e1a4f264c56cfb780075';

test('cvault open prints open tasks and commitments as note:line id text, after a sync of the index', () => {
  const dir = home();
  // A commitment added to the vault is listed by the next call, as the command syncs the index first.
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'),
    '# Shop\n\n## Commitments\n\n- [/] Draft the pricing page [wait:: [[Sam Lee]]] [due:: 2026-12-01] (source: chat) ^c1a2b3\n');
  const open = run(dir, ['open', '--person', 'Sam Lee', '--json']);
  expect([JSON.parse(open.stdout).map((entry: { id: string }) => entry.id), open.stderr, open.status])
    .toEqual([['c1a2b3', testPlan, notes], '', 0]);
  const text = run(dir, ['open', '--person', 'Sam Lee', '--limit', '1']);
  expect(text).toEqual({
    stdout: 'projects/shop.md:5 c1a2b3 Draft the pricing page [wait:: [[Sam Lee]]] [due:: 2026-12-01]\n',
    stderr: '', status: 0,
  });
});

test('cvault open: none found exits 1; a bad option or value exits 2; removed commands exit 1', () => {
  const dir = home();
  expect(run(dir, ['open', '--kind', 'task', '--person', 'Sam Lee', '--json'])).toEqual({ stdout: '[]\n', stderr: '', status: 1 });
  expect(run(dir, ['open', '--kind', 'task', '--person', 'Sam Lee'])).toEqual({ stdout: '', stderr: 'cvault open: nothing found\n', status: 1 });
  for (const args of [['open', '--kind', 'decision'], ['open', '--limit', '0'], ['open', 'extra']]) {
    expect(run(dir, args).status).toBe(2);
  }
  for (const name of 'related timeline brief'.split(' ')) {
    expect(run(dir, [name]).status).toBe(1);
  }
});

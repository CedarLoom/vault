import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { withSchema } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));

// A scratch HOME per test that holds the config folder and the vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function run(dir: string, args: string[], input = '') {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  return spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8', input });
}

test('forget preview then yes: the preview prints as JSON and writes nothing; --yes deletes only the person note and prints the same JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-forget-'));
  scratch.push(dir);
  const vault = join(dir, 'vault');
  mkdirSync(join(vault, 'people'), { recursive: true });
  mkdirSync(join(vault, 'projects'));
  withSchema(vault);
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault }));
  writeFileSync(join(vault, 'people', 'Sam Lee.md'), '# Sam Lee\n');
  writeFileSync(join(vault, 'people', 'Riya Patel.md'), '# Riya Patel\n');
  const shop = '# Shop\n\n- Call Sam Lee (source: chat)\n- Lunch with Sam and Riya Patel (source: chat)\n- Ship it (source: chat)\n';
  writeFileSync(join(vault, 'projects', 'shop.md'), shop);
  const json = {
    person: 'people/Sam Lee.md', names: ['sam lee'], delete: 'people/Sam Lee.md',
    mentions: [
      { note: 'projects/shop.md', line: 3, text: '- Call Sam Lee (source: chat)' },
      { note: 'projects/shop.md', line: 4, text: '- Lunch with Sam and Riya Patel (source: chat)', unsure: true },
    ],
    files: [],
    stays: [
      'git history keeps the note as last committed',
      'daily-plan.json in the config folder until the next daily run',
      'index.sqlite in the config folder until its next sync, and its freed pages until SQLite reuses them',
      'dashboard.html in the config folder, left by an earlier version, until the user deletes it',
    ],
  };

  const preview = run(dir, ['forget', 'people/Sam Lee.md']);
  expect([preview.stderr, preview.status]).toEqual(['', 0]);
  expect(JSON.parse(preview.stdout)).toEqual(json);
  expect(existsSync(join(vault, 'people', 'Sam Lee.md'))).toBe(true);

  const done = run(dir, ['forget', 'people/Sam Lee.md', '--yes']);
  expect([done.stderr, done.status]).toEqual(['', 0]);
  expect(JSON.parse(done.stdout)).toEqual(json);
  expect(existsSync(join(vault, 'people', 'Sam Lee.md'))).toBe(false);
  expect(readFileSync(join(vault, 'projects', 'shop.md'), 'utf8')).toBe(shop);

  expect(run(dir, ['forget']).status).toBe(2);
  // Valid edits on stdin, so only the gone option can fail the call.
  expect(run(dir, ['forget', 'people/Riya Patel.md', '--edits'], '[]').status).toBe(2);
  expect(run(dir, ['forget', 'people/Riya Patel.md', '--first-name']).status).toBe(2);
  expect(run(dir, ['forget', 'projects/shop.md']).status).toBe(1);
  expect(existsSync(join(vault, 'people', 'Riya Patel.md'))).toBe(true);
});

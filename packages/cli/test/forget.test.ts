import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));

// A scratch HOME per test that holds the config folder and the vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function run(dir: string, args: string[], input = '') {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  return spawnSync(process.execPath, [sb, ...args], { env, encoding: 'utf8', input });
}

test('forget preview then yes: the preview prints as JSON and writes nothing; --yes refuses while a row naming others needs a text, then forgets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-forget-'));
  scratch.push(dir);
  const vault = join(dir, 'vault');
  mkdirSync(join(vault, 'people'), { recursive: true });
  mkdirSync(join(vault, 'projects'));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault, templates: ['crm'], consent: { crm: '2026-12-01' } }));
  writeFileSync(join(vault, 'people', 'Sam Lee.md'), '# Sam Lee\n');
  writeFileSync(join(vault, 'people', 'Riya Patel.md'), '# Riya Patel\n');
  writeFileSync(join(vault, 'projects', 'shop.md'), '# Shop\n\n- Call Sam Lee (source: chat)\n- Lunch with Sam Lee and Riya Patel (source: chat)\n- Ship it (source: chat)\n');
  const before = readFileSync(join(vault, 'projects', 'shop.md'), 'utf8');

  const first = run(dir, ['forget', 'people/Sam Lee.md']);
  expect([first.stderr, first.status]).toEqual(['', 0]);
  const preview = JSON.parse(first.stdout);
  expect(preview.needs).toEqual([{ note: 'projects/shop.md', line: 4, text: '- Lunch with Sam Lee and Riya Patel (source: chat)' }]);
  expect(preview.counts).toEqual({ notes: 2, mentions: 1 });
  expect(readFileSync(join(vault, 'projects', 'shop.md'), 'utf8')).toBe(before);
  expect(existsSync(join(dir, 'config', 'tokens'))).toBe(false);
  // --yes while a row still needs a text: refused, nothing written.
  const early = run(dir, ['forget', 'people/Sam Lee.md', '--yes']);
  expect([early.stdout, early.stderr, early.status]).toEqual(['', 'sb forget: 1 rows still need a text; give them with --edits\n', 1]);
  expect(readFileSync(join(vault, 'projects', 'shop.md'), 'utf8')).toBe(before);
  expect(existsSync(join(vault, 'people', 'Sam Lee.md'))).toBe(true);

  const edits = JSON.stringify([{ note: 'projects/shop.md', line: 4, text: '- Lunch with Riya Patel (source: chat)' }]);
  const second = run(dir, ['forget', 'people/Sam Lee.md', '--edits'], edits);
  expect([second.stderr, second.status]).toEqual(['', 0]);
  expect(JSON.parse(second.stdout).needs).toEqual([]);
  expect(readFileSync(join(vault, 'projects', 'shop.md'), 'utf8')).toBe(before);

  const done = run(dir, ['forget', 'people/Sam Lee.md', '--edits', '--yes'], edits);
  expect([done.stderr, done.status]).toEqual(['', 0]);
  expect(JSON.parse(done.stdout)).toMatchObject({ notes: 2, mentions: 2 });
  expect(existsSync(join(vault, 'people', 'Sam Lee.md'))).toBe(false);
  expect(readFileSync(join(vault, 'projects', 'shop.md'), 'utf8')).toBe('# Shop\n\n- Lunch with Riya Patel (source: chat)\n- Ship it (source: chat)\n');

  expect(run(dir, ['forget']).status).toBe(2);
  expect(run(dir, ['forget', 'people/Riya Patel.md', '--edits'], '{}').status).toBe(1);
  expect(run(dir, ['forget', 'people/Riya Patel.md', '--edits'], 'x').status).toBe(2);
});

import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const seed = fileURLToPath(new URL('../../../test/golden/track-record/next/track-record', import.meta.url));

// A scratch HOME per test that holds the config folder, the vault and the track-record folder: no test reaches the
// real config, vault or track-record folder.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function run(dir: string, args: string[]) {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  return spawnSync(process.execPath, [sb, ...args], { env, encoding: 'utf8' });
}

// A HOME whose vault holds the golden track-record case `next`, imported by `sb import track-record`.
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-evidence-'));
  scratch.push(dir);
  cpSync(seed, join(dir, 'track-record'), { recursive: true });
  mkdirSync(join(dir, 'vault', 'daily'), { recursive: true });
  for (const day of ['2026-05-20', '2026-08-12', '2026-09-18', '2026-10-02']) {
    writeFileSync(join(dir, 'vault', 'daily', `${day}.md`), `# ${day}\n`);
  }
  writeFileSync(join(dir, 'vault', 'goals.md'), '# Goals\n\n## Review criteria\n');
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  expect(run(dir, ['import', 'track-record', '--home', join(dir, 'track-record')]).status).toBe(0);
  return dir;
}

test('evidence json: one object per criterion of goals.md, in its order, for the period given', () => {
  const dir = home();
  const json = run(dir, ['evidence', '--since', '2026-06-15', '--json']);
  expect([JSON.parse(json.stdout), json.stderr, json.status]).toEqual([[
    { criterion: 'Technical impact', wins: 2, with_effect: 2, last: '2026-10-02', gap: null },
    { criterion: 'Collaboration', wins: 1, with_effect: 0, last: '2026-09-18', gap: 'thin' },
    { criterion: 'Communication', wins: 0, with_effect: 0, last: null, gap: 'missing' },
  ], '', 0]);
});

test('evidence: a line per criterion; no criterion exits 1; a bad date or argument exits 2', () => {
  const dir = home();
  expect(run(dir, ['evidence', '--until', '2026-09-18'])).toMatchObject({
    stdout: 'Technical impact: wins 1, with effect 1, last 2026-08-12\n' +
      'Collaboration: wins 1, with effect 0, last 2026-09-18, gap thin\n' +
      'Communication: wins 1, with effect 1, last 2026-05-20\n',
    stderr: '', status: 0,
  });
  for (const args of [['--since', '2026-13-01'], ['--until'], ['Technical'], ['--kind', 'win']]) {
    expect(run(dir, ['evidence', ...args]).status).toBe(2);
  }
  writeFileSync(join(dir, 'vault', 'goals.md'), '# Goals\n');
  for (const day of ['2026-05-20', '2026-08-12', '2026-09-18', '2026-10-02']) {
    writeFileSync(join(dir, 'vault', 'daily', `${day}.md`), `# ${day}\n`);
  }
  expect(run(dir, ['evidence', '--json'])).toMatchObject({ stdout: '[]\n', status: 1 });
  expect(run(dir, ['evidence'])).toMatchObject({ stdout: '', stderr: 'sb evidence: no review criterion and no win\n', status: 1 });
});

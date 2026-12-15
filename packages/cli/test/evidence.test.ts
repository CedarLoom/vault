import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));

// A scratch HOME per test that holds the config folder and the vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function run(dir: string, args: string[]) {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  return spawnSync(process.execPath, [sb, ...args], { env, encoding: 'utf8' });
}

// The wins by day: one per daily note, with its criterion and, where it has one, its effect.
const wins = {
  '2026-05-20': 'Wrote the API style guide [effect:: four teams adopted the guide] [criterion:: Communication]',
  '2026-08-12': 'Cut the CI build time [effect:: from 22 to 9 minutes] [criterion:: Technical impact]',
  '2026-09-18': 'Mentored a new hire [criterion:: Collaboration]',
  '2026-10-02': 'Moved payment retries to a queue [effect:: failed retries dropped to 30 a week] [criterion:: Technical impact]',
};

// A HOME whose vault holds three review criteria in goals.md and the wins above.
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-evidence-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'vault', 'daily'), { recursive: true });
  for (const [day, win] of Object.entries(wins)) {
    writeFileSync(join(dir, 'vault', 'daily', `${day}.md`), `# ${day}\n\n## Wins\n\n- ${day} ${win} (source: chat)\n`);
  }
  writeFileSync(join(dir, 'vault', 'goals.md'), '# Goals\n\n## Review criteria\n\n### Criteria\n' +
    '- Technical impact: leads changes\n- Collaboration: mentors engineers\n- Communication: writes designs\n');
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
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

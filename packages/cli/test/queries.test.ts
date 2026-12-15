import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const golden = fileURLToPath(new URL('../../../test/golden/second-brain/ask/vault', import.meta.url));

// A scratch HOME per test that holds a copy of the golden ask vault and a config folder naming it: no test reaches the
// real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-queries-'));
  scratch.push(dir);
  cpSync(golden, join(dir, 'vault'), { recursive: true });
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  return dir;
}

function run(dir: string, args: string[]) {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  const { stdout, stderr, status } = spawnSync(process.execPath, [sb, ...args], { env, encoding: 'utf8' });
  return { stdout, stderr, status };
}

const testPlan = 'h:845df6ae0f1e24d9f867695e60cc77e0f8d368fa';
const visit = 'h:71aecb9548670a3857f46f34d0463da2fae96a85';
const notes = 'h:74162b4b0b8bf621f230e1a4f264c56cfb780075';

test('related, timeline and open print records as note:line id text, after a sync of the index', () => {
  const dir = home();
  expect(run(dir, ['related', 'Sam Lee'])).toEqual({
    stdout: '1 goals.md\n' +
      `1 projects/web-shop.md:17 ${visit} Book the warehouse visit [owe:: [[Sam Lee]]] [completion:: 2026-12-02]\n` +
      `1 projects/web-shop.md:18 ${notes} Share the vendor review notes [owe:: [[Sam Lee]]]\n` +
      `1 projects/web-shop.md:16 ${testPlan} Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12]\n` +
      '1 projects/web-shop.md\n',
    stderr: '', status: 0,
  });
  expect(run(dir, ['timeline', '--person', 'Sam Lee', '--since', '2026-12-03'])).toEqual({
    stdout: `projects/web-shop.md:16 ${testPlan} Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12]\n`,
    stderr: '', status: 0,
  });
  // A commitment added to the vault is listed by the next call, as each command syncs the index first.
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'),
    '# Shop\n\n## Commitments\n\n- [/] Draft the pricing page [wait:: [[Sam Lee]]] [due:: 2026-12-01] (source: chat) ^c1a2b3\n');
  const open = run(dir, ['open', '--person', 'Sam Lee', '--json']);
  expect([JSON.parse(open.stdout).map((entry: { id: string }) => entry.id), open.stderr, open.status])
    .toEqual([['c1a2b3', testPlan, notes], '', 0]);
});

test('brief prints the summary of the date; --json gives it as one object', () => {
  const dir = home();
  writeFileSync(join(dir, 'vault', 'daily', '2026-12-13.md'),
    '# 2026-12-13\n\n## Review\n\n### Tasks\n\n- [ ] Fix the refund call\n\n### Health\n\n- Ok: 9 notes checked, inbox empty, nothing for you.\n');
  expect(run(dir, ['brief', '--date', '2026-12-13'])).toEqual({
    stdout: `Brief for 2026-12-13
Overdue: 1
  projects/web-shop.md:16 ${testPlan} Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12]
Due today: none
Due in the next 7 days: none
Done in the last 7 days: none
Events in the last 7 days: none
Open tasks: 1, open commitments: 2
Review: daily/2026-12-13.md
  Tasks
    - [ ] Fix the refund call
Open Health questions: none
Meetings with notes in the last 7 days: none
People to be in touch with: none
`,
    stderr: '', status: 0,
  });
  const json = run(dir, ['brief', '--date', '2026-12-12', '--json']);
  const summary = JSON.parse(json.stdout);
  expect([summary.date, summary.today.map((entry: { id: string }) => entry.id), summary.open, json.status])
    .toEqual(['2026-12-12', [testPlan], { task: 1, commitment: 2 }, 0]);
});

test('queries: none found exits 1; an unknown note, a bad option or value exits 2', () => {
  const dir = home();
  expect(run(dir, ['timeline', '--person', 'Riya Patel'])).toEqual({ stdout: '', stderr: 'sb timeline: nothing found\n', status: 1 });
  expect(run(dir, ['open', '--kind', 'task', '--person', 'Sam Lee', '--json'])).toEqual({ stdout: '[]\n', stderr: '', status: 1 });
  expect(run(dir, ['related', 'billing'])).toEqual({ stdout: '', stderr: 'sb related: no note or record is named billing\n', status: 2 });
  for (const args of [['related'], ['related', 'Sam Lee', '--depth', '10'], ['timeline', '--kind', 'note'],
    ['timeline', '--since', '2026-13-01'], ['open', '--kind', 'decision'], ['open', '--limit', '0'], ['brief', '--date', 'today'],
    ['brief', 'x']]) {
    expect(run(dir, args).status).toBe(2);
  }
});

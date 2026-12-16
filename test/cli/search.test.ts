import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { withSchema } from '../core/shipped.ts';

const cvault = fileURLToPath(new URL('../../src/cli/cvault.ts', import.meta.url));
const golden = fileURLToPath(new URL('../golden/second-brain/ask/vault', import.meta.url));

// A scratch HOME per test that holds a copy of the golden ask vault and a config folder naming it: no test reaches the
// real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-search-'));
  scratch.push(dir);
  cpSync(golden, join(dir, 'vault'), { recursive: true });
  withSchema(join(dir, 'vault'));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  return dir;
}

function run(dir: string, args: string[]) {
  const env = { PATH: process.env.PATH, HOME: dir, CVAULT_HOME: join(dir, 'config') };
  return spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
}

test('search json: each hit holds note, line and id, after a sync of the index', () => {
  const dir = home();
  const json = run(dir, ['search', 'Sam Lee', '--kind', 'commitment', '--state', 'open', '--json']);
  expect([JSON.parse(json.stdout), json.stderr, json.status]).toEqual([[
    {
      id: 'h:74162b4b0b8bf621f230e1a4f264c56cfb780075', kind: 'commitment', note: 'projects/web-shop.md', line: 18,
      heading: 'Commitments', text: 'Share the vendor review notes [owe:: [[Sam Lee]]]', state: 'open', occurred_on: null,
    },
    {
      id: 'h:845df6ae0f1e24d9f867695e60cc77e0f8d368fa', kind: 'commitment', note: 'projects/web-shop.md', line: 16,
      heading: 'Commitments', text: 'Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12]', state: 'open',
      occurred_on: '2026-12-12',
    },
  ], '', 0]);
  // A line added to the vault is found by the next search, as the command syncs the index first; without a date it
  // fails a date bound.
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), '# Shop\n\n## Tasks\n\n- [ ] Call Sam Lee back (source: chat) ^t1a2b3\n');
  const dated = run(dir, ['search', 'call sam back', '--since', '2026-01-01']);
  expect([dated.stdout, dated.status]).toEqual(['', 1]);
  const added = run(dir, ['search', 'call sam back']);
  expect([added.stdout, added.stderr, added.status]).toEqual(['projects/shop.md:5 t1a2b3 Call Sam Lee back\n', '', 0]);
});

test('search: no hit exits 1; a bad kind, date or limit exits 2', () => {
  const dir = home();
  expect(run(dir, ['search', 'budget', '--json'])).toMatchObject({ stdout: '[]\n', status: 1 });
  expect(run(dir, ['search', 'budget'])).toMatchObject({ stdout: '', stderr: 'cvault search: no record matches\n', status: 1 });
  for (const args of [['--kind', 'note'], ['--since', '2026-13-01'], ['--limit', '0'], ['--until']]) {
    expect(run(dir, ['search', 'paylane', ...args]).status).toBe(2);
  }
  expect(run(dir, ['search', '"*"'])).toMatchObject({ stderr: 'cvault search: the query holds no word to search for\n', status: 2 });
});

test('search rejects an unknown state with usage and accepts task, decision and claim states', () => {
  const dir = home();
  const typo = run(dir, ['search', 'paylane', '--state', 'opne']);
  expect(typo).toMatchObject({ stdout: '', status: 2 });
  expect(typo.stderr).toMatch(/^usage: cvault search /);
  const states = run(dir, ['search', 'paylane', '--state', 'done', '--state', 'accepted', '--state', 'hypothesis', '--json']);
  expect([states.status, states.stderr]).toEqual([0, '']);
  expect(JSON.parse(states.stdout).map(({ id }: { id: string }) => id))
    .toEqual(['h:ab29097faf34e6fd9627ce6b9b09925c3fe1cec3']);
});

test('get search id: finds Obsidian block ids and provisional ids, including a copied block', () => {
  const dir = home();
  const tasks = join(dir, 'vault', 'projects');
  writeFileSync(join(tasks, 'lookup.md'), '## Tasks\n\n- [ ] Collect the invoice ^task-1\n' +
    '- [ ] Collect a signature ^Weekly\n- [ ] Collect the parcel ^--json\n');
  writeFileSync(join(tasks, 'z-copy.md'), '## Tasks\n\n- [ ] Collect the receipt ^task-1\n');
  const result = run(dir, ['search', 'collect', '--json']);
  expect(result.status).toBe(0);
  const hits = JSON.parse(result.stdout) as { id: string }[];
  expect(hits.map(({ id }) => id)).toEqual([
    'task-1', 'Weekly', '--json', 'h:d8b6dcc78dda04d38d150646555e575789719d7c',
  ]);
  expect(hits.map(({ id }) => {
    const got = run(dir, ['get', '--', id]);
    return [got.status, got.stdout, got.stderr];
  })).toEqual([
    [0, 'projects/lookup.md:3 - [ ] Collect the invoice ^task-1\n', ''],
    [0, 'projects/lookup.md:4 - [ ] Collect a signature ^Weekly\n', ''],
    [0, 'projects/lookup.md:5 - [ ] Collect the parcel ^--json\n', ''],
    [0, 'projects/z-copy.md:3 - [ ] Collect the receipt ^task-1\n', ''],
  ]);
});

test('search notes: --notes finds note bodies by bm25 with a snippet, as text or JSON, and takes no record filter', () => {
  const dir = home();
  mkdirSync(join(dir, 'vault', 'research'), { recursive: true });
  writeFileSync(join(dir, 'vault', 'research', 'tides.md'), '---\nsource: zebrafish\n---\n# Tides\n\nThe moon pulls the tides twice a day.\n');
  writeFileSync(join(dir, 'vault', 'research', 'moon.md'), '# Moon\n\nThe moon, the moon and the moon again: its tides.\n');
  const text = run(dir, ['search', 'moon tides', '--notes']);
  expect([text.stdout, text.stderr, text.status]).toEqual([
    'research/moon.md # Moon The moon, the moon and the moon again: its tides.\nresearch/tides.md # Tides The moon pulls the tides twice a day.\n', '', 0,
  ]);
  const json = run(dir, ['search', 'tides', '--notes', '--limit', '1', '--json']);
  expect([JSON.parse(json.stdout), json.stderr, json.status]).toEqual([[{ path: 'research/tides.md', snippet: '# Tides The moon pulls the tides twice a day.' }], '', 0]);
  // Front matter is no body: its words find nothing.
  const none = run(dir, ['search', 'zebrafish', '--notes']);
  expect([none.stdout, none.stderr, none.status]).toEqual(['', 'cvault search: no note matches\n', 1]);
  const filtered = run(dir, ['search', 'moon', '--notes', '--kind', 'task']);
  expect([filtered.status, filtered.stderr.split('\n').at(-2)]).toEqual([2, '--notes takes no --kind, --state, --since or --until']);
  expect(run(dir, ['search', 'moon', '--notes', '--since', '2026-01-01']).status).toBe(2);
});

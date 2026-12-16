import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { withSchema } from '../../core/test/shipped.ts';
import { openItems, rebuild, sync } from '../src/index.ts';
import { reading } from '../src/query.ts';

const golden = fileURLToPath(new URL('../../../test/golden/second-brain/ask/vault', import.meta.url));

// One scratch config folder holds the index of a scratch copy of the golden ask vault with the plugin's schema.json: no
// test reaches the real config or vault.
let home: string;
let ask: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'index-query-'));
  ask = mkdtempSync(join(tmpdir(), 'index-query-vault-'));
  cpSync(golden, ask, { recursive: true });
  withSchema(ask);
  rebuild(ask, home);
});
afterAll(() => [home, ask].forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// The open records of the golden ask vault, by their provisional ids: projects/web-shop.md.
const owedTestPlan = 'h:845df6ae0f1e24d9f867695e60cc77e0f8d368fa'; // line 16, open, due 2026-12-12
const owedNotes = 'h:74162b4b0b8bf621f230e1a4f264c56cfb780075'; // line 18, open, no date
const taskRefund = 'h:fa0016281309dc5663a7fc3d74434b9e9a328e06'; // line 29, open, no date

const ids = (list: { id: string }[]) => list.map((entry) => entry.id);

test('open items: open tasks and commitments by due date, the undated ones last', () => {
  const open = openItems(home);
  expect(ids(open)).toEqual([owedTestPlan, owedNotes, taskRefund]);
  expect(open[0]).toEqual({
    id: owedTestPlan, kind: 'commitment', note: 'projects/web-shop.md', line: 16, heading: 'Commitments',
    text: 'Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12]', state: 'open', occurred_on: '2026-12-12',
    due: '2026-12-12', completed_on: null,
  });
  expect(ids(openItems(home, { kinds: ['task'] }))).toEqual([taskRefund]);
  expect(ids(openItems(home, { person: 'Sam Lee', limit: 1 }))).toEqual([owedTestPlan]);
});

test('reading: each read of a query sees the index as the query began, though a sync commits in between', () => {
  const vault = mkdtempSync(join(tmpdir(), 'index-query-vault-'));
  withSchema(vault);
  const config = mkdtempSync(join(tmpdir(), 'index-query-'));
  const task = (due: string) => writeFileSync(join(vault, 'projects', 'a.md'),
    ['# A', '', '## Tasks', '', `- [ ] Ship it [due:: ${due}] (source: chat) ^t1`, ''].join('\n'));
  try {
    mkdirSync(join(vault, 'projects'));
    task('2026-12-05');
    rebuild(vault, config);
    const dues = reading(config, (db) => {
      const due = () => db.prepare("SELECT due FROM items WHERE id = 't1'").get()!.due;
      const before = due();
      task('2026-12-06');
      sync(vault, config);
      return [before, due()];
    });
    expect(dues).toEqual(['2026-12-05', '2026-12-05']);
    expect(openItems(config).map((entry) => [entry.id, entry.due])).toEqual([['t1', '2026-12-06']]);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

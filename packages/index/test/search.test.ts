import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { withSchema } from '../../core/test/shipped.ts';
import { type Filters, rebuild, search } from '../src/index.ts';

const golden = fileURLToPath(new URL('../../../test/golden/second-brain/ask/vault', import.meta.url));

// One scratch config folder holds the index of a scratch copy of the golden ask vault with the plugin's schema.json: no
// test reaches the real config or vault.
let home: string;
let ask: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'index-search-'));
  ask = mkdtempSync(join(tmpdir(), 'index-search-vault-'));
  cpSync(golden, ask, { recursive: true });
  withSchema(ask);
  rebuild(ask, home);
});
afterAll(() => [home, ask].forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const ids = (query: string, filters?: Filters) => search(home, query, filters).map((hit) => hit.id);

// The records of the golden ask vault, by their provisional ids: projects/web-shop.md unless named.
const decisionPaylane = 'h:0bf454a6a4001f696e0aa888aecd14580d8a137a'; // line 7
const decisionLeipzig = 'h:f99119b186d463444b768848e2d6ffbf05a3fe66'; // line 8
const owedTestPlan = 'h:845df6ae0f1e24d9f867695e60cc77e0f8d368fa'; // line 16, open, due 2026-12-12
const owedVisit = 'h:71aecb9548670a3857f46f34d0463da2fae96a85'; // line 17, done 2026-12-02
const owedNotes = 'h:74162b4b0b8bf621f230e1a4f264c56cfb780075'; // line 18, open, no date
const logSandbox = 'h:abdc580c3ec2fe3b7b0df8b985d68fd43c1bda89'; // line 23
const logRefunds = 'h:60847cfb6e83ef7ff89ecb3485e253239b08ce3c'; // line 24
const logNext = 'h:7543f378a20fec4d076c2d36405e9feee641f822'; // line 25, 2026-12-05
const taskRefund = 'h:fa0016281309dc5663a7fc3d74434b9e9a328e06'; // line 29
const taskSandbox = 'h:ab29097faf34e6fd9627ce6b9b09925c3fe1cec3'; // line 30
const winSandbox = 'h:e686381e798041ac077d627412860dfa9973fd70'; // daily/2026-12-05.md line 5

test.each([
  ['paylane', [logSandbox, taskSandbox, winSandbox, decisionPaylane]],
  ['Sam Lee', [owedNotes, owedVisit, owedTestPlan, decisionPaylane, logNext]],
  // A word matches whole: "refund" finds no "refunds".
  ['refund 422', [taskRefund]],
  ['LEIPZIG', [decisionLeipzig]],
  ['warehouse', [decisionLeipzig, owedVisit]],
  ['vendor review', [owedNotes, decisionPaylane]],
  // A list line under a heading that holds no records is no record.
  ['budget', []],
  ['sandbox', [logSandbox, taskSandbox, logRefunds, winSandbox]],
  // FTS5 syntax matches as words: the quote, OR, - and * are no operators.
  ['"test" OR plan -x*', []],
  ['card payments', [logRefunds, winSandbox, decisionPaylane]],
])('ten queries on golden ask: %s', (query, expected) => {
  expect(ids(query)).toEqual(expected);
});

test('search filters: kind, state and dates narrow the hits of a query', () => {
  expect(ids('Sam Lee', { kinds: ['commitment'] })).toEqual([owedNotes, owedVisit, owedTestPlan]);
  expect(ids('Sam Lee', { kinds: ['commitment'], states: ['open'] })).toEqual([owedNotes, owedTestPlan]);
  expect(ids('Sam Lee', { kinds: ['decision', 'log'] })).toEqual([decisionPaylane, logNext]);
  expect(ids('Sam Lee', { states: ['done'] })).toEqual([owedVisit]);
  // A record without a date fails a date bound; both bounds are inclusive.
  expect(ids('Sam Lee', { since: '2026-12-02' })).toEqual([owedVisit, owedTestPlan, logNext]);
  expect(ids('Sam Lee', { since: '2026-12-02', until: '2026-12-05' })).toEqual([owedVisit, logNext]);
  expect(ids('Sam Lee', { limit: 2 })).toEqual([owedNotes, owedVisit]);
});

test('search bounds accept unpadded due and completion dates and compare the calendar days', () => {
  const vault = mkdtempSync(join(tmpdir(), 'index-search-vault-'));
  withSchema(vault);
  const config = mkdtempSync(join(tmpdir(), 'index-search-'));
  try {
    writeFileSync(join(vault, 'tasks.md'), '## Tasks\n\n' +
      '- [ ] Order boxes [due:: 2026-9-1] ^september\n' +
      '- [x] Order boxes [completion:: 2026-10-2] ^october\n' +
      '- [ ] Order boxes [due:: 2026-11-1] ^november\n' +
      '- [ ] Order boxes [due:: 2026-9-31] ^invalid\n\n' +
      '## Log\n\n-  2026-09-10 Order boxes ^delivery\n');
    rebuild(vault, config);
    const hits = search(config, 'order boxes', { since: '2026-09-01', until: '2026-10-02' });
    expect(Object.fromEntries(hits.map(({ id, occurred_on }) => [id, occurred_on]))).toEqual({
      september: '2026-09-01', october: '2026-10-02', delivery: '2026-09-10',
    });
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('a hit cites its note, line and id', () => {
  expect(search(home, 'leipzig')).toEqual([{
    id: decisionLeipzig, kind: 'decision', note: 'projects/web-shop.md', line: 8, heading: 'Decisions',
    text: '2026-11-27: Orders ship from the Leipzig warehouse.', state: null, occurred_on: '2026-11-27',
  }]);
});

test('a word with a decomposed diacritic finds the composed one, and without it too', () => {
  const vault = mkdtempSync(join(tmpdir(), 'index-search-vault-'));
  withSchema(vault);
  const config = mkdtempSync(join(tmpdir(), 'index-search-'));
  try {
    mkdirSync(join(vault, 'projects'));
    writeFileSync(join(vault, 'projects', 'a.md'), '# A\n\n## Tasks\n\n- [ ] Call Müller back (source: chat) ^t1\n');
    rebuild(vault, config);
    expect(['Müller', 'Müller', 'muller'].map((query) => search(config, query).map((hit) => hit.id)))
      .toEqual([['t1'], ['t1'], ['t1']]);
  } finally {
    rmSync(vault, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  }
});

test('a query without a word is refused', () => {
  expect(() => search(home, ' "* - ')).toThrow('the query holds no word to search for');
});

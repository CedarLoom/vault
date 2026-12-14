import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vitest';
import { evidence, rebuild, sync } from '../src/index.ts';

// A scratch vault and config folder per test: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A vault of `notes` by path, indexed in its own config folder.
function build(notes: Record<string, string>) {
  const vault = mkdtempSync(join(tmpdir(), 'index-evidence-vault-'));
  const home = mkdtempSync(join(tmpdir(), 'index-evidence-'));
  scratch.push(vault, home);
  for (const [path, text] of Object.entries(notes)) {
    mkdirSync(join(vault, path, '..'), { recursive: true });
    writeFileSync(join(vault, path), text);
  }
  rebuild(vault, home);
  return { vault, home };
}

const indexed = (notes: Record<string, string>) => build(notes).home;

const win = (day: string, line: string) => `# ${day}\n\n## Wins\n\n- ${day} ${line}\n`;

// The golden track-record case `next` as `sb import track-record` writes it into a vault: criteria.md into
// `## Review criteria` of goals.md, each win of wins/ as an achievement line in the daily note of its date.
const next = {
  'goals.md': `# Goals

## Review criteria

### Levels
Current: Engineer II
Target: Senior Engineer

### Scale
- Below
- Meets
- Exceeds

### Review dates
- 2026-06-15: mid-year review

### Criteria
- Technical impact: at Engineer II: ships features in a known area with guidance; at Senior Engineer: leads changes that improve a system for several teams (source: Engineering ladder, Impact)
- Collaboration: at Engineer II: reviews code and helps teammates when asked; at Senior Engineer: mentors engineers and unblocks other teams (source: Engineering ladder, Collaboration)
- Communication: at Engineer II: writes clear updates for the team; at Senior Engineer: writes designs that guide decisions beyond the team (source: Engineering ladder, Communication)

### Sources
- Engineering ladder: pasted, read 2026-07-01
`,
  'daily/2026-05-20.md': win('2026-05-20', 'Wrote the API style guide [type:: win] [kind:: docs] [effect:: four teams ' +
    'adopted the guide for their new endpoints] [part:: drafted the guide and ran two review sessions] [seen:: my ' +
    'manager] [criterion:: Communication] (source: track-record import wins/2026-05.md) ^a1'),
  'daily/2026-08-12.md': win('2026-08-12', 'Cut the CI build time [type:: win] [kind:: delivery] [effect:: cut the CI ' +
    'build time from 22 to 9 minutes] [part:: split the test suite and added caching] [seen:: my manager] [criterion:: ' +
    'Technical impact] (source: track-record import wins/2026-08.md) ^a2'),
  'daily/2026-09-18.md': win('2026-09-18', 'Mentored a new hire [type:: win] [kind:: collaboration] [part:: paired ' +
    'with the new hire twice a week for a month] [seen:: my manager] [criterion:: Collaboration] (source: track-record ' +
    'import wins/2026-09.md) ^a3'),
  'daily/2026-10-02.md': win('2026-10-02', 'Moved payment retries to a queue [type:: win] [kind:: delivery] [effect:: ' +
    'failed payment retries dropped from about 400 to 30 a week] [part:: designed the queue and wrote the migration] ' +
    '[seen:: the director of engineering] [criterion:: Technical impact] (source: track-record import ' +
    'wins/2026-10.md) ^a4'),
};

test('evidence report: the vault version of the next seed gives wins, effects, last date and gap per criterion', () => {
  expect(evidence(indexed(next))).toEqual([
    { criterion: 'Technical impact', wins: 2, with_effect: 2, last: '2026-10-02', gap: null },
    { criterion: 'Collaboration', wins: 1, with_effect: 0, last: '2026-09-18', gap: 'thin' },
    { criterion: 'Communication', wins: 1, with_effect: 1, last: '2026-05-20', gap: null },
  ]);
});

test('evidence period: since and until bound the wins counted, inclusive', () => {
  const home = indexed(next);
  expect(evidence(home, { since: '2026-06-15' })).toEqual([
    { criterion: 'Technical impact', wins: 2, with_effect: 2, last: '2026-10-02', gap: null },
    { criterion: 'Collaboration', wins: 1, with_effect: 0, last: '2026-09-18', gap: 'thin' },
    { criterion: 'Communication', wins: 0, with_effect: 0, last: null, gap: 'missing' },
  ]);
  expect(evidence(home, { since: '2026-08-12', until: '2026-09-18' })).toEqual([
    { criterion: 'Technical impact', wins: 1, with_effect: 1, last: '2026-08-12', gap: null },
    { criterion: 'Collaboration', wins: 1, with_effect: 0, last: '2026-09-18', gap: 'thin' },
    { criterion: 'Communication', wins: 0, with_effect: 0, last: null, gap: 'missing' },
  ]);
});

test('evidence criteria: a win names a criterion in any case or as a link; one that goals.md lacks gets a row after its criteria', () => {
  const home = indexed({
    'goals.md': '# Goals\n\n## Review criteria\n\n### Criteria\n- Delivery: ships on time\n',
    'daily/2026-11-02.md': win('2026-11-02', 'Shipped the export [kind:: delivery] [effect:: two days early] ' +
      '[criterion:: delivery] [criterion:: Mentoring] (source: chat) ^a5'),
    // A field given twice holds a list.
    'daily/2026-11-03.md': win('2026-11-03', 'Cut the release time [kind:: delivery] [effect:: one day] [effect:: no ' +
      'rollbacks] [criterion:: [[Delivery|shipping]]] (source: chat) ^a6'),
  });
  expect(evidence(home)).toEqual([
    { criterion: 'Delivery', wins: 2, with_effect: 2, last: '2026-11-03', gap: null },
    { criterion: 'Mentoring', wins: 1, with_effect: 1, last: '2026-11-02', gap: null },
  ]);
});

test('evidence index of schema 1: the next sync fills the index again, with the criteria of goals.md', () => {
  const { vault, home } = build(next);
  // An index as schema 1 left it: no criteria rows.
  const db = new DatabaseSync(join(home, 'index.sqlite'));
  db.exec("DELETE FROM criteria; UPDATE meta SET value = '1' WHERE key = 'schema_version'");
  db.close();
  sync(vault, home);
  expect(evidence(home).map((row) => row.criterion)).toEqual(['Technical impact', 'Collaboration', 'Communication']);
});

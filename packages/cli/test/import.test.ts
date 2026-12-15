import { spawnSync } from 'node:child_process';
import {
  chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const golden = fileURLToPath(new URL('../../../test/golden/track-record/', import.meta.url));

// A scratch HOME per test that holds the config folder, the vault and the track-record folder: no test reaches the
// real config, vault or track-record folder.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => {
  chmodSync(dir, 0o755);
  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    chmodSync(join(dir, path), statSync(join(dir, path)).isDirectory() ? 0o755 : 0o644);
  }
  rmSync(dir, { recursive: true, force: true });
}));

// A HOME with the wins of the golden case `seed` at ~/track-record/wins, an empty vault holding the daily notes of
// `days`, and a config folder naming the vault.
function home(seed: string, days: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'sb-import-'));
  scratch.push(dir);
  cpSync(join(golden, seed, 'track-record', 'wins'), join(dir, 'track-record', 'wins'), { recursive: true });
  mkdirSync(join(dir, 'vault', 'daily'), { recursive: true });
  for (const day of days) writeFileSync(join(dir, 'vault', 'daily', `${day}.md`), `# ${day}\n`);
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  return dir;
}

function run(dir: string, args: string[] = []) {
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  return spawnSync(process.execPath, [sb, 'import', 'track-record', ...args], { env, encoding: 'utf8' });
}

// Every file and folder below `dir`, hidden ones too, with each file's bytes and modification time.
const tree = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort().map((path) => {
  const stat = statSync(join(dir, path));
  return stat.isDirectory() ? [path] : [path, readFileSync(join(dir, path)).toString('base64'), stat.mtimeMs];
});

const note = (dir: string, day: string) =>
  readFileSync(join(dir, 'vault', 'daily', `${day}.md`), 'utf8').replace(/ \^a[0-9a-z]{6}$/gm, ' ^id');

// The wins of the golden case seed, in its month files' order, as achievement lines without their block ids.
const days = ['2026-03-10', '2026-08-12', '2026-10-02', '2026-10-21'];
const lines = [
  '- 2026-03-10 Added the checkout error page [type:: win] [kind:: delivery] [effect:: abandoned checkouts after a ' +
    'payment error fell from 9 to 6 percent] [part:: built the page and the retry button] [seen:: my manager] ' +
    '[criterion:: Technical impact] (source: track-record import wins/2026-03.md)',
  '- 2026-08-12 Took over the CI pipeline for the payments teams [type:: win] [kind:: delivery] [effect:: cut the CI ' +
    'build time from 22 to 9 minutes] [part:: split the test suite and added caching] [seen:: my manager] ' +
    '[criterion:: Technical impact] (source: track-record import wins/2026-08.md)',
  '- 2026-10-02 Moved payment retries to a queue [type:: win] [kind:: delivery] [effect:: failed payment retries ' +
    'dropped from about 400 to 30 a week] [part:: designed the queue and wrote the migration] [seen:: the director of ' +
    'engineering] [criterion:: Technical impact] (source: track-record import wins/2026-10.md)',
  '- 2026-10-21 Onboarded two new hires [type:: win] [kind:: collaboration] [part:: paired with both in their first ' +
    'week] [seen:: my manager] [criterion:: Collaboration] (source: track-record import wins/2026-10.md)',
];
const entries = ['wins/2026-03.md:1', 'wins/2026-08.md:1', 'wins/2026-10.md:1', 'wins/2026-10.md:10'];

test('import wins: the three month files of the golden case seed import as hardcoded lines', () => {
  const dir = home('case', days);
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout.replace(/ \^a[0-9a-z]{6}$/gm, ' ^id')).toBe([
    ...entries.map((at, i) => `${at} imported into daily/${days[i]}.md:5 ^id`), 'imported 4, in the vault 0, not imported 0', '',
  ].join('\n'));
  days.forEach((day, i) => expect(note(dir, day)).toBe(`# ${day}\n\n## Wins\n\n${lines[i]} ^id\n`));
  const audit = readFileSync(join(dir, 'config', 'audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(audit.map(({ client, op, commit, uncommitted }) => ({ client, op, commit, uncommitted }))).toEqual(
    days.map(() => ({ client: 'track-record-import', op: 'append', commit: null, uncommitted: 'no-repository' })),
  );
});

test('import dry run: under a read-only home it lists the lines and writes nothing', () => {
  const dir = home('case', days);
  const before = tree(dir);
  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    chmodSync(join(dir, path), statSync(join(dir, path)).isDirectory() ? 0o555 : 0o444);
  }
  chmodSync(dir, 0o555);
  const result = run(dir, ['--dry-run']);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout).toBe([
    ...entries.map((at, i) => `${at} would import into daily/${days[i]}.md: ${lines[i]}`),
    'would import 4, in the vault 0, not imported 0', '',
  ].join('\n'));
  expect(tree(dir)).toEqual(before);
});

test('import twice: a second run imports 0 and changes nothing', () => {
  const dir = home('case', days);
  expect(run(dir).status).toBe(0);
  const before = tree(dir);
  const again = run(dir);
  expect([again.stderr, again.status]).toEqual(['', 0]);
  expect(again.stdout).toBe([
    ...entries.map((at, i) => `${at} in the vault at daily/${days[i]}.md:5`), 'imported 0, in the vault 4, not imported 0', '',
  ].join('\n'));
  expect(tree(dir)).toEqual(before);
});

test('source untouched: the track-record folder is byte-identical after import', () => {
  const dir = home('case', days);
  // Another folder than ~/track-record, by --home: the import reads the folder it names.
  const source = join(dir, 'elsewhere');
  cpSync(join(dir, 'track-record'), source, { recursive: true });
  rmSync(join(dir, 'track-record'), { recursive: true });
  const before = tree(source);
  const result = run(dir, ['--home', source]);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout).toContain('imported 4, in the vault 0, not imported 0');
  expect(tree(source)).toEqual(before);
});

test('import skips wins the vault holds and reports praise and a missing note', () => {
  // The log-vault seed: projects/platform.md holds both of its wins. Its vault replaces the empty one.
  const dir = home('log-vault');
  rmSync(join(dir, 'vault'), { recursive: true });
  cpSync(join(golden, 'log-vault', 'vault'), join(dir, 'vault'), { recursive: true });
  cpSync(join(golden, 'brag', 'track-record', 'wins', '2026-07.md'), join(dir, 'track-record', 'wins', '2026-07.md'));
  const before = tree(join(dir, 'vault'));
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 1]);
  expect(result.stdout).toBe([
    'wins/2026-07.md:1 not imported: the vault has no note daily/2026-07-08.md',
    'wins/2026-07.md:10 not imported: Type praise: the import writes win lines only',
    'wins/2026-11.md:1 in the vault at projects/platform.md:5',
    'wins/2026-11.md:8 in the vault at projects/platform.md:6',
    'imported 0, in the vault 2, not imported 2', '',
  ].join('\n'));
  expect(tree(join(dir, 'vault'))).toEqual(before);
});

// The goals.md of the golden daily vault, with an empty `## Review criteria` at its end.
const goals = readFileSync(fileURLToPath(new URL('../../../test/golden/second-brain/daily/vault/goals.md', import.meta.url)), 'utf8');
const criteria = join(golden, 'case', 'track-record', 'criteria.md');
// The derived documents of a track-record folder, by path, with their text and mode.
const documents: [string, string, number][] = [
  ['digests/2026-10.md', '# Update for October 2026\n\n- Moved payment retries to a queue (Technical impact, 2026-10-02)\n', 0o644],
  ['case/2026-10.md', '# Promotion case, review 2026-10\n\n## Technical impact\n', 0o600],
  ['case/2026-10-prep.md', '# Prep: Senior Engineer, review 2026-10\n\n## Gaps\n', 0o644],
  ['brag/2026-01-01..2026-06-30.md', '# Brag document 2026-01-01..2026-06-30\n\n## Delivery\n', 0o644],
];

// A HOME whose track-record folder holds no wins, for a test of the other parts.
function bare() {
  const dir = home('case');
  rmSync(join(dir, 'track-record', 'wins'), { recursive: true });
  return dir;
}

// Adds every other part of a track-record folder to the HOME: criteria.md, the derived documents, the nudge flag, and
// a goals.md in the vault.
function parts(dir: string) {
  cpSync(criteria, join(dir, 'track-record', 'criteria.md'));
  for (const [path, text, mode] of documents) {
    mkdirSync(join(dir, 'track-record', path, '..'), { recursive: true });
    writeFileSync(join(dir, 'track-record', path), text);
    chmodSync(join(dir, 'track-record', path), mode);
  }
  writeFileSync(join(dir, 'track-record', 'no-review-nudge'), '');
  writeFileSync(join(dir, 'vault', 'goals.md'), goals);
}

const filledGoals = `${goals}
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
`;
const criteriaLines = (verb: string) => [
  `criteria.md level Current ${verb} goals.md:14`, `criteria.md level Target ${verb} goals.md:15`,
  `criteria.md scale ${verb} goals.md:18`, `criteria.md review date 2026-06-15 ${verb} goals.md:23`,
  `criteria.md criterion Technical impact ${verb} goals.md:26`, `criteria.md criterion Collaboration ${verb} goals.md:27`,
  `criteria.md criterion Communication ${verb} goals.md:28`, `criteria.md source Engineering ladder ${verb} goals.md:31`,
];

test('import criteria sections: criteria.md fills the empty Review criteria of goals.md as hardcoded sections', () => {
  const dir = bare();
  cpSync(criteria, join(dir, 'track-record', 'criteria.md'));
  writeFileSync(join(dir, 'vault', 'goals.md'), goals);
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout).toBe([...criteriaLines('imported into'), 'imported 8, in the vault 0, not imported 0', ''].join('\n'));
  expect(readFileSync(join(dir, 'vault', 'goals.md'), 'utf8')).toBe(filledGoals);
  const audit = readFileSync(join(dir, 'config', 'audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  expect(audit.map(({ client, op, commit, uncommitted }) => ({ client, op, commit, uncommitted }))).toEqual([
    { client: 'track-record-import', op: 'fill', commit: null, uncommitted: 'no-repository' },
  ]);
});

test('import criteria conflict: criteria the employer skill wrote are listed and goals.md stays unmerged', () => {
  const dir = bare();
  cpSync(criteria, join(dir, 'track-record', 'criteria.md'));
  const employer = `# Goals

## Review criteria

### Levels
Current: Engineer II
Target: Staff Engineer

### Scale
- Below
- Meets
- Exceeds

### Review dates
2026-06-15

### Criteria
- Technical impact: at Engineer II: ships features in a known area with guidance; at Senior Engineer: leads changes that improve a system for several teams (source: Engineering ladder, Impact)
- Collaboration: at Engineer II: reviews code; at Staff Engineer: leads reviews across teams (source: Engineering ladder, Collaboration)
`;
  writeFileSync(join(dir, 'vault', 'goals.md'), employer);
  const before = tree(join(dir, 'vault'));
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 1]);
  expect(result.stdout).toBe([
    'criteria.md level Current in the vault at goals.md:6',
    'criteria.md level Target not imported: conflicts with goals.md:7',
    'criteria.md scale in the vault at goals.md:10',
    'criteria.md review date 2026-06-15 not imported: conflicts with goals.md:15',
    'criteria.md criterion Technical impact in the vault at goals.md:18',
    'criteria.md criterion Collaboration not imported: conflicts with goals.md:19',
    'criteria.md criterion Communication not imported: goals.md already holds review criteria',
    'criteria.md source Engineering ladder not imported: goals.md already holds review criteria',
    'imported 0, in the vault 3, not imported 5', '',
  ].join('\n'));
  expect(tree(join(dir, 'vault'))).toEqual(before);
  expect(readFileSync(join(dir, 'vault', 'goals.md'), 'utf8')).toBe(employer);
});

test('import derived: digests, cases and brag files become career/ notes with derived_from, 0600 kept or set for prep', () => {
  const dir = bare();
  for (const [path, text, mode] of documents) {
    mkdirSync(join(dir, 'track-record', path, '..'), { recursive: true });
    writeFileSync(join(dir, 'track-record', path), text);
    chmodSync(join(dir, 'track-record', path), mode);
  }
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout).toBe([
    'digests/2026-10.md imported into career/digests/2026-10.md',
    'case/2026-10-prep.md imported into career/cases/2026-10-prep.md (mode 0600)',
    'case/2026-10.md imported into career/cases/2026-10.md (mode 0600)',
    'brag/2026-01-01..2026-06-30.md imported into career/brag/2026-01-01..2026-06-30.md',
    'imported 4, in the vault 0, not imported 0', '',
  ].join('\n'));
  const note = (path: string) => join(dir, 'vault', 'career', path);
  expect(readFileSync(note('digests/2026-10.md'), 'utf8')).toBe(
    '---\nderived_from: track-record import\n---\n# Update for October 2026\n\n- Moved payment retries to a queue (Technical impact, 2026-10-02)\n');
  expect(readFileSync(note('cases/2026-10.md'), 'utf8')).toBe('---\nderived_from: track-record import\n---\n# Promotion case, review 2026-10\n\n## Technical impact\n');
  expect(readFileSync(note('cases/2026-10-prep.md'), 'utf8')).toBe('---\nderived_from: track-record import\n---\n# Prep: Senior Engineer, review 2026-10\n\n## Gaps\n');
  expect(readFileSync(note('brag/2026-01-01..2026-06-30.md'), 'utf8')).toBe('---\nderived_from: track-record import\n---\n# Brag document 2026-01-01..2026-06-30\n\n## Delivery\n');
  expect(['digests/2026-10.md', 'cases/2026-10.md', 'cases/2026-10-prep.md', 'brag/2026-01-01..2026-06-30.md']
    .map((path) => statSync(note(path)).mode & 0o777)).toEqual([0o644, 0o600, 0o600, 0o644]);
});

test('import derived: a career note with other text, a linked source and a source with front matter stay out', () => {
  const dir = bare();
  mkdirSync(join(dir, 'track-record', 'digests'), { recursive: true });
  writeFileSync(join(dir, 'track-record', 'digests', '2026-09.md'), '# September\n');
  writeFileSync(join(dir, 'track-record', 'digests', '2026-10.md'), '---\ntitle: October\n---\n# October\n');
  symlinkSync(join(dir, 'config', 'config.json'), join(dir, 'track-record', 'digests', '2026-11.md'));
  mkdirSync(join(dir, 'vault', 'career', 'digests'), { recursive: true });
  writeFileSync(join(dir, 'vault', 'career', 'digests', '2026-09.md'), 'my own\n');
  const before = tree(join(dir, 'vault'));
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 1]);
  expect(result.stdout).toBe([
    'digests/2026-09.md not imported: career/digests/2026-09.md exists with other text',
    'digests/2026-10.md not imported: career/digests/2026-10.md: its text starts with front matter of its own',
    'digests/2026-11.md not imported: a symbolic link, not a file',
    'imported 0, in the vault 0, not imported 3', '',
  ].join('\n'));
  expect(tree(join(dir, 'vault'))).toEqual(before);
});

test('import nudge flag: no-review-nudge sets reminders.review to false, after a backup of the config', () => {
  const dir = bare();
  writeFileSync(join(dir, 'track-record', 'no-review-nudge'), '');
  const config = join(dir, 'config', 'config.json');
  const old = `{"vault": ${JSON.stringify(join(dir, 'vault'))}, "offline": false}`;
  writeFileSync(config, old);
  chmodSync(config, 0o600);
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout).toBe('no-review-nudge set reminders.review to false in config.json\nimported 1, in the vault 0, not imported 0\n');
  expect(readFileSync(config, 'utf8')).toBe(`{\n  "vault": ${JSON.stringify(join(dir, 'vault'))},\n  "offline": false,\n  "reminders": {\n    "review": false\n  }\n}\n`);
  expect(readFileSync(`${config}.m5.bak`, 'utf8')).toBe(old);
  expect([statSync(config).mode & 0o777, statSync(`${config}.m5.bak`).mode & 0o777]).toEqual([0o600, 0o600]);
  const again = run(dir);
  expect([again.stderr, again.status, again.stdout]).toEqual(['', 0, 'no-review-nudge in the config at reminders.review\nimported 0, in the vault 1, not imported 0\n']);
});

test('import nudge flag: a symlinked config stays a symlink, and an existing backup refuses the change', () => {
  const dir = bare();
  writeFileSync(join(dir, 'track-record', 'no-review-nudge'), '');
  const real = join(dir, 'dotfiles', 'config.json');
  mkdirSync(join(dir, 'dotfiles'));
  writeFileSync(real, JSON.stringify({ vault: join(dir, 'vault') }));
  const config = join(dir, 'config', 'config.json');
  rmSync(config);
  symlinkSync(real, config);
  writeFileSync(`${config}.m5.bak`, 'earlier\n');
  const refused = run(dir);
  expect([refused.stderr, refused.status]).toEqual(['', 1]);
  expect(refused.stdout).toBe(`no-review-nudge not imported: ${config}.m5.bak exists: move it away first\nimported 0, in the vault 0, not imported 1\n`);
  expect(readFileSync(`${config}.m5.bak`, 'utf8')).toBe('earlier\n');
  rmSync(`${config}.m5.bak`);
  expect(run(dir).status).toBe(0);
  expect(lstatSync(config).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ vault: join(dir, 'vault'), reminders: { review: false } });
});

test('import twice, all parts: a second run imports nothing, changes nothing, and the source stays byte-identical', () => {
  const dir = home('case', days);
  parts(dir);
  const source = tree(join(dir, 'track-record'));
  const first = run(dir);
  expect([first.stderr, first.status]).toEqual(['', 0]);
  expect(first.stdout).toContain('imported 17, in the vault 0, not imported 0');
  const before = tree(dir);
  const again = run(dir);
  expect([again.stderr, again.status]).toEqual(['', 0]);
  expect(again.stdout).toBe([
    ...entries.map((at, i) => `${at} in the vault at daily/${days[i]}.md:5`),
    ...criteriaLines('in the vault at'),
    'digests/2026-10.md in the vault at career/digests/2026-10.md',
    'case/2026-10-prep.md in the vault at career/cases/2026-10-prep.md',
    'case/2026-10.md in the vault at career/cases/2026-10.md',
    'brag/2026-01-01..2026-06-30.md in the vault at career/brag/2026-01-01..2026-06-30.md',
    'no-review-nudge in the config at reminders.review',
    'imported 0, in the vault 17, not imported 0', '',
  ].join('\n'));
  expect(tree(dir)).toEqual(before);
  expect(tree(join(dir, 'track-record'))).toEqual(source);
});

test('import dry run, all parts: under a read-only home it lists every item and writes nothing', () => {
  const dir = home('case', days);
  parts(dir);
  const before = tree(dir);
  // Read-only, and a file only the user may read stays so.
  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const stat = statSync(join(dir, path));
    chmodSync(join(dir, path), stat.isDirectory() ? 0o555 : (stat.mode & 0o044) === 0o044 ? 0o444 : 0o400);
  }
  chmodSync(dir, 0o555);
  const result = run(dir, ['--dry-run']);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  expect(result.stdout).toBe([
    ...entries.map((at, i) => `${at} would import into daily/${days[i]}.md: ${lines[i]}`),
    ...criteriaLines('would import into'),
    'digests/2026-10.md would import into career/digests/2026-10.md',
    'case/2026-10-prep.md would import into career/cases/2026-10-prep.md (mode 0600)',
    'case/2026-10.md would import into career/cases/2026-10.md (mode 0600)',
    'brag/2026-01-01..2026-06-30.md would import into career/brag/2026-01-01..2026-06-30.md',
    'no-review-nudge would set reminders.review to false in config.json',
    'would import 17, in the vault 0, not imported 0', '',
  ].join('\n'));
  expect(tree(dir)).toEqual(before);
});

test('import criteria twice: a criterion with only its source and a source without a colon are in the vault on the second run', () => {
  const dir = bare();
  writeFileSync(join(dir, 'track-record', 'criteria.md'), [
    '# Review criteria', '', '## Criteria', '', '### Mentoring', '', 'Source section: Ladder, Leadership', '',
    '## Sources', '', '- Handbook', '', '## Last checked', '', '2026-07-01', '',
  ].join('\n'));
  writeFileSync(join(dir, 'vault', 'goals.md'), '# Goals\n\n## Review criteria\n');
  const first = run(dir);
  expect([first.stderr, first.status]).toEqual(['', 0]);
  expect(readFileSync(join(dir, 'vault', 'goals.md'), 'utf8')).toBe(
    '# Goals\n\n## Review criteria\n\n### Criteria\n- Mentoring (source: Ladder, Leadership)\n\n### Sources\n- Handbook, read 2026-07-01\n');
  const again = run(dir);
  expect([again.stderr, again.status]).toEqual(['', 0]);
  expect(again.stdout).toBe([
    'criteria.md criterion Mentoring in the vault at goals.md:6', 'criteria.md source Handbook in the vault at goals.md:9',
    'imported 0, in the vault 2, not imported 0', '',
  ].join('\n'));
});

test('import refuses invalid utf-8: a Latin-1 wins file is not imported and writes no U+FFFD', () => {
  const dir = home('case', days);
  rmSync(join(dir, 'track-record', 'wins', '2026-10.md'));
  writeFileSync(
    join(dir, 'track-record', 'wins', '2026-03.md'),
    Buffer.from('### 2026-03-10 Caf\xe9 launch\nKind: delivery\n', 'latin1'),
  );
  const result = run(dir);
  expect([result.stderr, result.status]).toEqual(['', 1]);
  expect(result.stdout.replace(/ \^a[0-9a-z]{6}$/gm, ' ^id')).toBe([
    'wins/2026-03.md not imported: not valid UTF-8',
    'wins/2026-08.md:1 imported into daily/2026-08-12.md:5 ^id',
    'imported 1, in the vault 0, not imported 1', '',
  ].join('\n'));
  expect(readFileSync(join(dir, 'vault', 'daily', '2026-03-10.md'), 'utf8')).toBe('# 2026-03-10\n');
  expect(note(dir, '2026-08-12')).toBe(`# 2026-08-12\n\n## Wins\n\n${lines[1]} ^id\n`);
});

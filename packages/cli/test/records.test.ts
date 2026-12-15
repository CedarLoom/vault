import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { whileLocked } from './held.ts';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));

// A scratch HOME per test that holds the config folder and the vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A HOME with a vault holding projects/shop.md and daily/2026-12-13.md, and a config folder naming the vault.
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-records-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'vault', 'projects'), { recursive: true });
  mkdirSync(join(dir, 'vault', 'daily'));
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), '# Shop\n');
  writeFileSync(join(dir, 'vault', 'daily', '2026-12-13.md'), '# 2026-12-13\n');
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  return dir;
}

const envOf = (dir: string) => ({ PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') });
function run(dir: string, args: string[]) {
  return spawnSync(process.execPath, [sb, ...args], { env: envOf(dir), encoding: 'utf8' });
}

const note = (dir: string, path: string) => readFileSync(join(dir, 'vault', path), 'utf8');
// A block id as the gateway writes it: the kind's prefix and a base36 number.
const ids = (text: string) => text.replace(/\^([tcdlam])[0-9a-z]+/g, '^$1id').replace(/"id":"([tcdlam])[0-9a-z]+"/g, '"id":"$1id"');

test('task add json: prints the line, note and block id, and the note holds the line', () => {
  const dir = home();
  const args = ['task', 'add', '--note', 'projects/shop.md', '--text', 'Send the invoice', '--due', '2026-12-20', '--source', 'chat'];
  const result = run(dir, [...args, '--json']);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  const printed = JSON.parse(result.stdout);
  expect({ ...printed, id: printed.id.replace(/^t[0-9a-z]+$/, 'tid') }).toEqual({
    note: 'projects/shop.md', id: 'tid', line: 5, text: `- [ ] Send the invoice [due:: 2026-12-20] (source: chat) ^${printed.id}`,
  });
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Tasks\n\n${printed.text}\n`);

  // The same task again is its twin: nothing is written.
  const again = run(dir, args);
  expect([again.stdout, again.stderr, again.status]).toEqual(['in the vault at projects/shop.md:5\n', '', 0]);
  // A line the core refuses, and a call without a required option.
  const refused = run(dir, ['task', 'add', '--note', 'projects/shop.md', '--text', 'Pay', '--due', 'friday', '--source', 'chat']);
  expect([refused.stdout, refused.stderr, refused.status]).toEqual(['', 'sb task add: a task fields: due: Invalid ISO date\n', 1]);
  expect(run(dir, ['task', 'add', '--note', 'projects/shop.md', '--text', 'Pay']).status).toBe(2);
  // An option of one value given twice would lose the first.
  expect(run(dir, ['task', 'add', '--note', 'projects/shop.md', '--text', 'Pay', '--text', 'Bill', '--source', 'chat']).status).toBe(2);
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Tasks\n\n${printed.text}\n`);
});

test('task add: a value that starts with a dash after its option, as in --text -1', () => {
  const dir = home();
  const result = run(dir, ['task', 'add', '--note', 'projects/shop.md', '--text', '-1 on the draft', '--source', 'chat']);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual(['added projects/shop.md:5 ^tid\n', '', 0]);
  expect(ids(note(dir, 'projects/shop.md'))).toBe('# Shop\n\n## Tasks\n\n- [ ] -1 on the draft (source: chat) ^tid\n');
});

test('record commands: commitment add', () => {
  const dir = home();
  const result = run(dir, ['commitment', 'add', '--note', 'projects/shop.md', '--text', 'Review the draft', '--owe', 'Sam Lee', '--source', 'chat']);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual(['added projects/shop.md:5 ^cid\n', '', 0]);
  expect(ids(note(dir, 'projects/shop.md'))).toBe('# Shop\n\n## Commitments\n\n- [ ] Review the draft [owe:: Sam Lee] (source: chat) ^cid\n');
});

test('record commands: decision add', () => {
  const dir = home();
  const result = run(dir, ['decision', 'add', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', 'Ship on Friday', '--source', 'chat']);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual(['added projects/shop.md:5 ^did\n', '', 0]);
  expect(ids(note(dir, 'projects/shop.md'))).toBe('# Shop\n\n## Decisions\n\n- 2026-12-13 Ship on Friday [status:: accepted] (source: chat) ^did\n');
});

test('record commands: log add', () => {
  const dir = home();
  const result = run(dir, ['log', 'add', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', 'Deployed', '--project', 'shop', '--source', 'chat']);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual(['added projects/shop.md:5 ^lid\n', '', 0]);
  expect(ids(note(dir, 'projects/shop.md'))).toBe('# Shop\n\n## Log\n\n- 2026-12-13 Deployed [project:: shop] (source: chat) ^lid\n');
});

test('record commands: achievement add, with a field given twice', () => {
  const dir = home();
  const result = run(dir, [
    'achievement', 'add', '--note', 'daily/2026-12-13.md', '--date', '2026-12-13', '--text', 'Shipped the shop', '--kind', 'delivery',
    '--seen', 'Sam Lee', '--seen', 'Ana', '--criterion', 'Impact', '--source', 'chat',
  ]);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual(['added daily/2026-12-13.md:5 ^aid\n', '', 0]);
  expect(ids(note(dir, 'daily/2026-12-13.md'))).toBe('# 2026-12-13\n\n## Wins\n\n- 2026-12-13 Shipped the shop [type:: win] ' +
    '[kind:: delivery] [seen:: Sam Lee] [seen:: Ana] [criterion:: Impact] (source: chat) ^aid\n');
});

test('record commands: meeting add', () => {
  const dir = home();
  const result = run(dir, ['meeting', 'add', '--note', 'daily/2026-12-13.md', '--time', '09:30', '--title', 'Shop review', '--json']);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual([
    '{"note":"daily/2026-12-13.md","id":"mid","line":5,"text":"### 09:30 Shop review ^mid"}\n', '', 0,
  ]);
  expect(ids(note(dir, 'daily/2026-12-13.md'))).toBe('# 2026-12-13\n\n## Meetings\n\n### 09:30 Shop review ^mid\n');
});

test('derived add json: prints the note path, and the note holds derived_from and the text of the file', () => {
  const dir = home();
  writeFileSync(join(dir, 'brag.md'), '# Brag\n\nShipped the shop\n');
  const args = ['derived', 'add', 'career/brag.md', '--from', join(dir, 'brag.md'), '--derived-from', 'brag skill'];
  const result = run(dir, [...args, '--json']);
  expect([result.stdout, result.stderr, result.status]).toEqual(['{"note":"career/brag.md"}\n', '', 0]);
  expect(note(dir, 'career/brag.md')).toBe('---\nderived_from: brag skill\n---\n# Brag\n\nShipped the shop\n');
  // The same note again is in the vault: nothing is written.
  const again = run(dir, args);
  expect([again.stdout, again.stderr, again.status]).toEqual(['in the vault at career/brag.md\n', '', 0]);
  // --private gives the note mode 0600.
  const secret = run(dir, ['derived', 'add', 'views/prep.md', '--from', join(dir, 'brag.md'), '--derived-from', 'case prep', '--private']);
  expect([secret.stdout, secret.stderr, secret.status]).toEqual(['added views/prep.md\n', '', 0]);
  expect(statSync(join(dir, 'vault', 'views', 'prep.md')).mode & 0o777).toBe(0o600);
  // A file group and others cannot both read gives the note mode 0600 without --private.
  writeFileSync(join(dir, 'case.md'), 'Case prep\n', { mode: 0o640 });
  const kept = run(dir, ['derived', 'add', 'career/case.md', '--from', join(dir, 'case.md'), '--derived-from', 'case prep']);
  expect([kept.stdout, kept.stderr, kept.status]).toEqual(['added career/case.md\n', '', 0]);
  expect(statSync(join(dir, 'vault', 'career', 'case.md')).mode & 0o777).toBe(0o600);
});

test('derived add refuses a --from file that is a symbolic link or not valid UTF-8: exits 2 and writes nothing', () => {
  const dir = home();
  writeFileSync(join(dir, 'brag.md'), 'Shipped the shop\n');
  symlinkSync(join(dir, 'brag.md'), join(dir, 'link.md'));
  writeFileSync(join(dir, 'latin.md'), Buffer.from('Caf\xe9 launch\n', 'latin1'));
  for (const [file, reason] of [['link.md', 'a symbolic link, not a file'], ['latin.md', 'not valid UTF-8']]) {
    const result = run(dir, ['derived', 'add', 'career/brag.md', '--from', join(dir, file), '--derived-from', 'brag skill']);
    expect([result.stdout, result.stderr, result.status]).toEqual(['', `sb derived add: ${join(dir, file)}: ${reason}\n`, 2]);
  }
  expect(existsSync(join(dir, 'vault', 'career', 'brag.md'))).toBe(false);
});

test('derived add outside career/ and views/: exits 2 and writes nothing', () => {
  const dir = home();
  writeFileSync(join(dir, 'brag.md'), 'Shipped the shop\n');
  const result = run(dir, ['derived', 'add', 'projects/brag.md', '--from', join(dir, 'brag.md'), '--derived-from', 'brag skill']);
  expect([result.stdout, result.stderr, result.status]).toEqual([
    '', 'sb derived add: a derived note goes into career/ or views/: projects/brag.md\n', 2,
  ]);
  expect(existsSync(join(dir, 'vault', 'projects', 'brag.md'))).toBe(false);
});

test('get by id: prints the line record of a block id, with or without its caret', () => {
  const dir = home();
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), '# Shop\n\n## Tasks\n\n- [ ] Send the invoice [due:: 2026-12-20] (source: chat) ^t1a2b3\n');
  // A note that is not valid UTF-8 is skipped, not the end of the search.
  writeFileSync(join(dir, 'vault', 'projects', 'old.md'), Buffer.from([0x23, 0x20, 0xe9, 0x0a]));
  const text = run(dir, ['get', '^t1a2b3']);
  expect([text.stdout, text.stderr, text.status]).toEqual([
    'projects/shop.md:5 - [ ] Send the invoice [due:: 2026-12-20] (source: chat) ^t1a2b3\n',
    'sb get: skipped projects/old.md: projects/old.md is not valid UTF-8\n', 0,
  ]);
  const json = run(dir, ['get', 't1a2b3', '--json']);
  expect([JSON.parse(json.stdout), json.status]).toEqual([{
    note: 'projects/shop.md', line: 5, text: '- [ ] Send the invoice [due:: 2026-12-20] (source: chat) ^t1a2b3',
    record: { kind: 'task', id: 't1a2b3', source: 'chat', state: 'open', text: 'Send the invoice [due:: 2026-12-20]', fields: { due: '2026-12-20' } },
  }, 0]);
  const missing = run(dir, ['get', 't000000']);
  expect([missing.stdout, missing.stderr.split('\n').at(-2), missing.status]).toEqual(['', 'sb get: no line holds ^t000000', 1]);
  expect(run(dir, ['get', 'projects/shop.md']).status).toBe(2);
});

test('doctor: prints the crontab line of the daily run with its config folder, allowing Bash(sb *) and no node', () => {
  const dir = home();
  const result = run(dir, ['doctor']);
  expect([result.stdout, result.stderr, result.status]).toEqual([
    '0 7 * * * cd "$HOME/vault" && PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" SECOND_BRAIN_HOME="$HOME/config" ' +
      'claude -p "/second-brain:daily" --permission-mode acceptEdits --add-dir "$HOME/config" --allowedTools "Bash(sb *)" Read ' +
      '>> /tmp/second-brain-daily.log 2>&1\n',
    '', 0,
  ]);
});

test('on macOS sb doctor prints the privacy warning', { skip: process.platform !== 'darwin' }, () => {
  const dir = home();
  mkdirSync(join(dir, 'Documents'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: '~/Documents/vault' }));
  cpSync(join(dir, 'vault'), join(dir, 'Documents/vault'), { recursive: true });
  const result = run(dir, ['doctor']);
  expect([result.stdout, result.stderr, result.status]).toEqual([
    '0 7 * * * cd "$HOME/Documents/vault" && PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" SECOND_BRAIN_HOME="$HOME/config" ' +
      'claude -p "/second-brain:daily" --permission-mode acceptEdits --add-dir "$HOME/config" --allowedTools "Bash(sb *)" Read ' +
      '>> /tmp/second-brain-daily.log 2>&1\n',
    'the vault is under ~/Documents: macOS privacy protection blocks scheduled jobs there, so a scheduled daily run could not read or write it\n', 0,
  ]);
});

test('doctor: README shows the crontab line it prints for ~/second-brain and ~/.config/second-brain', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-records-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'second-brain'));
  mkdirSync(join(dir, '.config/second-brain'), { recursive: true });
  writeFileSync(join(dir, '.config/second-brain/config.json'), JSON.stringify({ vault: '~/second-brain' }));
  const line = '0 7 * * * cd "$HOME/second-brain" && PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" ' +
    'SECOND_BRAIN_HOME="$HOME/.config/second-brain" claude -p "/second-brain:daily" --permission-mode acceptEdits ' +
    '--add-dir "$HOME/.config/second-brain" --allowedTools "Bash(sb *)" Read >> /tmp/second-brain-daily.log 2>&1';
  const result = spawnSync(process.execPath, [sb, 'doctor'], { env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8' });
  expect([result.stdout, result.stderr, result.status]).toEqual([`${line}\n`, '', 0]);
  const readme = readFileSync(fileURLToPath(new URL('../../../README.md', import.meta.url)), 'utf8');
  expect(readme).toContain(`\n\`\`\`text\n${line}\n\`\`\`\n`);
});

test('task tick preview then yes: the preview prints as JSON and writes nothing; with --yes the tick writes its --date', () => {
  const dir = home();
  const open = '- [ ] Send the invoice [due:: 2026-12-20] (source: chat) ^t000001';
  const done = '- [x] Send the invoice [due:: 2026-12-20] [completion:: 2026-12-14] (source: chat) ^t000001';
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), `# Shop\n\n## Tasks\n\n${open}\n`);
  const preview = run(dir, ['task', 'tick', '^t000001', '--date', '2026-12-14']);
  expect([preview.stderr, preview.status]).toEqual(['', 0]);
  expect(JSON.parse(preview.stdout)).toEqual({ id: 't000001', note: 'projects/shop.md', line: 5, before: open, after: done });
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Tasks\n\n${open}\n`);
  expect(existsSync(join(dir, 'config', 'tokens'))).toBe(false);

  // A bad call: no id, two ids, --yes twice.
  for (const args of [[], ['t000001', 't000002'], ['t000001', '--yes', '--yes']]) {
    expect(run(dir, ['task', 'tick', ...args]).status).toBe(2);
  }
  const ticked = run(dir, ['task', 'tick', 't000001', '--date', '2026-12-14', '--yes']);
  expect([ticked.stdout, ticked.stderr, ticked.status]).toEqual([
    `${JSON.stringify({ note: 'projects/shop.md', id: 't000001', line: 5, text: done })}\n`, '', 0,
  ]);
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Tasks\n\n${done}\n`);
  for (const args of [[], ['--yes']]) {
    const closed = run(dir, ['task', 'tick', 't000001', ...args]);
    expect([closed.stdout, closed.stderr, closed.status]).toEqual(['', 'sb task tick: projects/shop.md:5 is no open task: done\n', 1]);
  }
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Tasks\n\n${done}\n`);
});

test('task tick and decision supersede with --yes: a note that changes while the edit waits for the vault lock exits 1', async () => {
  const dir = home();
  const shop = join(dir, 'vault', 'projects', 'shop.md');
  const text = '# Shop\n\n## Tasks\n\n- [ ] Send the invoice (source: chat) ^t000001\n\n## Decisions\n\n' +
    '- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001\n';
  const changed = `${text}\nA line of the user.\n`;
  for (const args of [['task', 'tick', 't000001', '--yes'],
    ['decision', 'supersede', 'd000001', '--date', '2026-12-14', '--text', 'Move', '--source', 'chat', '--yes']]) {
    writeFileSync(shop, text);
    const result = await whileLocked(join(dir, 'config'), envOf(dir), args, () => writeFileSync(shop, changed));
    expect([result.stdout, result.stderr, result.status]).toEqual(['', `sb ${args.slice(0, 2).join(' ')}: projects/shop.md changed after it was read; read it again\n`, 1]);
    expect(note(dir, 'projects/shop.md')).toBe(changed);
  }
});

test('decision supersede preview then yes: the preview prints as JSON and writes nothing; with --yes the supersede writes', () => {
  const dir = home();
  const old = '- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001';
  const kept = '- 2026-12-01 Keep the old checkout [status:: superseded] (source: chat) ^d000001';
  const line = '- 2026-12-14 Move to the new checkout [status:: accepted] [supersedes:: ^d000001] (source: chat)';
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), `# Shop\n\n## Decisions\n\n${old}\n`);
  const input = ['--date', '2026-12-14', '--text', 'Move to the new checkout', '--source', 'chat'];
  const preview = run(dir, ['decision', 'supersede', '^d000001', ...input]);
  expect([preview.stderr, preview.status]).toEqual(['', 0]);
  expect(JSON.parse(preview.stdout)).toEqual({
    id: 'd000001', note: 'projects/shop.md', line: 5, before: old, after: kept, new: { line: 6, text: line },
  });
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Decisions\n\n${old}\n`);
  expect(existsSync(join(dir, 'config', 'tokens'))).toBe(false);

  // A bad call: no id, two ids, no text, an option given twice.
  for (const args of [[...input], ['d000001', 'd000002', ...input], ['d000001', '--date', '2026-12-14', '--source', 'chat'],
    ['d000001', ...input, '--source', 'mail']]) {
    expect(run(dir, ['decision', 'supersede', ...args]).status).toBe(2);
  }
  const applied = run(dir, ['decision', 'supersede', 'd000001', ...input, '--yes']);
  const d = JSON.parse(applied.stdout || '{}').id;
  expect(d).toMatch(/^d[0-9a-z]{6}$/);
  expect([applied.stdout, applied.stderr, applied.status]).toEqual([
    `${JSON.stringify({ note: 'projects/shop.md', id: d, line: 6, text: `${line} ^${d}`, supersedes: { id: 'd000001', line: 5, text: kept } })}\n`, '', 0,
  ]);
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Decisions\n\n${kept}\n${line} ^${d}\n`);
  const again = run(dir, ['decision', 'supersede', 'd000001', ...input, '--yes']);
  expect([again.stdout, again.stderr, again.status]).toEqual([
    '', 'sb decision supersede: projects/shop.md:5 is no accepted decision the core can supersede: its status is not accepted once\n', 1,
  ]);
  // A text that starts with a dash is a value, as in `sb decision add`.
  const dash = run(dir, ['decision', 'supersede', d, '--date', '2026-12-15', '--text', '-20% budget', '--source', 'chat']);
  expect([dash.stderr, dash.status]).toEqual(['', 0]);
  expect(JSON.parse(dash.stdout).new.text).toBe(`- 2026-12-15 -20% budget [status:: accepted] [supersedes:: ^${d}] (source: chat)`);
});

// A HOME with a vault, and `sb section add` with the input on standard input.
function sectionHome() {
  const dir = home();
  const env = { PATH: process.env.PATH, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') };
  const add = (input: string, ...args: string[]) => spawnSync(process.execPath, [sb, 'section', 'add', ...args], { env, encoding: 'utf8', input });
  return { dir, add };
}
const rules = '# Rules\n\n## Your rules\n\n### Pay\nSkip line: salary\n';
const level = 'Target: Staff Engineer';
const criterion = '- Mentoring: grows seniors (source: career ladder, read 2026-12-08)';
const goalsWith = `# Goals\n\n## Review criteria\n\n${level}\n\n### Criteria\n\n${criterion}\n`;

test('section add appends the lines of standard input under ## Review criteria and its subsection, once each', () => {
  const { dir, add } = sectionHome();
  writeFileSync(join(dir, 'vault', 'goals.md'), '# Goals\n');
  const first = add(`${level}\n`, 'goals.md', 'Review criteria');
  expect([first.stdout, first.stderr, first.status]).toEqual(['added to goals.md\n', '', 0]);
  const second = add(`\n${criterion}\n\n`, 'goals.md', 'Review criteria', '--under', 'Criteria');
  expect([second.stdout, second.status]).toEqual(['added to goals.md\n', 0]);
  expect(note(dir, 'goals.md')).toBe(goalsWith);
  expect(add(`${criterion}\n`, 'goals.md', 'Review criteria', '--under', 'Criteria').stdout).toBe('goals.md holds every line\n');
  expect(note(dir, 'goals.md')).toBe(goalsWith);
});

test('section add exits 1 for another heading or subsection, a rule or no lines, 2 for a bad line, a missing note or a bad call', () => {
  const { dir, add } = sectionHome();
  writeFileSync(join(dir, 'vault', 'rules.md'), rules);
  const missing = add(`${criterion}\n`, 'goals.md', 'Review criteria');
  expect([missing.stdout, missing.status]).toEqual(['', 2]);
  expect(missing.stderr).toContain('goals.md is missing');
  expect(existsSync(join(dir, 'vault', 'goals.md'))).toBe(false);
  writeFileSync(join(dir, 'vault', 'goals.md'), goalsWith);
  for (const [input, args, status, message] of [
    ['- A rule\n', ['rules.md', 'Your rules'], 1, 'section add writes ## Review criteria of goals.md'],
    ['- Sam (source: chat)\n', ['people', 'Working with'], 1, 'section add writes ## Review criteria of goals.md'],
    ['- A rule\n', ['goals.md', 'Review criteria', '--under', 'Skip'], 1, '## Review criteria takes the subsections'],
    ['- Salary data stays in HR.\n', ['goals.md', 'Review criteria'], 1, 'refused by the rule "Pay" in rules.md'],
    ['\n\n', ['goals.md', 'Review criteria'], 1, 'section add takes at least one line'],
    ['### Extra\n', ['goals.md', 'Review criteria'], 2, 'not of its form'],
    ['- A rule\n', ['goals.md'], 2, 'usage: sb section add'],
  ] as const) {
    const refused = add(input, ...args);
    expect([refused.stdout, refused.status], message).toEqual(['', status]);
    expect(refused.stderr).toContain(message);
  }
  expect(note(dir, 'rules.md')).toBe(rules);
  expect(note(dir, 'goals.md')).toBe(goalsWith);
});

test('section add refuses employer rules: an older vault keeps its ## Employer rules section as written', () => {
  const { dir, add } = sectionHome();
  const older = '# Rules\n\n## Employer rules\n\n## Your rules\n';
  writeFileSync(join(dir, 'vault', 'rules.md'), older);
  const refused = add('- A rule\n', 'rules.md', 'Employer rules');
  expect([refused.stdout, refused.stderr, refused.status]).toEqual(['', 'sb section: section add writes ## Review criteria of goals.md: rules.md ## Employer rules\n', 1]);
  expect(note(dir, 'rules.md')).toBe(older);
});

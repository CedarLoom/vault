import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { whileLocked } from './held.ts';
import { withSchema } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));

// A scratch HOME per test that holds the config folder and the vault: no test reaches the real config or vault.
const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A HOME with a vault holding projects/shop.md and daily/2026-12-13.md, and a config folder naming the vault.
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-records-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'vault', 'projects'), { recursive: true });
  mkdirSync(join(dir, 'vault', 'daily'));
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), '# Shop\n');
  writeFileSync(join(dir, 'vault', 'daily', '2026-12-13.md'), '# 2026-12-13\n');
  withSchema(join(dir, 'vault'));
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  return dir;
}

const envOf = (dir: string) => ({ PATH: process.env.PATH, HOME: dir, CVAULT_HOME: join(dir, 'config') });
function run(dir: string, args: string[]) {
  return spawnSync(process.execPath, [cvault, ...args], { env: envOf(dir), encoding: 'utf8' });
}

const note = (dir: string, path: string) => readFileSync(join(dir, 'vault', path), 'utf8');
// An achievement's block id as the gateway writes it: a and a base36 number.
const ids = (text: string) => text.replace(/\^a[0-9a-z]+/g, '^aid');

test('cvault add achievement json: prints the line, note and block id, and the note holds the line', () => {
  const dir = home();
  const args = ['add', 'achievement', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', 'Shipped the shop', '--kind', 'delivery', '--source', 'chat'];
  const result = run(dir, [...args, '--json']);
  expect([result.stderr, result.status]).toEqual(['', 0]);
  const printed = JSON.parse(result.stdout);
  expect({ ...printed, id: printed.id.replace(/^a[0-9a-z]+$/, 'aid') }).toEqual({
    note: 'projects/shop.md', id: 'aid', line: 5, text: `- 2026-12-13 Shipped the shop [kind:: delivery] (source: chat) ^${printed.id}`,
  });
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Wins\n\n${printed.text}\n`);

  // The same achievement again is its twin: nothing is written.
  const again = run(dir, args);
  expect([again.stdout, again.stderr, again.status]).toEqual(['in the vault at projects/shop.md:5\n', '', 0]);
  // A line the core refuses, and a call without a required option.
  const refused = run(dir, ['add', 'achievement', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', 'Paid', '--kind', 'heroics', '--source', 'chat']);
  expect([refused.stdout, refused.stderr, refused.status]).toEqual([
    '', 'cvault add achievement: an achievement line breaks its kind: the field kind is none of delivery, collaboration, docs, company, learned: heroics\n', 1,
  ]);
  expect(run(dir, ['add', 'achievement', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', 'Paid', '--source', 'chat']).status).toBe(2);
  // An option of one value given twice would lose the first.
  expect(run(dir, [...args.slice(0, -2), '--text', 'Paid', '--source', 'chat']).status).toBe(2);
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Wins\n\n${printed.text}\n`);
});

test('cvault add achievement scope evidence goal: writes one line with the three fields, a goal by name', () => {
  const dir = home();
  const result = run(dir, [
    'add', 'achievement', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', 'Cut the build time', '--kind', 'delivery',
    '--scope', 'team', '--evidence', 'measured', '--goal', 'Fast builds', '--source', 'chat',
  ]);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual(['added projects/shop.md:5 ^aid\n', '', 0]);
  expect(ids(note(dir, 'projects/shop.md'))).toBe(
    '# Shop\n\n## Wins\n\n- 2026-12-13 Cut the build time [kind:: delivery] [scope:: team] [evidence:: measured] [goal:: Fast builds] (source: chat) ^aid\n',
  );
});

test('cvault add achievement refuses scope evidence goal outside the schema, and writes nothing', () => {
  const dir = home();
  const args = ['add', 'achievement', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', 'Shipped', '--kind', 'delivery', '--source', 'chat'];
  for (const [option, value, refusal] of [
    ['--scope', 'wide', 'the field scope is none of self, team, org, company: wide'],
    ['--evidence', 'sure', 'the field evidence is none of measured, observed, claimed: sure'],
    ['--goal', 'a]b', "an achievement's goal is a goal id or name without [, ] or a colon: a]b"],
  ]) {
    const refused = run(dir, [...args, option!, value!]);
    expect([refused.stdout, refused.stderr.includes(refusal!), refused.status], option).toEqual(['', true, 1]);
  }
  expect(note(dir, 'projects/shop.md')).toBe('# Shop\n');
});

test('cvault add achievement: a value that starts with a dash after its option, as in --text -1', () => {
  const dir = home();
  const result = run(dir, ['add', 'achievement', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', '-20% load time', '--kind', 'delivery', '--source', 'chat']);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual(['added projects/shop.md:5 ^aid\n', '', 0]);
  expect(ids(note(dir, 'projects/shop.md'))).toBe('# Shop\n\n## Wins\n\n- 2026-12-13 -20% load time [kind:: delivery] (source: chat) ^aid\n');
});

test('cvault add achievement writes a win with a field given twice; the old add, derived add, task tick and evidence commands are gone', () => {
  const dir = home();
  const result = run(dir, [
    'add', 'achievement', '--note', 'daily/2026-12-13.md', '--date', '2026-12-13', '--text', 'Shipped the shop', '--kind', 'delivery',
    '--seen', 'Sam Lee', '--seen', 'Ana', '--criterion', 'Impact', '--source', 'chat',
  ]);
  expect([ids(result.stdout), result.stderr, result.status]).toEqual(['added daily/2026-12-13.md:5 ^aid\n', '', 0]);
  const daily = '# 2026-12-13\n\n## Wins\n\n- 2026-12-13 Shipped the shop ' +
    '[kind:: delivery] [seen:: Sam Lee] [seen:: Ana] [criterion:: Impact] (source: chat) ^aid\n';
  expect(ids(note(dir, 'daily/2026-12-13.md'))).toBe(daily);
  // The old add of an achievement, a section and a task, derived add, task tick and evidence are no command; `cvault add`
  // takes achievement only.
  writeFileSync(join(dir, 'brag.md'), '# Brag\n');
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), '# Shop\n\n## Tasks\n\n- [ ] Send the invoice (source: chat) ^t000001\n');
  for (const [args, status] of [
    [['achievement', 'add', '--note', 'daily/2026-12-13.md', '--date', '2026-12-13', '--text', 'Shipped', '--kind', 'delivery', '--source', 'chat'], 1],
    [['section', 'add', 'goals.md', 'Review criteria'], 1],
    [['task', 'add', '--note', 'projects/shop.md', '--text', 'Send the invoice', '--source', 'chat'], 1],
    [['add', 'task', '--note', 'projects/shop.md', '--text', 'Send the invoice', '--source', 'chat'], 2],
    [['derived', 'add', 'career/brag.md', '--from', join(dir, 'brag.md'), '--derived-from', 'brag skill'], 1],
    [['task', 'tick', 't000001', '--date', '2026-12-14', '--yes'], 1],
    ['evidence --json'.split(' '), 1],
  ] as const) {
    const gone = run(dir, [...args]);
    expect([gone.stdout, gone.status], args.join(' ')).toEqual(['', status]);
  }
  expect(ids(note(dir, 'daily/2026-12-13.md'))).toBe(daily);
  expect(note(dir, 'projects/shop.md')).toBe('# Shop\n\n## Tasks\n\n- [ ] Send the invoice (source: chat) ^t000001\n');
  expect(existsSync(join(dir, 'vault', 'career'))).toBe(false);
});

test('get by id: prints the line record of a block id, with or without its caret', () => {
  const dir = home();
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), '# Shop\n\n## Tasks\n\n- [ ] Send the invoice [due:: 2026-12-20] (source: chat) ^t1a2b3\n');
  // A note that is not valid UTF-8 is skipped, not the end of the search.
  writeFileSync(join(dir, 'vault', 'projects', 'old.md'), Buffer.from([0x23, 0x20, 0xe9, 0x0a]));
  const text = run(dir, ['get', '^t1a2b3']);
  expect([text.stdout, text.stderr, text.status]).toEqual([
    'projects/shop.md:5 - [ ] Send the invoice [due:: 2026-12-20] (source: chat) ^t1a2b3\n',
    'cvault get: skipped projects/old.md: projects/old.md is not valid UTF-8\n', 0,
  ]);
  const json = run(dir, ['get', 't1a2b3', '--json']);
  expect([JSON.parse(json.stdout), json.status]).toEqual([{
    note: 'projects/shop.md', line: 5, text: '- [ ] Send the invoice [due:: 2026-12-20] (source: chat) ^t1a2b3',
    record: { kind: 'task', id: 't1a2b3', source: 'chat', state: 'open', text: 'Send the invoice [due:: 2026-12-20]', fields: { due: '2026-12-20' } },
  }, 0]);
  const missing = run(dir, ['get', 't000000']);
  expect([missing.stdout, missing.stderr.split('\n').at(-2), missing.status]).toEqual(['', 'cvault get: no line holds ^t000000', 1]);
  expect(run(dir, ['get', 'projects/shop.md']).status).toBe(2);
});

test('decision supersede with --yes: a note that changes while the edit waits for the vault lock exits 1', async () => {
  const dir = home();
  const shop = join(dir, 'vault', 'projects', 'shop.md');
  const text = '# Shop\n\n## Decisions\n\n- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001\n';
  const changed = `${text}\nA line of the user.\n`;
  const args = ['decision', 'supersede', 'd000001', '--date', '2026-12-14', '--text', 'Move', '--source', 'chat', '--yes'];
  writeFileSync(shop, text);
  const result = await whileLocked(join(dir, 'config'), envOf(dir), args, () => writeFileSync(shop, changed));
  expect([result.stdout, result.stderr, result.status]).toEqual(['', 'cvault decision supersede: projects/shop.md changed after it was read; read it again\n', 1]);
  expect(note(dir, 'projects/shop.md')).toBe(changed);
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
    '', 'cvault decision supersede: projects/shop.md:5 is no accepted decision the core can supersede: its status is not accepted once\n', 1,
  ]);
  // A text that starts with a dash is a value.
  const dash = run(dir, ['decision', 'supersede', d, '--date', '2026-12-15', '--text', '-20% budget', '--source', 'chat']);
  expect([dash.stderr, dash.status]).toEqual(['', 0]);
  expect(JSON.parse(dash.stdout).new.text).toBe(`- 2026-12-15 -20% budget [status:: accepted] [supersedes:: ^${d}] (source: chat)`);
});

test('decision supersede owner: --owner writes [owner:: <name>] on the new line, in the preview and with --yes', () => {
  const dir = home();
  const old = '- 2026-12-01 Keep the old checkout [status:: accepted] (source: chat) ^d000001';
  const kept = '- 2026-12-01 Keep the old checkout [status:: superseded] (source: chat) ^d000001';
  const line = '- 2026-12-14 Move to the new checkout [status:: accepted] [supersedes:: ^d000001] [owner:: Ana] (source: chat)';
  writeFileSync(join(dir, 'vault', 'projects', 'shop.md'), `# Shop\n\n## Decisions\n\n${old}\n`);
  const input = ['--date', '2026-12-14', '--text', 'Move to the new checkout', '--source', 'chat', '--owner', 'Ana'];
  const preview = run(dir, ['decision', 'supersede', 'd000001', ...input]);
  expect([preview.stderr, preview.status]).toEqual(['', 0]);
  expect(JSON.parse(preview.stdout).new).toEqual({ line: 6, text: line });
  // A blank owner, or one that would not read back as one field, is refused under --yes, and nothing is written.
  for (const owner of ['', '   ', 'Ana] [status:: rejected']) {
    expect(run(dir, ['decision', 'supersede', 'd000001', ...input.slice(0, -1), owner, '--yes']).status).toBe(1);
  }
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Decisions\n\n${old}\n`);
  expect(run(dir, ['decision', 'supersede', 'd000001', ...input, '--owner', 'Bo']).status).toBe(2);
  const applied = run(dir, ['decision', 'supersede', 'd000001', ...input, '--yes']);
  expect([applied.stderr, applied.status]).toEqual(['', 0]);
  const d = JSON.parse(applied.stdout).id;
  expect(note(dir, 'projects/shop.md')).toBe(`# Shop\n\n## Decisions\n\n${kept}\n${line} ^${d}\n`);
});

test('cvault add achievement in a shared vault whose branch has no upstream: the line is committed, and stderr says the pull and push failed', () => {
  const dir = home();
  const vault = join(dir, 'vault');
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault, profile: 'shared' }));
  const env = { ...envOf(dir), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };
  for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'start']]) spawnSync('git', args, { cwd: vault, env });
  const result = spawnSync(process.execPath, [cvault, 'add', 'achievement', '--note', 'projects/shop.md', '--date', '2026-12-13', '--text', 'Shipped', '--kind', 'delivery', '--source', 'chat'], { env, encoding: 'utf8' });
  const failed = (step: string) => `cvault: the ${step} of the vault failed, so its commits stay local: the branch has no upstream: set one with git push -u <remote> <branch>\n`;
  expect([result.stderr, result.status]).toEqual([failed('pull') + failed('push'), 0]);
  expect(spawnSync('git', ['log', '-1', '--format=%s'], { cwd: vault, env, encoding: 'utf8' }).stdout).toMatch(/^cvault: append a[0-9a-z]+ to projects\/shop\.md\n$/);
});

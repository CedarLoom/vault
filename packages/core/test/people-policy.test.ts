import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { writeNotes } from '../src/gateway.ts';
import { healthStep } from '../src/health.ts';
import {
  type Addition, addAchievement, append, check, forgetPerson, keepsNoPersonalData, parseSchema, read, RuleError,
} from '../src/index.ts';
import { breaking, masked } from '../src/screen.ts';
import { schemaFile } from './shipped.ts';

// Second-brain's schema with noPersonalData for the shared and team profiles, in a scratch vault and config folder.
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const text = JSON.stringify({ ...JSON.parse(readFileSync(schemaFile, 'utf8')), noPersonalData: ['shared', 'team'] });
const schema = parseSchema(text, 'schema.json');
let dir: string;
let vault: string;
let home: string;
let templates: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'people-')));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  templates = join(dir, 'templates');
  for (const folder of ['projects', 'people', 'daily']) mkdirSync(join(vault, folder), { recursive: true });
  mkdirSync(home);
  mkdirSync(templates);
  cpSync(join(repo, 'test/fixtures/product/templates/core.md'), join(templates, 'core.md'));
  writeFileSync(join(vault, 'schema.json'), text);
  writeFileSync(join(vault, 'projects/shop.md'), '# Shop\n');
  writeFileSync(join(vault, 'people/Riya Patel.md'), '# Riya Patel\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const profile = (name: string) => writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, profile: name }));
const add = (note: string, ...lines: string[]) =>
  append(schema, home, read(vault, note), lines.map((line): Addition => ({ kind: 'log', text: `- 2026-12-16 ${line} (source: chat)` })), { client: 'cli' });
const note = (path: string) => readFileSync(join(vault, path), 'utf8');
const personal = (kind: string, name: string) => new RuleError(`personal: ${kind}`,
  `refused: a line holds a likely ${kind}, and the ${name} profile of this vault keeps no personal data: write it in your personal vault`);

test('people writes: a team or shared vault refuses a person note and contact details, writes nothing, and names the profile', async () => {
  for (const name of ['team', 'shared']) {
    profile(name);
    await expect(add('people/Riya Patel.md', 'Met Riya')).rejects.toThrow(
      `people/Riya Patel.md is a person note in people/, and the ${name} profile of this vault keeps no personal data: write it in your personal vault`,
    );
    await expect(add('projects/shop.md', 'Mail riya.patel@acme.example')).rejects.toThrow(personal('email address', name));
    await expect(add('projects/shop.md', 'Call +49 30 1234 5678')).rejects.toThrow(personal('phone number', name));
    await expect(add('projects/shop.md', 'Call (030) 123 4567')).rejects.toThrow(personal('phone number', name));
    await expect(add('projects/shop.md', 'Fine', 'Call 555-123-4567')).rejects.toThrow(personal('phone number', name));
    expect([note('people/Riya Patel.md'), note('projects/shop.md')]).toEqual(['# Riya Patel\n', '# Shop\n']);
  }
});

test('people writes: a team vault takes a name in a role, a git remote and a date, and a forget of a person note', async () => {
  profile('team');
  const [owed] = await append(schema, home, read(vault, 'projects/shop.md'), [
    { kind: 'commitment', text: '- [ ] Review the launch plan [owe:: Riya Patel] (source: chat 2026-12-16)' },
  ], { client: 'cli' });
  const [logged] = await add('projects/shop.md', 'Riya Patel signed off on ADR 7; repo git@github.com:acme/shop.git, v1.2.3 on 2026-12-16 10:30');
  expect(note('projects/shop.md')).toContain(owed!.text);
  expect(note('projects/shop.md')).toContain(logged!.text);
  await forgetPerson(home, vault, 'people/Riya Patel.md', { client: 'cli' });
  expect(() => note('people/Riya Patel.md')).toThrow(/ENOENT/);
});

test('people writes: the daily run plan refuses a person note whole and drops a contact line, and a personal vault takes both', async () => {
  profile('team');
  await expect(writeNotes(schema, home, vault, 'plan', [
    { note: 'people/Riya Patel.md', kind: 'append', additions: [{ kind: 'log', text: '- 2026-12-16 Met (source: chat)' }] },
  ], { client: 'cli', drop: true })).rejects.toThrow('people/Riya Patel.md is a person note in people/, and the team profile');
  const { skipped } = await writeNotes(schema, home, vault, 'plan', [{ note: 'projects/shop.md', kind: 'append', additions: [
    { kind: 'log', text: '- 2026-12-16 Shipped (source: chat)' },
    { kind: 'log', text: '- 2026-12-16 Riya is at riya@acme.example (source: chat)' },
  ] }], { client: 'cli', drop: true });
  expect(note('projects/shop.md')).toMatch(/^# Shop\n\n## Log\n\n- 2026-12-16 Shipped \(source: chat\) \^l[0-9a-z]+\n$/);
  expect(skipped).toEqual(['a line for projects/shop.md was left out by the rule "personal: email address"']);

  profile('personal');
  await add('people/Riya Patel.md', 'Mail riya@acme.example, call +49 30 1234 5678');
  expect(note('people/Riya Patel.md')).toContain('riya@acme.example');
});

test('people writes: the contact patterns refuse addresses and phone numbers, and take remotes, dates, versions and citations', () => {
  const kinds = (text: string) => breaking([], [text], 'team').get(text)?.rule ?? '-';
  expect(Object.fromEntries([
    'Mail riya.patel@acme.example', 'riya@acme.example: she answers', 'Owner riya@acme.example:',
    'Call +49 30 1234 5678', '+1-202-555-0143', 'Call (030) 123 4567', 'Call 555-123-4567', 'Call Riya on 0151 23456789', '030 1234567',
    'repo git@github.com:acme/shop.git', 'Repo ssh://git@github.com/acme/shop.git', 'Read Smith (2019) 123-130',
    'Sprint (14) 2026-12-16 review', 'Velocity +5 (2026-12-16)', 'diff +1234 -567 lines', 'Release v2.0.0 (2026) 12.5.1-beta2',
    'on 2026-12-16 10:30', '+1 for this', '192.168.100.1', 'Call 555-123-4567.', 'Call Riya on 0151 23456789.',
    'riya@acme.example:she answers', 'Support 0900-1700 CET', 'Call +49 3012 3456.', 'Call (030) 123 4567.',
    'file inbox/555-123-4567.eml', '0151 123 4567', '06 12 34 56 78', '+4915123456789', 'diff +12345 -567 lines',
    'Revenue +50000', '+5 2026-12-16', 'id a1b2c3d4-0123-4567-89ab-cdef01234567', 'ticket 001-2026', 'Shift 0830-1200',
    'Call 1-415-555-2671', 'Call 1-800-555-0199.', '(+49) 30 12345678', '+49 (0) 30 12345678', 'Budget 1 000 000 000 EUR',
    'Room 4 030 1234567', '(+2) 2026-12-16 deploy', '(+5) 100 200 items',
  ].map((text) => [text, kinds(text)]))).toEqual({
    'Mail riya.patel@acme.example': 'personal: email address', 'riya@acme.example: she answers': 'personal: email address',
    'Owner riya@acme.example:': 'personal: email address', 'Call +49 30 1234 5678': 'personal: phone number',
    '+1-202-555-0143': 'personal: phone number', 'Call (030) 123 4567': 'personal: phone number',
    'Call 555-123-4567': 'personal: phone number', 'Call Riya on 0151 23456789': 'personal: phone number', '030 1234567': 'personal: phone number',
    'repo git@github.com:acme/shop.git': '-', 'Repo ssh://git@github.com/acme/shop.git': '-', 'Read Smith (2019) 123-130': '-',
    'Sprint (14) 2026-12-16 review': '-', 'Velocity +5 (2026-12-16)': '-', 'diff +1234 -567 lines': '-',
    'Release v2.0.0 (2026) 12.5.1-beta2': '-', 'on 2026-12-16 10:30': '-', '+1 for this': '-', '192.168.100.1': '-',
    'Call 555-123-4567.': 'personal: phone number', 'Call Riya on 0151 23456789.': 'personal: phone number',
    'riya@acme.example:she answers': 'personal: email address', 'Support 0900-1700 CET': '-',
    'Call +49 3012 3456.': 'personal: phone number', 'Call (030) 123 4567.': 'personal: phone number',
    'file inbox/555-123-4567.eml': 'personal: phone number', '0151 123 4567': 'personal: phone number',
    '06 12 34 56 78': 'personal: phone number', '+4915123456789': 'personal: phone number', 'diff +12345 -567 lines': '-',
    'Revenue +50000': '-', '+5 2026-12-16': '-', 'id a1b2c3d4-0123-4567-89ab-cdef01234567': '-', 'ticket 001-2026': '-',
    'Shift 0830-1200': '-', 'Call 1-415-555-2671': 'personal: phone number', 'Call 1-800-555-0199.': 'personal: phone number',
    '(+49) 30 12345678': 'personal: phone number', '+49 (0) 30 12345678': 'personal: phone number', 'Budget 1 000 000 000 EUR': '-',
    'Room 4 030 1234567': 'personal: phone number', '(+2) 2026-12-16 deploy': '-', '(+5) 100 200 items': '-',
  });
  expect(masked('Call +49 30 1234 5678. Or 030 1234 5678, +1-202-555-0143.')).toBe('Call ?. Or ?, ?.');
  expect(masked('Mobile +49 151 23456789, US 1-415-555-2671, (+49) 30 12345678.')).toBe('Mobile ?, US ?, ?.');
  expect(breaking([], ['Mail riya@acme.example']).size).toBe(0);
});

test('people writes: an achievement with a contact detail is refused by the screen, also with a broken shape or a twin', async () => {
  profile('team');
  const win = { date: '2026-12-16', text: 'Booked a call with riya@acme.example', kind: 'delivery', source: 'chat' };
  writeFileSync(join(vault, 'projects/shop.md'), '# Shop\n\n## Wins\n\n- 2026-12-16 Booked a call with riya@acme.example [type:: win] [kind:: delivery] (source: chat)\n');
  await expect(addAchievement(home, read(vault, 'projects/shop.md'), win, { client: 'cli' })).rejects.toThrow(personal('email address', 'team'));
  await expect(addAchievement(home, read(vault, 'projects/shop.md'), { ...win, text: 'Called [555-123-4567:: x]' }, { client: 'cli' }))
    .rejects.toThrow(personal('phone number', 'team'));
});

test('people writes: the person folder is found in any case, and a schema without noPersonalData keeps a team vault open', async () => {
  profile('team');
  rmSync(join(vault, 'people'), { recursive: true });
  mkdirSync(join(vault, 'People'));
  writeFileSync(join(vault, 'People/Sam Lee.md'), '# Sam Lee\n');
  await expect(add('People/Sam Lee.md', 'Met Sam')).rejects.toThrow('People/Sam Lee.md is a person note in People/, and the team profile');
  expect(check(vault, templates, { date: '2026-12-16', all: true, noPersonal: keepsNoPersonalData(schema, 'team') }).findings
    .filter((f) => f.check === 'person-note').map((f) => f.path)).toEqual(['People/Sam Lee.md']);

  const open = parseSchema(readFileSync(schemaFile, 'utf8'), 'schema.json');
  writeFileSync(join(vault, 'schema.json'), readFileSync(schemaFile, 'utf8'));
  await append(open, home, read(vault, 'People/Sam Lee.md'), [{ kind: 'log', text: '- 2026-12-16 Mail sam@acme.example (source: chat)' }], { client: 'cli' });
  expect(note('People/Sam Lee.md')).toContain('sam@acme.example');
});

test('people writes: a view line the core built gets its contact details masked in a team vault, and kept in a personal one', async () => {
  const health = '- Done H-1: moved "inbox/riya@acme.example.eml" to "archive/2026-12-16/riya@acme.example.eml"';
  const review = (date: string) => writeNotes(schema, home, vault, 'view', [
    { note: `daily/${date}.md`, fresh: `# ${date}\n`, kind: 'view', view: 'Review', lines: ['### Health', health], screen: [] },
  ], { client: 'cli', drop: true });
  profile('team');
  await review('2026-12-16');
  expect(note('daily/2026-12-16.md')).toContain('- Done H-1: moved "inbox/?" to "archive/2026-12-16/?"');
  profile('personal');
  await review('2026-12-17');
  expect(note('daily/2026-12-17.md')).toContain(health);
});

test('people health: a team vault reports each person note and contact detail by kind and line, never the text', () => {
  writeFileSync(join(vault, 'projects/shop.md'), '# Shop\n\n## Commitments\n\n- [ ] Send it [owe:: Sam Lee] (source: chat)\n- Mail sam@acme.example, call +49 30 1234 5678\n');
  const found = (noPersonal: ReturnType<typeof keepsNoPersonalData>) =>
    check(vault, templates, { date: '2026-12-16', all: true, noPersonal }).findings
      .filter((f) => ['person-note', 'contact-detail', 'person-unknown'].includes(f.check)).map((f) => `${f.path} ${f.check} ${f.detail}`);
  expect(found(keepsNoPersonalData(schema, 'team'))).toEqual([
    'people/Riya Patel.md person-note ',
    'projects/shop.md contact-detail email address on line 6',
    'projects/shop.md contact-detail phone number on line 6',
  ]);
  expect(found(keepsNoPersonalData(schema, 'personal'))).toEqual(['projects/shop.md person-unknown Sam Lee']);
});

test('people health: the daily run Health step of a team vault finds the person note a personal vault keeps', async () => {
  profile('team');
  const { lines } = await healthStep(schema, home, vault, templates, '2026-12-16', [], { client: 'cli' });
  expect(lines).toEqual(['- Ok: 2 notes checked, inbox empty, 1 finding (cvault check lists them).', '- Not checked: inbox (ENOENT).']);
  profile('personal');
  expect((await healthStep(schema, home, vault, templates, '2026-12-16', [], { client: 'cli' })).lines).toEqual(['- Ok: 2 notes checked, inbox empty, nothing for you.', '- Not checked: inbox (ENOENT).']);
});

test('people health: a team vault reports no quiet person, which a personal vault does', () => {
  const quiet = (noPersonal: ReturnType<typeof keepsNoPersonalData>) =>
    check(vault, templates, { date: '2030-12-16', all: true, noPersonal }).findings.filter((f) => f.check === 'person-quiet').map((f) => f.path);
  expect([quiet(keepsNoPersonalData(schema, 'team')), quiet(keepsNoPersonalData(schema, 'personal'))]).toEqual([[], ['people/Riya Patel.md']]);
});

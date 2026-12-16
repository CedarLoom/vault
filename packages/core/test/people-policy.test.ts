import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { writeNotes } from '../src/gateway.ts';
import { healthStep } from '../src/health.ts';
import {
  type Addition, append, check, forgetPerson, keepsNoPersonalData, parseSchema, read, RuleError, type VaultEvent,
} from '../src/index.ts';
import { breaking } from '../src/screen.ts';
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
  const events: VaultEvent[] = [];
  await writeNotes(schema, home, vault, 'plan', [{ note: 'projects/shop.md', kind: 'append', additions: [
    { kind: 'log', text: '- 2026-12-16 Shipped (source: chat)' },
    { kind: 'log', text: '- 2026-12-16 Riya is at riya@acme.example (source: chat)' },
  ] }], { client: 'cli', drop: true, onEvent: (event) => events.push(event) });
  expect(note('projects/shop.md')).toMatch(/^# Shop\n\n## Log\n\n- 2026-12-16 Shipped \(source: chat\) \^l[0-9a-z]+\n$/);
  expect(events.filter((event) => event.type === 'rule.blocked').map((event) => event.type === 'rule.blocked' && event.rule)).toEqual(['personal: email address']);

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
    'on 2026-12-16 10:30', '+1 for this', '192.168.100.1',
  ].map((text) => [text, kinds(text)]))).toEqual({
    'Mail riya.patel@acme.example': 'personal: email address', 'riya@acme.example: she answers': 'personal: email address',
    'Owner riya@acme.example:': 'personal: email address', 'Call +49 30 1234 5678': 'personal: phone number',
    '+1-202-555-0143': 'personal: phone number', 'Call (030) 123 4567': 'personal: phone number',
    'Call 555-123-4567': 'personal: phone number', 'Call Riya on 0151 23456789': 'personal: phone number', '030 1234567': 'personal: phone number',
    'repo git@github.com:acme/shop.git': '-', 'Repo ssh://git@github.com/acme/shop.git': '-', 'Read Smith (2019) 123-130': '-',
    'Sprint (14) 2026-12-16 review': '-', 'Velocity +5 (2026-12-16)': '-', 'diff +1234 -567 lines': '-',
    'Release v2.0.0 (2026) 12.5.1-beta2': '-', 'on 2026-12-16 10:30': '-', '+1 for this': '-', '192.168.100.1': '-',
  });
  expect(breaking([], ['Mail riya@acme.example']).size).toBe(0);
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
  writeFileSync(join(vault, 'projects/shop.md'), '# Shop\n\n## Commitments\n\n- [ ] Send it [owe:: Sam Lee] (source: chat)\n- Mail sam@acme.example\n');
  const found = (noPersonal: ReturnType<typeof keepsNoPersonalData>) =>
    check(vault, templates, { date: '2026-12-16', all: true, noPersonal }).findings
      .filter((f) => ['person-note', 'contact-detail', 'person-unknown'].includes(f.check)).map((f) => `${f.path} ${f.check} ${f.detail}`);
  expect(found(keepsNoPersonalData(schema, 'team'))).toEqual([
    'people/Riya Patel.md person-note ',
    'projects/shop.md contact-detail email address on line 6',
  ]);
  expect(found(keepsNoPersonalData(schema, 'personal'))).toEqual(['projects/shop.md person-unknown Sam Lee']);
});

test('people health: the daily run Health step of a team vault counts person notes and skips the person checks', async () => {
  profile('team');
  const { lines } = await healthStep(schema, home, vault, templates, '2026-12-16', [], { client: 'cli' });
  const { counts } = JSON.parse(lines.at(-1)!.replace(/^<!-- health (.*) -->$/, '$1'));
  expect([counts['person-note'], counts['contact-detail'], 'person-unknown' in counts]).toEqual([1, 0, false]);
});

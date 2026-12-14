import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { create, fill } from '../src/gateway.ts';
import { type Addition, addAchievement, addLog, append, read, RuleError, type VaultEvent } from '../src/index.ts';

// A scratch config folder and vault per test: never the real ones.
let dir: string;
let vault: string;
let home: string;
const project = 'projects/billing.md';
const plain = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n';
const riya = '---\naliases: [Riya, riya@acme.com]\nrelation: manager\n---\n\n## Log\n';
const roles = { vault: '/vault', templates: ['crm'], people: 'roles', consent: { crm: '2026-12-09' } };
const names = { ...roles, people: 'names' };

const put = (path: string, text: string) => {
  mkdirSync(join(vault, path, '..'), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const configure = (config: object) => writeFileSync(join(home, 'config.json'), JSON.stringify(config));
const note = (path: string) => readFileSync(join(vault, path), 'utf8');
const line = (text: string): Addition => ({ kind: 'log', text: `- 2026-12-12 ${text} (source: chat)` });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'people-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  mkdirSync(home);
  put(project, plain);
  put('people/team.md', '## Log\n');
  put('people/Riya Patel.md', riya);
  put('people/team/Sam Lee.md', '## Log\n');
  put('people/Jo Kim.md', '---\nrelation: external\n---\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function refused(path: string, additions: Addition[], onEvent?: (event: VaultEvent) => void) {
  const error = await append(home, read(vault, path), additions, { client: 'cli', onEvent }).then(
    () => undefined, (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(RuleError);
  return error as RuleError;
}

test('roles: a name, an alias in any case and a link become the group label of the person note, not in names mode', async () => {
  configure(roles);
  const given = '- 2026-12-12 Riya Patel sent the plan to SAM LEE, riya@acme.com and the Riyadh office ' +
    '[owe:: [[people/team/Sam Lee|Sam]]] (source: mail from riya)';
  const [added] = await append(home, read(vault, project), [{ kind: 'log', text: given }], { client: 'cli' });
  const expected = '- 2026-12-12 management sent the plan to team, management and the Riyadh office ' +
    '[owe:: [[team]]] (source: mail from management)';
  expect(added.text).toBe(`${expected} ^${added.id}`);
  expect(note(project)).toBe(`${plain}${expected} ^${added.id}\n`);
  configure(names);
  const [kept] = await append(home, read(vault, project), [line('Riya Patel met Sam Lee')], { client: 'cli' });
  expect(kept.text).toBe(`- 2026-12-12 Riya Patel met Sam Lee (source: chat) ^${kept.id}`);
});

test('roles: a name in another Unicode form becomes the label', async () => {
  configure(roles);
  put('people/Jos\u00e9 Ortiz.md', '---\nrelation: peer\n---\n');
  const [added] = await append(home, read(vault, project), [line('Met Jose\u0301 Ortiz')], { client: 'cli' });
  expect(added.text).toBe(`- 2026-12-12 Met team (source: chat) ^${added.id}`);
});

test('roles: a line naming a person whose note gives no group label is refused', async () => {
  configure(roles);
  const error = await refused(project, [line('Sent the plan'), line('Met jo kim')]);
  expect(error.rule).toBe('people: no group label');
  expect(error.message).toBe('refused: a line names a person whose people note gives no group label');
  expect(note(project)).toBe(plain);
});

test('roles: a person note other than a label note is refused, a label note takes lines', async () => {
  configure(roles);
  const error = await refused('people/Riya Patel.md', [line('Shipped the plan')]);
  expect(error.rule).toBe('people: roles mode');
  expect(note('people/Riya Patel.md')).toBe(riya);
  const [added] = await append(home, read(vault, 'people/team.md'), [line('Shipped the plan')], { client: 'cli' });
  expect(note('people/team.md')).toBe(`---\nconsent: 2026-12-09\n---\n## Log\n- 2026-12-12 Shipped the plan (source: chat) ^${added.id}\n`);
});

test('roles: the screen checks a line as given and as written with its label', async () => {
  configure(roles);
  put('rules.md', '# Rules\n\n### Riya\n\nSkip line: Riya Patel\n\n### Bosses\n\nSkip line: management sent\n');
  expect((await refused(project, [line('Riya sent the plan')])).rule).toBe('Bosses');
  expect((await refused(project, [line('Riya Patel signed')])).rule).toBe('Riya');
  expect(note(project)).toBe(plain);
});

test.each([
  ['a dotted capital I', 'Met \u0130lker Demir', 'people: a name'],
  ['a link target', 'Read [the notes](people/Jos%C3%A9%20Ortiz.md)', 'people: a name'],
])('roles: a name roles mode cannot rewrite, as in %s, is refused', async (_, text, rule) => {
  configure(roles);
  put('people/\u0130lker Demir.md', '---\nrelation: peer\n---\n');
  put('people/Jos\u00e9 Ortiz.md', '---\nrelation: peer\n---\n');
  expect((await refused(project, [line(text)])).rule).toBe(rule);
  expect(note(project)).toBe(plain);
});

test('roles: a name in emphasis, a link target, with a no-break space or an underscore becomes the label', async () => {
  configure(roles);
  const given = '_Riya Patel_ met Riya\u00a0Patel and Riya_Patel [notes](people/Riya%20Patel.md)';
  const [added] = await append(home, read(vault, project), [line(given)], { client: 'cli' });
  expect(added.text).toBe(
    `- 2026-12-12 _management_ met management and management [notes](people/management.md) (source: chat) ^${added.id}`,
  );
});

// Whether the scratch volume ignores case, as macOS does by default.
const ignoresCase = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'case-'));
  try {
    writeFileSync(join(probe, 'a'), '');
    return existsSync(join(probe, 'A'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

// Only where the volume ignores case: there People/ is the people folder, typed or stored so.
test.runIf(ignoresCase)('consent: a people note named in another case is refused', async () => {
  configure({ ...names, templates: [] });
  expect((await refused('People/Riya Patel.md', [line('Shipped the plan')])).rule).toBe('people: no crm consent');
  expect(note('people/Riya Patel.md')).toBe(riya);
  renameSync(join(vault, 'people'), join(vault, 'People'));
  expect((await refused('people/Riya Patel.md', [line('Shipped the plan')])).rule).toBe('people: no crm consent');
  configure(roles);
  expect((await refused('people/Riya Patel.md', [line('Shipped the plan')])).rule).toBe('people: roles mode');
  expect(note('People/Riya Patel.md')).toBe(riya);
});

test('roles: a name with a blank before it becomes the label', async () => {
  configure(roles);
  put('people/Max Roe.md', '---\naliases: [" Max"]\nrelation: peer\n---\n');
  const [added] = await append(home, read(vault, project), [line('Met Max')], { client: 'cli' });
  expect(added.text).toBe(`- 2026-12-12 Met team (source: chat) ^${added.id}`);
});

test('roles: a people note with broken front matter stops the write', async () => {
  configure(roles);
  put('people/Ana Wu.md', '---\naliases: [Ana\n---\n');
  await expect(append(home, read(vault, project), [line('Sent the plan')], { client: 'cli' }))
    .rejects.toThrow('a note in people/ has broken front matter: run sb validate');
  expect(note(project)).toBe(plain);
});

test('roles: a config with an unknown people value stops the write', async () => {
  configure({ ...roles, people: 'Roles' });
  await expect(append(home, read(vault, project), [line('Riya Patel sent the plan')], { client: 'cli' }))
    .rejects.toThrow(`${join(home, 'config.json')}: people: `);
  expect(note(project)).toBe(plain);
});

test.each([
  ['no config', undefined],
  ['crm off', { ...names, templates: ['worklog'] }],
  ['no consent date', { vault: '/vault', templates: ['crm'] }],
])('consent: a people note is refused with %s', async (_, config) => {
  if (config) configure(config);
  const error = await refused('people/Riya Patel.md', [line('Shipped the plan')]);
  expect(error.rule).toBe('people: no crm consent');
  expect(error.message).toBe(
    'refused: a people note takes lines only while the crm pack is on and config.json holds its consent date',
  );
  expect(note('people/Riya Patel.md')).toBe(riya);
});

test.each([
  [
    'front matter',
    riya,
    '---\naliases: [Riya, riya@acme.com]\nrelation: manager\nconsent: 2026-12-09\n---\n\n## Log\n',
  ],
  ['no front matter', '﻿# Riya\r\n', '﻿---\r\nconsent: 2026-12-09\r\n---\r\n# Riya\r\n'],
  ['a consent key', '---\nconsent: 2026-01-05\n---\n## Log\n', '---\nconsent: 2026-01-05\n---\n## Log\n'],
])('consent: with the crm consent a people note with %s gets consent', async (_, before, after) => {
  configure(names);
  put('people/Riya Patel.md', before);
  const [added] = await append(home, read(vault, 'people/Riya Patel.md'), [line('Shipped')], { client: 'cli' });
  const text = note('people/Riya Patel.md');
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const log = after.includes('## Log') ? '' : `${eol}## Log${eol}${eol}`;
  expect(text).toBe(`${after}${log}- 2026-12-12 Shipped (source: chat) ^${added.id}${eol}`);
  expect(text.split(eol)[added.line - 1]).toBe(added.text);
});

test('consent: a front matter that cannot take the key stops the write', async () => {
  configure(names);
  const flow = '---\n{aliases: [Riya]}\n---\n';
  put('people/Riya Patel.md', flow);
  await expect(append(home, read(vault, 'people/Riya Patel.md'), [line('Shipped')], { client: 'cli' }))
    .rejects.toThrow('people/Riya Patel.md: its front matter takes no consent key: add consent: 2026-12-09 to it');
  expect(note('people/Riya Patel.md')).toBe(flow);
});

test.each([
  ['people: no crm consent', { vault: '/vault' }, 'people/Riya Patel.md', line('Riya Patel shipped')],
  ['people: no group label', roles, project, line('Jo Kim shipped')],
])('refusal audit: a %s refusal records the rule and no name', async (rule, config, path, addition) => {
  configure(config);
  const events: VaultEvent[] = [];
  await refused(path, [addition], (event) => events.push(event));
  const audit = readFileSync(join(home, 'audit.jsonl'), 'utf8');
  expect(audit).not.toMatch(/Riya|Jo Kim|people\//);
  expect(audit.split('\n')).toEqual([JSON.stringify({ at: events[0].at, client: 'cli', op: 'append', blocked: rule }), '']);
  expect(events).toEqual([{ type: 'rule.blocked', rule, client: 'cli', at: events[0].at }]);
});

test('dry run: a refusal of the policy and a person note write no consent key, audit line or event', async () => {
  configure(roles);
  const events: VaultEvent[] = [];
  const options = { client: 'cli', dryRun: true, onEvent: (event: VaultEvent) => events.push(event) };
  await expect(append(home, read(vault, 'people/Riya Patel.md'), [line('Shipped')], options))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: roles mode' });
  const [added] = await append(home, read(vault, 'people/team.md'), [line('Met Riya Patel')], options);
  expect(added.text).toBe(`- 2026-12-12 Met management (source: chat) ^${added.id}`);
  expect(note('people/team.md')).toBe('## Log\n');
  expect(note('people/Riya Patel.md')).toBe(riya);
  expect(events).toEqual([]);
  expect(readdirSync(home)).toEqual(['config.json']);
});

test('a vault whose people/ is a symbolic link takes no write, also not to the folder behind it', async () => {
  configure(names);
  renameSync(join(vault, 'people'), join(vault, 'contacts'));
  symlinkSync('contacts', join(vault, 'people'));
  const linked = 'the people folder people/ of the vault is a symbolic link: make it a folder';
  const options = { client: 'cli' };
  await expect(append(home, read(vault, 'contacts/Riya Patel.md'), [line('Shipped the plan')], options))
    .rejects.toThrow(linked);
  await expect(append(home, read(vault, 'people/team.md'), [line('Shipped the plan')], options)).rejects.toThrow(linked);
  await expect(append(home, read(vault, project), [line('Shipped the plan')], { ...options, dryRun: true }))
    .rejects.toThrow(linked);
  await expect(fill(home, read(vault, 'contacts/team.md'), 'Notes', ['Met Ana'], options)).rejects.toThrow(linked);
  await expect(create(home, vault, 'contacts/Ana Wu.md', '# Ana Wu\n', options)).rejects.toThrow(linked);
  expect(note('contacts/Riya Patel.md')).toBe(riya);
  expect(note('contacts/team.md')).toBe('## Log\n');
  expect(note(project)).toBe(plain);
  expect(existsSync(join(vault, 'contacts/Ana Wu.md'))).toBe(false);
  expect(readdirSync(home)).toEqual(['config.json']);
});

test.each([
  ['a dangling symbolic link', 'people', 'missing'],
  ['a symbolic link named People', 'People', 'contacts'],
])('a vault whose people folder is %s takes no write', async (_, name, target) => {
  configure(names);
  renameSync(join(vault, 'people'), join(vault, 'contacts'));
  symlinkSync(target, join(vault, name));
  await expect(append(home, read(vault, project), [line('Shipped the plan')], { client: 'cli' }))
    .rejects.toThrow(`the people folder ${name}/ of the vault is a symbolic link: make it a folder`);
  expect(note(project)).toBe(plain);
});

test('create: a people note gets the crm consent, is refused without it and with another consent date', async () => {
  configure({ vault: '/vault' });
  const events: VaultEvent[] = [];
  const options = { client: 'cli', onEvent: (event: VaultEvent) => events.push(event) };
  await expect(create(home, vault, 'people/Ana Wu.md', '# Ana Wu\n', options))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: no crm consent' });
  expect(existsSync(join(vault, 'people/Ana Wu.md'))).toBe(false);
  expect(readFileSync(join(home, 'audit.jsonl'), 'utf8').split('\n')).toEqual([
    JSON.stringify({ at: events[0].at, client: 'cli', op: 'create', blocked: 'people: no crm consent' }), '',
  ]);
  configure(names);
  await create(home, vault, 'people/Ana Wu.md', '# Ana Wu\n', options);
  expect(note('people/Ana Wu.md')).toBe('---\nconsent: 2026-12-09\n---\n# Ana Wu\n');
  await create(home, vault, 'people/Bo Ng.md', '---\nrelation: peer\n---\n# Bo\n', options);
  expect(note('people/Bo Ng.md')).toBe('---\nrelation: peer\nconsent: 2026-12-09\n---\n# Bo\n');
  await expect(create(home, vault, 'people/Cy Ro.md', '---\nconsent: 2020-01-01\n---\n', options))
    .rejects.toThrow('people/Cy Ro.md: its consent key is not the crm consent date 2026-12-09');
  expect(existsSync(join(vault, 'people/Cy Ro.md'))).toBe(false);
});

test('fill: a people note gets the crm consent and the lines, and is refused without it', async () => {
  configure({ ...names, templates: [] });
  await expect(fill(home, read(vault, 'people/team.md'), 'Notes', ['Met Ana'], { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: no crm consent' });
  expect(note('people/team.md')).toBe('## Log\n');
  configure(names);
  const { line: at } = await fill(home, read(vault, 'people/team.md'), 'Notes', ['Met Ana'], { client: 'cli' });
  expect(note('people/team.md')).toBe('---\nconsent: 2026-12-09\n---\n## Log\n\n## Notes\n\nMet Ana\n');
  expect(at).toBe(8);
});

test('roles: a create or fill anywhere in the vault stores group labels, not names', async () => {
  configure(roles);
  await create(home, vault, 'career/brag.md', '# Riya Patel\r\n\r\nShipped with [[people/team/Sam Lee|Sam]]\r\n', { client: 'cli' });
  expect(note('career/brag.md')).toBe('# management\r\n\r\nShipped with [[team]]\r\n');
  await fill(home, read(vault, project), 'Riya Patel', ['Met SAM LEE'], { client: 'cli' });
  expect(note(project)).toBe(`${plain}\n## management\n\nMet team\n`);
  await create(home, vault, 'people/management.md', 'Met Riya\n', { client: 'cli' });
  expect(note('people/management.md')).toBe('---\nconsent: 2026-12-09\n---\nMet management\n');
  await expect(create(home, vault, 'people/Ana Wu.md', '# Ana\n', { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: roles mode' });
  await expect(create(home, vault, 'career/jo.md', 'Jo Kim\n', { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: no group label' });
  expect(existsSync(join(vault, 'people/Ana Wu.md'))).toBe(false);
  expect(existsSync(join(vault, 'career/jo.md'))).toBe(false);
});

test('roles: a create keeps a listed value an alias equals, and a name in a block id refuses a create or fill', async () => {
  configure(roles);
  put('people/team/Win Lee.md', '---\naliases: [Win]\n---\n');
  await create(home, vault, 'career/win.md', '- Shipped [type:: win]\n', { client: 'cli' });
  expect(note('career/win.md')).toBe('- Shipped [type:: win]\n');
  await expect(create(home, vault, 'career/id.md', '- Met her ^Riya\n', { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: a name' });
  await expect(fill(home, read(vault, project), 'Notes', ['- Met her ^riya'], { client: 'cli' }))
    .rejects.toMatchObject({ name: 'RuleError', rule: 'people: a name' });
  expect(existsSync(join(vault, 'career/id.md'))).toBe(false);
  expect(note(project)).toBe(plain);
});

test('roles: a label the rewrite wrote is not read as a name again', async () => {
  configure(roles);
  put('people/customer side/Ana Wu.md', '## Log\n');
  put('people/Max Roe.md', '---\naliases: [customer]\nrelation: peer\n---\n');
  expect((await refused(project, [line('Met [[people/customer side/Ana Wu]]')])).rule).toBe('people: a name');
  expect(note(project)).toBe(plain);
});

test('roles: a field key, a fixed value and the source marker stay where an alias equals them', async () => {
  configure(roles);
  put('people/team/Win Lee.md', '---\naliases: [Win, Kind, Delivery, Source]\n---\n');
  const input = { date: '2026-12-12', text: 'Shipped billing with Win', kind: 'delivery' as const, source: 'chat' };
  const added = await addAchievement(home, read(vault, project), input, { client: 'cli' });
  const expected = '- 2026-12-12 Shipped billing with team [type:: win] [kind:: delivery] (source: chat)';
  expect(note(project)).toBe(`${plain}\n## Wins\n\n${expected} ^${added.id}\n`);
  // A full name split by a kept field or `(source: ` names no one.
  const split = ['- 2026-12-12 Thanks Sam [type:: win] Lee (source: chat)', '- 2026-12-12 Call with Sam (source: Lee mail)'];
  const kept = await append(home, read(vault, project), split.map((text) => ({ kind: 'log', text })), { client: 'cli' });
  expect(kept.map(({ text }) => text)).toEqual(split.map((text, i) => `${text} ^${kept[i].id}`));
});

test('roles: a name in a field key or in a value its key does not take never reaches the note', async () => {
  configure(roles);
  put('people/team/Bo Li.md', '---\naliases: [明]\n---\n');
  expect((await refused(project, [line('Shipped [Riya:: billing]')])).rule).toBe('people: a name');
  expect((await refused(project, [{ kind: 'log', text: '- [明] Shipped (source: chat)' }])).rule).toBe('people: a name');
  expect(note(project)).toBe(plain);
  const [added] = await append(home, read(vault, project), [line('Shipped [status:: Riya] [owe:: Riya]')], { client: 'cli' });
  expect(added.text).toBe(`- 2026-12-12 Shipped [status:: management] [owe:: management] (source: chat) ^${added.id}`);
});

test('roles: an unclosed link of 200000 characters costs linear time', async () => {
  configure(roles);
  const [added] = await append(home, read(vault, project), [line(`Met Riya [[${'a'.repeat(200000)}`)], { client: 'cli' });
  expect(added.text.startsWith('- 2026-12-12 Met management [[aaa')).toBe(true);
}, 5000);

test('roles: a log line is skipped as the twin of its rewritten line, and a dry run gives that line', async () => {
  configure(roles);
  const input = { date: '2026-12-12', text: 'Met Riya Patel', source: 'chat' };
  const dry = await addLog(home, read(vault, project), input, { client: 'cli', dryRun: true });
  expect(dry).toEqual({ note: project, dryRun: true, line: 6, text: '- 2026-12-12 Met management (source: chat)' });
  const first = await addLog(home, read(vault, project), input, { client: 'cli' });
  const again = await addLog(home, read(vault, project), input, { client: 'cli' });
  expect(again).toEqual({ note: project, skipped: 'duplicate', id: first.id, line: 6, text: `${dry.text} ^${first.id}` });
});

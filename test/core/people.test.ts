import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { writeNotes } from '../../src/core/gateway.ts';
import { type Addition, append, read } from '../../src/core/index.ts';
import { brain } from './shipped.ts';

// A scratch config folder without a config.json and a vault per test: never the real ones.
let dir: string;
let vault: string;
let home: string;
const project = 'projects/billing.md';
const plain = '# Billing\n\n## Log\n\n- 2026-12-01 Started (source: chat)\n';
const riya = '---\naliases: [Riya, riya@acme.com]\nrelation: manager\n---\n\n## Log\n';

const put = (path: string, text: string) => {
  mkdirSync(join(vault, path, '..'), { recursive: true });
  writeFileSync(join(vault, path), text);
};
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
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('people note without config: an append writes the line and no consent key, and keeps a consent key there', async () => {
  put('people/Sam Lee.md', '---\nrelation: peer\n---\n\n## Log\n');
  const [added] = await append(brain, home, read(vault, 'people/Sam Lee.md'), [line('Shipped the plan')], { client: 'cli' });
  expect(note('people/Sam Lee.md'))
    .toBe(`---\nrelation: peer\n---\n\n## Log\n- 2026-12-12 Shipped the plan (source: chat) ^${added.id}\n`);
  put('people/Sam Lee.md', '---\nrelation: peer\nconsent: 2026-01-01\n---\n\n## Log\n');
  const [again] = await append(brain, home, read(vault, 'people/Sam Lee.md'), [line('Met Riya')], { client: 'cli' });
  expect(note('people/Sam Lee.md'))
    .toBe(`---\nrelation: peer\nconsent: 2026-01-01\n---\n\n## Log\n- 2026-12-12 Met Riya (source: chat) ^${again.id}\n`);
  expect(readdirSync(home)).toEqual([]);
});

test('a vault whose people/ is a symbolic link takes no write, also not to the folder behind it', async () => {
  renameSync(join(vault, 'people'), join(vault, 'contacts'));
  symlinkSync('contacts', join(vault, 'people'));
  const linked = 'the people folder people/ of the vault is a symbolic link: make it a folder';
  const options = { client: 'cli' };
  await expect(append(brain, home, read(vault, 'contacts/Riya Patel.md'), [line('Shipped the plan')], options))
    .rejects.toThrow(linked);
  await expect(append(brain, home, read(vault, 'people/team.md'), [line('Shipped the plan')], options)).rejects.toThrow(linked);
  await expect(append(brain, home, read(vault, project), [line('Shipped the plan')], { ...options, dryRun: true }))
    .rejects.toThrow(linked);
  await expect(writeNotes(brain, home, vault, 'plan', [{ note: 'contacts/Ana Wu.md', kind: 'create', text: '# Ana Wu\n' }], options))
    .rejects.toThrow(linked);
  expect(note('contacts/Riya Patel.md')).toBe(riya);
  expect(note('contacts/team.md')).toBe('## Log\n');
  expect(note(project)).toBe(plain);
  expect(existsSync(join(vault, 'contacts/Ana Wu.md'))).toBe(false);
  expect(readdirSync(home)).toEqual([]);
});

test.each([
  ['a dangling symbolic link', 'people', 'missing'],
  ['a symbolic link named People', 'People', 'contacts'],
])('a vault whose people folder is %s takes no write', async (_, name, target) => {
  renameSync(join(vault, 'people'), join(vault, 'contacts'));
  symlinkSync(target, join(vault, name));
  await expect(append(brain, home, read(vault, project), [line('Shipped the plan')], { client: 'cli' }))
    .rejects.toThrow(`the people folder ${name}/ of the vault is a symbolic link: make it a folder`);
  expect(note(project)).toBe(plain);
});

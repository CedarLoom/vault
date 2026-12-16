import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { supersede, writeNotes } from '../../src/core/gateway.ts';
import { append, checkSchema, parse, read, records, type Schema } from '../../src/core/index.ts';
import type { LineForm, Meeting } from '../../src/core/schema.ts';

// A scratch config folder and vault per test, the vault a git repository, and a git identity and config of their own:
// never the real ones.
let dir: string;
let vault: string;
let home: string;
const options = { client: 'test' };

function git(...args: string[]) {
  const result = spawnSync('git', args, { cwd: vault, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}
const put = (path: string, text: string) => {
  mkdirSync(join(vault, path, '..'), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const note = (path: string) => readFileSync(join(vault, path), 'utf8');
const head = () => git('rev-parse', 'HEAD').trim();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'schema-'));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  mkdirSync(home);
  mkdirSync(vault);
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  put('projects/a.md', '# A\n');
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

// A schema of the given kinds, a kind with a line form taking no fields unless it names them.
type Kinds = Record<string, { prefix: string; heading: string } & ({ form: LineForm } | { meeting: Meeting })>;
const schema = (kinds: Kinds, more: Partial<Schema> = {}): Schema => ({
  folders: [], files: {}, context: [], properties: {}, notes: {}, views: {}, guard: () => {}, refused: [], ...more,
  kinds: Object.fromEntries(Object.entries(kinds).map(([name, k]) => [name, 'form' in k ? { fields: {}, required: [], ...k } : k])) as Schema['kinds'],
});
const notes = schema({ note: { prefix: 'n', heading: 'Notes', form: 'optionally dated' } });
const meeting = { level: 3, folder: 'journal', title: /^\d\d:\d\d \S/, form: 'HH:MM title', read: /^(\d{2}:\d{2}) (.*?)(?: \^([A-Za-z0-9-]+))?$/ };

test('a schema kind gets its own prefix and heading', async () => {
  const [added] = await append(notes, home, read(vault, 'projects/a.md'), [{ kind: 'note', text: '- Paid the rent (source: chat)' }], options);
  expect(added.id).toMatch(/^n[0-9a-z]{6}$/);
  const text = note('projects/a.md');
  expect(text).toBe(`# A\n\n## Notes\n\n- Paid the rent (source: chat) ^${added.id}\n`);
  expect(git('log', '-1', '--format=%s')).toBe(`test: append ${added.id} to projects/a.md\n`);
  expect(records(notes, parse(text), 'projects/a.md')).toEqual([{
    kind: 'note', heading: 'Notes', line: 5,
    parts: {
      indent: '', marker: '-', text: 'Paid the rent', fields: {}, source: 'chat', author: 'agent', id: added.id, end: '\n',
    },
    record: { kind: 'note', id: added.id, source: 'chat', text: 'Paid the rent', fields: {} },
  }]);
});

test('a schema guard refuses the batch', async () => {
  const before = head();
  const refusing = schema(notes.kinds, { guard: () => { throw new Error('the test guard refuses'); } });
  await expect(append(refusing, home, read(vault, 'projects/a.md'), [{ kind: 'note', text: '- Paid (source: chat)' }], options))
    .rejects.toThrow(/^the test guard refuses$/);
  expect(note('projects/a.md')).toBe('# A\n');
  expect(head()).toBe(before);
});

test('a schema guard runs again under the lock: its refusal there writes nothing', async () => {
  const before = head();
  const roots: string[] = [];
  const second = schema(notes.kinds, {
    guard: (root) => {
      roots.push(root);
      if (roots.length === 2) throw new Error('no, under the lock');
    },
  });
  await expect(append(second, home, read(vault, 'projects/a.md'), [{ kind: 'note', text: '- Paid (source: chat)' }], options))
    .rejects.toThrow('no, under the lock');
  expect(roots.length).toBe(2);
  expect(note('projects/a.md')).toBe('# A\n');
  expect(head()).toBe(before);
  expect(existsSync(join(home, 'vault.lock'))).toBe(false);
});

test('a schema with two kinds of one prefix is refused', async () => {
  const twins = schema({ a: { prefix: 'n', heading: 'A', form: 'dated' }, b: { prefix: 'n', heading: 'B', form: 'dated' } });
  expect(() => checkSchema(twins)).toThrow('the kinds a and b have one prefix: n');
  // The gateway checks the schema it is given, and writes nothing.
  await expect(append(twins, home, read(vault, 'projects/a.md'), [{ kind: 'a', text: '- 2026-12-12 Paid (source: chat)' }], options))
    .rejects.toThrow('the kinds a and b have one prefix: n');
  expect(note('projects/a.md')).toBe('# A\n');
});

test.each([
  [{ a: { prefix: 'a', heading: 'X', form: 'dated' }, b: { prefix: 'b', heading: 'X', form: 'dated' } }, 'the kinds a and b have one heading: X'],
  [{ a: { prefix: 'a', heading: 'A', meeting }, b: { prefix: 'b', heading: 'B', meeting } }, 'the kinds a and b are both meetings'],
  [{ a: { prefix: 'A', heading: 'A', form: 'dated' } }, 'the kind a has a prefix that is not one lowercase letter a-z: "A"'],
  [{ a: { prefix: 'ab', heading: 'A', form: 'dated' } }, 'the kind a has a prefix that is not one lowercase letter a-z: "ab"'],
  [{ a: { prefix: '1', heading: 'A', form: 'dated' } }, 'the kind a has a prefix that is not one lowercase letter a-z: "1"'],
  [{ a: { prefix: 'a', heading: '', form: 'dated' } }, 'the kind a has a heading that is empty, holds a line break or starts with #: ""'],
  [{ a: { prefix: 'a', heading: 'A\nB', form: 'dated' } }, 'the kind a has a heading that is empty, holds a line break or starts with #: "A\\nB"'],
  [{ a: { prefix: 'a', heading: '# A', form: 'dated' } }, 'the kind a has a heading that is empty, holds a line break or starts with #: "# A"'],
  [{ a: { prefix: 'a', heading: 'A', meeting: { ...meeting, level: 2 } } }, 'the meeting kind a has a level outside 3 to 6: 2'],
  [{ a: { prefix: 'a', heading: 'A', meeting: { ...meeting, level: 7 } } }, 'the meeting kind a has a level outside 3 to 6: 7'],
  [{ a: { prefix: 'a', heading: 'A', meeting: { ...meeting, folder: 'a/b' } } }, 'the meeting kind a has a folder that is empty or holds a slash or line break: "a/b"'],
  [{ a: { prefix: 'a', heading: 'A', meeting: { ...meeting, title: /^\d/g } } }, 'the title of the meeting kind a is a regex with the g or y flag: /^\\d/g'],
] as [Schema['kinds'], string][])('a schema check refuses %j', (kinds, message) => {
  expect(() => checkSchema(schema(kinds))).toThrow(message);
});

test('a schema check refuses a view it could not place, and records checks the schema too', () => {
  const view = { notes: { path: /^j\/.*\.md$/, label: 'a journal note' }, line: /^- .*$/, place: { under: ['## Standup'] } };
  expect(() => checkSchema(schema({}, { views: { 'Stand\nup': view } }))).toThrow('the view "Stand\\nup" has a name that is empty, holds a line break or starts with #');
  expect(() => checkSchema(schema({}, { views: { Standup: { ...view, line: /^- /y } } }))).toThrow('the line form of the view Standup is a regex with the g or y flag: /^- /y');
  expect(() => checkSchema(schema({}, { views: { Standup: { ...view, place: { under: ['## Stand\nup'] } } } })))
    .toThrow('the view Standup has a heading path or empty line with a line break');
  const twins = schema({ a: { prefix: 'a', heading: 'X', form: 'dated' }, b: { prefix: 'b', heading: 'X', form: 'dated' } });
  expect(() => records(twins, parse('## X\n- 2026-12-12 Paid (source: chat)\n'), 'projects/a.md')).toThrow('the kinds a and b have one heading: X');
});

test('a schema meeting kind not named meeting lands as a meeting does and records reads it', async () => {
  const calls = schema({ call: { prefix: 'c', heading: 'Calls', meeting } });
  const path = 'journal/2026-12-14.md';
  const { added } = await writeNotes(calls, home, vault, 'plan', [{
    note: path, fresh: '# 2026-12-14\n', kind: 'meeting', heading: '### 09:30 Standup', lines: ['- Agreed (source: chat)'],
  }], options);
  const [{ id }] = added;
  expect(id).toMatch(/^c[0-9a-z]{6}$/);
  const text = note(path);
  expect(text).toBe(`# 2026-12-14\n\n## Calls\n\n### 09:30 Standup ^${id}\n\n- Agreed (source: chat)\n`);
  expect(records(calls, parse(text), path)).toEqual([{
    kind: 'call', heading: 'Calls', line: 5, record: { kind: 'call', id, date: '2026-12-14', time: '09:30', title: 'Standup' },
  }]);
  await expect(writeNotes(calls, home, vault, 'plan', [{ note: 'daily/2026-12-14.md', kind: 'meeting', heading: '### 09:30 Standup', lines: [] }], options))
    .rejects.toThrow('a call goes into a journal note, journal/<YYYY-MM-DD>.md: daily/2026-12-14.md');
  await expect(writeNotes(notes, home, vault, 'plan', [{ note: path, kind: 'meeting', heading: '### 10:00 Sync', lines: [] }], options))
    .rejects.toThrow(`a meeting write takes a meeting kind, and the schema has none: ${path}`);
});

test('a schema view lands under its heading, and a view it lacks is refused', async () => {
  const standup = schema({}, {
    views: { Standup: { notes: { path: /^journal\/(\d{4}-\d{2}-\d{2})\.md$/, date: true, label: 'a journal note' }, line: /^- .*$/, place: { under: ['## Standup'] } } },
  });
  const path = 'journal/2026-12-14.md';
  await writeNotes(standup, home, vault, 'view', [{ note: path, fresh: '# 2026-12-14\n', kind: 'view', view: 'Standup', lines: ['- Ship it (source: chat)'] }], options);
  expect(note(path)).toBe('# 2026-12-14\n\n## Standup\n\n- Ship it (source: chat)\n');
  await expect(writeNotes(standup, home, vault, 'view', [{ note: 'daily/2026-12-14.md', fresh: '# 2026-12-14\n', kind: 'view', view: 'Standup', lines: [] }], options))
    .rejects.toThrow('the view Standup goes into a journal note: daily/2026-12-14.md');
  await expect(writeNotes(standup, home, vault, 'view', [{ note: path, kind: 'view', view: 'Review', lines: [] }], options))
    .rejects.toThrow('no view under the heading Review');
});

test('a schema view honors place.empty when starting a section and enforces place.max', async () => {
  const capped = schema({}, {
    views: {
      Brief: {
        notes: { path: /^journal\/(\d{4}-\d{2}-\d{2})\.md$/, date: true, label: 'a journal note' },
        line: /^- .*$/,
        place: { under: ['## Brief'], empty: '- None', max: { lines: 2, why: 'so it stays short' } },
      },
    },
  });
  const path = 'journal/2026-12-14.md';
  await writeNotes(capped, home, vault, 'view', [{ note: path, fresh: '# 2026-12-14\n', kind: 'view', view: 'Brief', lines: [] }], options);
  expect(note(path)).toBe('# 2026-12-14\n\n## Brief\n\n- None\n');
  // An existing section with an empty batch adds no second "- None".
  await writeNotes(capped, home, vault, 'view', [{ note: path, kind: 'view', view: 'Brief', lines: [] }], options);
  expect(note(path)).toBe('# 2026-12-14\n\n## Brief\n\n- None\n');
  // Adding lines past max.lines is refused and leaves the note unchanged.
  await expect(writeNotes(capped, home, vault, 'view', [{ note: path, kind: 'view', view: 'Brief', lines: ['- One (source: chat)', '- Two (source: chat)'] }], options))
    .rejects.toThrow('journal/2026-12-14.md would hold 3 brief lines: at most 2, so it stays short');
  expect(note(path)).toBe('# 2026-12-14\n\n## Brief\n\n- None\n');
  // Adding within the limit succeeds; a section the user grew past max still allows a no-op write.
  await writeNotes(capped, home, vault, 'view', [{ note: path, kind: 'view', view: 'Brief', lines: ['- One (source: chat)'] }], options);
  expect(note(path)).toBe('# 2026-12-14\n\n## Brief\n\n- None\n- One (source: chat)\n');
  put(path, '# 2026-12-14\n\n## Brief\n\n- One (source: chat)\n- Two (source: chat)\n- Three (source: chat)\n');
  await writeNotes(capped, home, vault, 'view', [{ note: path, kind: 'view', view: 'Brief', lines: ['- One (source: chat)'] }], options);
  expect(note(path)).toBe('# 2026-12-14\n\n## Brief\n\n- One (source: chat)\n- Two (source: chat)\n- Three (source: chat)\n');
});

test('a supersede of a schema kind checks its prefix and adds the new line under its heading', async () => {
  const rules = schema({ rule: { prefix: 'r', heading: 'Rules', form: 'optionally dated' } });
  const before = '- Old rule (source: chat) ^r1a2b3c\n';
  const after = '- Old rule [status:: superseded] (source: chat) ^r1a2b3c\n';
  put('projects/a.md', `## Rules\n${before}`);
  const change = { kind: 'rule', id: 'r1a2b3c', line: 2, before, after, text: '- New rule (source: chat)', check: () => {} };
  await expect(supersede(rules, home, read(vault, 'projects/a.md'), { ...change, id: 'd1a2b3c' }, options))
    .rejects.toThrow('a supersede takes a rule\'s block id, such as r1a2b3c: d1a2b3c');
  const [old, next] = await supersede(rules, home, read(vault, 'projects/a.md'), change, options);
  expect(next.id).toMatch(/^r[0-9a-z]{6}$/);
  expect(old).toEqual({ id: 'r1a2b3c', line: 2, text: after.trimEnd() });
  expect(note('projects/a.md')).toBe(`## Rules\n${after}- New rule (source: chat) ^${next.id}\n`);
});

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { forgetPerson, previewForget } from '../../src/core/forget.ts';
import { writeNotes } from '../../src/core/gateway.ts';
import { addAchievement, append, applyPlan, checkSchema, loadSchema, parse, read, records } from '../../src/core/index.ts';
import { withSchema } from './shipped.ts';

// A scratch config folder and vault per test, the vault a git repository with one note, and a git identity and config
// of their own: never the real ones.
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
const commitAll = () => {
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
};
// A schema.json of the test's own, with only what `more` gives beside the required keys.
const schemaFile = (more: object) =>
  put('schema.json', JSON.stringify({ type: 'test', version: 2, kinds: {}, views: {}, ...more }));
const log = { log: { prefix: 'l', heading: 'Log', form: 'dated' } };
const line = { kind: 'log', text: '- 2026-12-12 Paid (source: chat)' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vault-schema-'));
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
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test('schema.json kinds: a kind of the vault\'s schema.json lands under its heading with its prefix, and records reads it back', async () => {
  schemaFile({ kinds: { note: { prefix: 'n', heading: 'Notes', form: 'optionally dated' } } });
  commitAll();
  const schema = loadSchema(vault);
  const [added] = await append(schema, home, read(vault, 'projects/a.md'), [{ kind: 'note', text: '- Paid the rent (source: chat)' }], options);
  expect(added.id).toMatch(/^n[0-9a-z]{6}$/);
  expect(note('projects/a.md')).toBe(`# A\n\n## Notes\n\n- Paid the rent (source: chat) ^${added.id}\n`);
  expect(records(schema, parse(note('projects/a.md')), 'projects/a.md').map((item) => item.record)).toEqual([
    { kind: 'note', id: added.id, source: 'chat', text: 'Paid the rent', fields: {} },
  ]);
  await expect(append(schema, home, read(vault, 'projects/a.md'), [line], options)).rejects.toThrow('unknown kind: log');
});

test('schema.json refused folder: a note in it, also through a link or in another case, takes no write and the history stays', async () => {
  schemaFile({ kinds: log, folders: { private: { refuse: true } } });
  put('Private/p.md', '# P\n');
  symlinkSync(join(vault, 'Private'), join(vault, 'link'));
  commitAll();
  const before = head();
  const schema = loadSchema(vault);
  const refused = (path: string, top: string) => `${path} lands in ${top}/, a folder the vault's schema.json refuses writes to`;
  for (const path of ['Private/p.md', 'link/p.md']) {
    await expect(append(schema, home, read(vault, path), [line], options)).rejects.toThrow(refused(path, 'Private'));
  }
  await expect(writeNotes(schema, home, vault, 'plan', [{ note: 'private/new.md', kind: 'create', text: '# New\n' }], options))
    .rejects.toThrow(refused('private/new.md', existsSync(join(vault, 'private')) ? 'Private' : 'private'));
  expect(note('Private/p.md')).toBe('# P\n');
  expect(head()).toBe(before);
  // A note outside it takes the write.
  await append(schema, home, read(vault, 'projects/a.md'), [line], options);
  expect(git('log', '-1', '--format=%s')).toMatch(/^test: append l[0-9a-z]{6} to projects\/a\.md\n$/);

  // A symlinked vault repointed while waiting for the lock is re-fenced against the locked vault root.
  const vaultA = join(dir, 'vault-a');
  const vaultB = join(dir, 'vault-b');
  mkdirSync(join(vaultA, 'link'), { recursive: true });
  writeFileSync(join(vaultA, 'link/p.md'), '# A\n');
  mkdirSync(join(vaultB, 'private'), { recursive: true });
  writeFileSync(join(vaultB, 'private/p.md'), '# B\n');
  symlinkSync(join(vaultB, 'private'), join(vaultB, 'link'));
  const vaultLink = join(dir, 'vault-link');
  symlinkSync(vaultA, vaultLink);
  const lockFile = join(home, 'vault.lock');
  writeFileSync(lockFile, `${JSON.stringify({ pid: process.pid, host: hostname() })}\n`);
  const timer = setTimeout(() => {
    rmSync(vaultLink);
    symlinkSync(vaultB, vaultLink);
    rmSync(lockFile);
  }, 80);
  try {
    await expect(writeNotes(schema, home, vaultLink, 'plan', [{ note: 'link/p.md', kind: 'append', additions: [line] }], { ...options, wait: 2000 }))
      .rejects.toThrow('link/p.md lands in private/, a folder the vault\'s schema.json refuses writes to');
  } finally {
    clearTimeout(timer);
    rmSync(lockFile, { force: true });
  }
  expect(readFileSync(join(vaultB, 'private/p.md'), 'utf8')).toBe('# B\n');
});

test('schema.json noSymlink: a linked folder of that name in any case refuses every batch; without it a linked people folder passes', async () => {
  mkdirSync(join(dir, 'elsewhere'));
  symlinkSync(join(dir, 'elsewhere'), join(vault, 'Team'));
  schemaFile({ kinds: log, folders: { team: { noSymlink: true } } });
  commitAll();
  const before = head();
  await expect(append(loadSchema(vault), home, read(vault, 'projects/a.md'), [line], options))
    .rejects.toThrow('the team folder Team/ of the vault is a symbolic link: make it a folder');
  expect([note('projects/a.md'), head()]).toEqual(['# A\n', before]);
  rmSync(join(vault, 'Team'));
  // An NFD symlink matches an NFC noSymlink (and forgettable) folder name on macOS and Linux alike.
  symlinkSync(join(dir, 'elsewhere'), join(vault, 'e\u0301quipe'));
  schemaFile({ kinds: log, folders: { '\u00e9quipe': { noSymlink: true, forgettable: true } } });
  await expect(append(loadSchema(vault), home, read(vault, 'projects/a.md'), [line], options))
    .rejects.toThrow(/^the \u00e9quipe folder (?:e\u0301quipe|\u00e9quipe)\/ of the vault is a symbolic link: make it a folder$/);
  rmSync(join(vault, 'e\u0301quipe'));
  symlinkSync(join(dir, 'elsewhere'), join(vault, 'people'));
  schemaFile({ kinds: log });
  const [added] = await append(loadSchema(vault), home, read(vault, 'projects/a.md'), [line], options);
  expect(note('projects/a.md')).toBe(`# A\n\n## Log\n\n- 2026-12-12 Paid (source: chat) ^${added.id}\n`);
});

test('schema.json missing or invalid: a command stops with its message and writes nothing', async () => {
  commitAll();
  const before = head();
  const file = join(vault, 'schema.json');
  const add = () => addAchievement(home, read(vault, 'projects/a.md'), { date: '2026-12-12', text: 'Shipped', kind: 'delivery', source: 'chat' }, options);
  await expect(add()).rejects.toThrow(`no schema.json in the vault ${vault}: run cvault init --vault ${vault} --schema <file>`);
  const kinds = { achievement: { prefix: 'a', heading: 'Wins', form: 'dated' } };
  const cases: [() => void, string][] = [
    [() => put('schema.json', 'not json'), `${file}: Unexpected token 'o', "not json" is not valid JSON`],
    [() => schemaFile({ kinds, extra: 1 }), `${file}: Unrecognized key: "extra"`],
    [() => schemaFile({ kinds: { achievement: { ...kinds.achievement, addable: true } } }), `${file}: kinds.achievement: Unrecognized key: "addable"`],
    [() => schemaFile({ kinds, version: 1 }), `${file}: version: Invalid input: expected 2`],
    [
      () => schemaFile({ kinds, views: { Review: { notes: { path: '^daily/', label: 'a daily note' }, line: '(', place: { at: 'end' } } } }),
      `${file}: views.Review.line is no valid regex: Invalid regular expression: /(/: Unterminated group`,
    ],
    [
      () => schemaFile({ kinds, views: { Log: { notes: { path: '^log\\.md$', label: 'the log' }, line: '^- .*$', place: { at: 'middle' } } } }),
      `${file}: views.Log.place: a place is { "at": "end" }, { "at": "heading", "title": "<regex>" } or { "under": [...] }`,
    ],
    [
      () => schemaFile({ kinds, views: { Log: { notes: { path: '^log\\.md$', label: 'the log' }, line: '^- .*$', place: { at: 'heading' } } } }),
      `${file}: views.Log.place: a place is { "at": "end" }, { "at": "heading", "title": "<regex>" } or { "under": [...] }`,
    ],
    [
      () => schemaFile({ kinds, views: { Log: { notes: { path: '^log\\.md$', label: 'the log' }, line: '^- .*$', place: { at: 'heading', title: '[' } } } }),
      `${file}: views.Log.place.title is no valid regex: Invalid regular expression: /[/: Unterminated character class`,
    ],
    [() => schemaFile({ kinds, folders: { people: { forgettable: true } } }), `${file}: the forgettable folder people needs noSymlink`],
    [
      () => schemaFile({ kinds, folders: { a: { forgettable: true, noSymlink: true }, b: { forgettable: true, noSymlink: true } } }),
      `${file}: more than one forgettable folder: a, b`,
    ],
    [() => schemaFile({ kinds, folders: { 'a/b': { refuse: true } } }), `${file}: folders.a/b: Invalid key in record`],
    [() => schemaFile({ kinds, folders: { '.': { refuse: true } } }), `${file}: folders..: Invalid key in record`],
    [() => schemaFile({ kinds, folders: { '..': { refuse: true } } }), `${file}: folders...: Invalid key in record`],
    [() => schemaFile({ kinds, folders: { 'a\nb': { refuse: true } } }), `${file}: folders.a\nb: Invalid key in record`],
    [() => put('schema.json', '{"type":"test","version":2,"kinds":{},"views":{},"folders":{"__proto__":{"refuse":true}}}'), `${file}: forbidden key: "__proto__"`],
    [() => put('schema.json', '{"type":"test","version":2,"kinds":{"__proto__":123},"views":{}}'), `${file}: forbidden key: "__proto__"`],
    [() => schemaFile({ kinds: { ...kinds, b: { prefix: 'a', heading: 'B', form: 'dated' } } }), `${file}: the kinds achievement and b have one prefix: a`],
    [() => schemaFile({ kinds: { achievement: { prefix: 'a', heading: 'Wins ', form: 'dated' } } }), `${file}: the kind achievement has a heading that does not round-trip in Markdown: "Wins "`],
    [() => schemaFile({ kinds: { achievement: { prefix: 'a', heading: 'Wins ##', form: 'dated' } } }), `${file}: the kind achievement has a heading that does not round-trip in Markdown: "Wins ##"`],
    [() => {
      rmSync(file);
      writeFileSync(join(dir, 'real.json'), '{}');
      symlinkSync(join(dir, 'real.json'), file);
    }, `${file} is a symbolic link: make it a file`],
  ];
  for (const [make, message] of cases) {
    make();
    await expect(add(), message).rejects.toThrow(message);
    expect(note('projects/a.md')).toBe('# A\n');
  }
  expect(head()).toBe(before);
});

test('schema.json shipped: the plugin\'s schema.json loads, passes checkSchema and holds second-brain\'s kinds, views, fields and folders', () => {
  withSchema(vault);
  const schema = loadSchema(vault);
  checkSchema(schema);
  const daily = { path: /^daily\/(\d{4}-\d{2}-\d{2})\.md$/, date: true, label: 'a daily note, daily/<YYYY-MM-DD>.md' };
  const viewLine = /^- (?!\[.\]).*\(source: .+\)$/;
  const shapes = Object.fromEntries(Object.entries(schema.kinds).map(([name, { fields, required, ...shape }]) => [name, shape]));
  expect(shapes).toEqual({
    task: { prefix: 't', heading: 'Tasks', form: 'checkbox' },
    commitment: { prefix: 'c', heading: 'Commitments', form: 'checkbox' },
    decision: { prefix: 'd', heading: 'Decisions', form: 'optionally dated' },
    log: { prefix: 'l', heading: 'Log', form: 'dated' },
    achievement: { prefix: 'a', heading: 'Wins', form: 'dated' },
    claim: { prefix: 'k', heading: 'Claims', form: 'fields' },
    meeting: {
      prefix: 'm', heading: 'Meetings',
      meeting: { level: 3, folder: 'daily', title: /^\d\d:\d\d \S/, form: 'HH:MM title', read: /^(\d{2}:\d{2}) (.*?)(?: \^([A-Za-z0-9-]+))?$/ },
    },
  });
  expect(schema.views).toEqual({
    Review: { notes: daily, line: /^(|### [^\s#].*|- .*)$/, place: { at: 'end' } },
    Health: { notes: daily, line: /^- .*$/, place: { under: ['## Review', '### Health'] } },
    'Working with': {
      notes: { path: /^people\/(?:[^/]+\/)?[^/]+\.md$/, label: 'a people note' }, line: viewLine,
      place: { under: ['## Working with'] },
    },
  });
  expect(schema.kinds.achievement).toMatchObject({
    fields: { seen: 'list', scope: ['self', 'team', 'org', 'company'], evidence: ['measured', 'observed', 'claimed'], criterion: 'list', goal: 'text' },
    required: ['kind'],
  });
  expect([schema.refused, schema.forgettable]).toEqual([[], 'people']);
  mkdirSync(join(dir, 'elsewhere'));
  symlinkSync(join(dir, 'elsewhere'), join(vault, 'People'));
  expect(() => schema.guard(vault)).toThrow('the people folder People/ of the vault is a symbolic link: make it a folder');
});

test('schema.json forgettable: a forget takes a note of its folder only, and a vault without one forgets none', async () => {
  put('people/Sam Lee.md', '# Sam Lee\n');
  put('contacts/Ana Wu.md', '# Ana Wu\n');
  schemaFile({ kinds: log, folders: { contacts: { forgettable: true, noSymlink: true } } });
  commitAll();
  await expect(previewForget(home, vault, 'people/Sam Lee.md', options)).rejects.toThrow('a forget takes a person note of contacts/: people/Sam Lee.md');
  expect((await forgetPerson(home, vault, 'contacts/Ana Wu.md', options)).delete).toBe('contacts/Ana Wu.md');
  expect(git('log', '-1', '--format=%s', '--name-status')).toBe('test: forget a person\n\nD\tcontacts/Ana Wu.md\n');
  schemaFile({ kinds: log });
  await expect(previewForget(home, vault, 'people/Sam Lee.md', options)).rejects.toThrow('the vault\'s schema.json names no forgettable folder: people/Sam Lee.md');
  expect(note('people/Sam Lee.md')).toBe('# Sam Lee\n');
});

test('schema.json daily preflight: applyPlan rejects missing Review view or refused daily folder before writing or archiving', async () => {
  put('rules.md', '# Rules\n');
  put('inbox/a.txt', 'hello\n');
  const plan = { files: [{ file: 'a.txt', source: 'file a.txt 2026-12-14', add: [{ note: 'projects/a.md', heading: 'Log', lines: ['- 2026-12-14 Filed'] }] }] };
  const runPlan = async () => {
    for await (const _ of applyPlan(home, vault, plan, '2026-12-14', options)) { /* consume */ }
  };
  // Missing Review view stops before writing projects/a.md or archiving inbox/a.txt.
  schemaFile({ kinds: log });
  commitAll();
  await expect(runPlan()).rejects.toThrow('no view under the heading Review');
  expect([note('projects/a.md'), existsSync(join(vault, 'inbox/a.txt'))]).toEqual(['# A\n', true]);
  // Refused daily folder stops before writing projects/a.md or archiving inbox/a.txt.
  schemaFile({
    kinds: log,
    views: { Review: { notes: { path: '^daily/(\\d{4}-\\d{2}-\\d{2})\\.md$', date: true, label: 'a daily note' }, line: '.*', place: { at: 'end' } } },
    folders: { daily: { refuse: true } },
  });
  await expect(runPlan()).rejects.toThrow('daily/2026-12-14.md lands in daily/, a folder the vault\'s schema.json refuses writes to');
  expect([note('projects/a.md'), existsSync(join(vault, 'inbox/a.txt'))]).toEqual(['# A\n', true]);
});

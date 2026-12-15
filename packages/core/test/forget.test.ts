import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { forgetPerson, type ForgetInput, previewForget } from '../src/forget.ts';
import { append, read, RuleError, type VaultEvent } from '../src/gateway.ts';
import { ShapeError } from '../src/ops.ts';
import { TokenError } from '../src/token.ts';

// A scratch config folder and vault per test, with the crm pack on, and a git identity of their own.
let dir: string;
let vault: string;
let home: string;
const options = { client: 'test' };
const date = '2026-12-15';
const person = 'people/Sam Lee.md';

const config = (data: Record<string, unknown>) => writeFileSync(join(home, 'config.json'), JSON.stringify({ vault, ...data }));
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'forget-')));
  vault = join(dir, 'vault');
  home = join(dir, 'home');
  for (const folder of ['people', 'projects', 'daily', 'inbox', 'archive/2026-12-01']) mkdirSync(join(vault, folder), { recursive: true });
  mkdirSync(home);
  config({ templates: ['crm'], consent: { crm: '2026-12-01' } });
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('HOME', dir);
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Test');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
  }
  put(person, '---\naliases: [Sammy]\nconsent: 2026-12-01\n---\n# Sam Lee\n\n## Log\n- 2026-12-01 Started (source: chat)\n');
  put('people/Riya Patel.md', '---\naliases: [Riya]\n---\n# Riya Patel\n');
});
afterEach(() => {
  vi.unstubAllEnvs();
  chmodSync(join(vault, 'people'), 0o755);
  rmSync(dir, { recursive: true, force: true });
});

function put(path: string, text: string) {
  writeFileSync(join(vault, path), text);
}
const at = (path: string) => readFileSync(join(vault, path), 'utf8');
function git(...args: string[]) {
  const result = spawnSync('git', ['-C', vault, ...args], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}
// Every file of the vault with its bytes, .git aside.
function tree() {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(vault, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !path.includes('/.git/')) out[path.slice(vault.length + 1)] = readFileSync(path, 'utf8');
  }
  return out;
}
const audit = () => readFileSync(join(home, 'audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));

// The project note of the main case: a row naming only Sam with a child row, a row naming Sam and Riya, a heading
// naming Sam with a row under it, a first-name-only row, a row of others, and a `people:` list.
const shop = [
  '---', 'people:', '  - "[[Sam Lee]]"', '  - "[[Riya Patel]]"', 'tags: [work]', '---', '# Shop', '', '## Log',
  '- 2026-12-01 Sam Lee shipped the fix (source: chat) ^l1a2b3c', '  - details by Sammy',
  '- 2026-12-02 Met [[people/Sam Lee|Sam]] and Riya Patel [project:: [[shop]]] (source: chat) ^l2b3c4d',
  '- 2026-12-03 Sam said hello (source: chat)', '- 2026-12-04 Shipped v2 (source: chat)', '',
  '### Notes from [Sam](../people/Sam%20Lee.md)', 'under the heading', '', '## Next', 'keep', '',
].join('\n');
const metRiya = '- 2026-12-02 Met Riya Patel [project:: [[shop]]] (source: chat) ^l2b3c4d';
const edits = [{ note: 'projects/shop.md', line: 12, text: metRiya }];
const input = (more: Partial<ForgetInput> = {}): ForgetInput => ({ person, date, edits, ...more });

test('forget token: no token, another vault state or other edits are refused; the token deletes and edits as previewed, once', async () => {
  put('projects/shop.md', shop);
  put('projects/other.md', '# Other\n\n## Log\n- 2026-12-05 Sammy reviewed it (source: chat)\n');
  put(`daily/${date}.md`, `# ${date}\n\n## Log\n- ${date} Called Sam Lee (source: chat)\n`);
  const first = await previewForget(home, vault, input({ edits: [] }), options);
  expect(first.needs).toEqual([{ note: 'projects/shop.md', line: 12, text: shop.split('\n')[11] }]);
  expect(first.token).toBeUndefined();
  const preview = await previewForget(home, vault, input(), options);
  expect(preview.token).toMatch(/^[0-9a-f]{32}$/);
  expect(preview.counts).toEqual({ notes: 4, mentions: 6 });
  expect(preview.delete.map(({ note, line, taken }) => `${note}:${line}${taken ? ' taken' : ''}`)).toEqual([
    `daily/${date}.md:4`, 'projects/other.md:4', 'projects/shop.md:10', 'projects/shop.md:11 taken', 'projects/shop.md:16',
    'projects/shop.md:17 taken', 'projects/shop.md:18 taken',
  ]);
  expect(preview.front).toEqual([{ note: 'projects/shop.md', line: 3, text: '  - "[[Sam Lee]]"' }]);
  expect(preview.kept.unsure).toEqual([{ note: 'projects/shop.md', line: 13, text: '- 2026-12-03 Sam said hello (source: chat)' }]);
  const before = tree();
  await expect(forgetPerson(home, vault, input(), 'f'.repeat(32), options)).rejects.toThrow(TokenError);
  await expect(forgetPerson(home, vault, input({ edits: [{ ...edits[0], text: metRiya.replace('Met', 'Saw') }] }), preview.token!, options))
    .rejects.toThrow(TokenError);
  // A byte outside every planned row binds too.
  put('projects/shop.md', shop.replace('keep', 'kept'));
  await expect(forgetPerson(home, vault, input(), preview.token!, options)).rejects.toThrow(TokenError);
  put('projects/shop.md', shop);
  expect(tree()).toEqual(before);

  const again = await previewForget(home, vault, input(), options);
  const events: VaultEvent[] = [];
  const result = await forgetPerson(home, vault, input(), again.token!, { ...options, onEvent: (event) => events.push(event) });
  expect(result).toMatchObject({ notes: 4, mentions: 6, daily: { note: `daily/${date}.md` } });
  const id = result.daily.id;
  expect(existsSync(join(vault, person))).toBe(false);
  expect(at('projects/shop.md')).toBe([
    '---', 'people:', '  - "[[Riya Patel]]"', 'tags: [work]', '---', '# Shop', '', '## Log', metRiya,
    '- 2026-12-03 Sam said hello (source: chat)', '- 2026-12-04 Shipped v2 (source: chat)', '', '## Next', 'keep', '',
  ].join('\n'));
  expect(at('projects/other.md')).toBe('# Other\n\n## Log\n');
  expect(at(`daily/${date}.md`)).toBe(`# ${date}\n\n## Log\n- ${date} Forgot a person: 4 notes, 6 mentions (source: chat) ^${id}\n`);
  expect(events).toEqual([{ type: 'person.forgotten', count: 6, at: expect.any(String) }]);
  await expect(forgetPerson(home, vault, input(), again.token!, options)).rejects.toThrow(TokenError);
  // The first preview's grant went with the forget.
  expect(readdirSync(join(home, 'tokens'))).toEqual([]);
});

test('forget edit: a row naming others needs a text or an explicit delete; a text that names the person or changes the row is refused', async () => {
  put('projects/shop.md', shop);
  const before = tree();
  const row = (text: string | null, line = 12) => input({ edits: [{ note: 'projects/shop.md', line, text }] });
  for (const [edit, message] of [
    [row(metRiya.replace('Riya Patel', 'Riya Patel and Sammy')), 'still names the person'],
    [row(metRiya.replace('Riya Patel', '[[Sam Lee]]')), 'still names the person'],
    [row(metRiya.replace(' ^l2b3c4d', '')), 'drops its block id ^l2b3c4d'],
    [row(metRiya.replace('(source: chat)', '(source: mail)')), 'changes its source'],
    [row(metRiya.replace('- 2026', '* 2026')), 'changes its marker'],
    [row(metRiya.replace(' [project:: [[shop]]]', '')), 'changes a field'],
    [row(metRiya.replace('Met', 'Met [due:: 2026-12-20]')), 'changes a field'],
    [row('# Met Riya ^l2b3c4d'), 'is no list row'],
    [row('keep it', 20), 'does not name the person surely'],
    [input({ edits: [{ note: 'projects/none.md', line: 1, text: 'x' }] }), 'is for no row the forget changes'],
    [row('- under', 17), 'deletes under a row above it'],
    [row('- 2026-12-03 Said hello (source: chat)', 13), 'does not name the person surely'],
    [row('Notes', 16), 'is no heading of level 3'],
  ] as const) {
    await expect(previewForget(home, vault, edit, options), message).rejects.toThrow(message);
  }
  await expect(previewForget(home, vault, row(metRiya.replace('Met', 'Met\n')), options)).rejects.toThrow(ShapeError);
  put('projects/plain.md', '# Plain\n\nSam Lee and Riya Patel paired.\n> Sam Lee and Riya quoted.\n');
  for (const [line, text] of [[3, '# Riya paired.'], [3, '- Riya paired.'], [3, '---'], [4, 'Riya quoted.']] as const) {
    await expect(previewForget(home, vault, input({ edits: [...edits, { note: 'projects/plain.md', line, text }] }), options))
      .rejects.toThrow('turns a text row into another kind of row');
  }
  rmSync(join(vault, 'projects/plain.md'));
  expect(tree()).toEqual(before);
  // An explicit delete of a row naming others is shown and bound.
  const deleted = await previewForget(home, vault, row(null), options);
  expect(deleted.delete.find((entry) => entry.line === 12)).toEqual({ note: 'projects/shop.md', line: 12, text: shop.split('\n')[11], taken: false, others: true });
  expect(deleted.token).toMatch(/^[0-9a-f]{32}$/);
});

test('forget first name: first-name-only rows and a name another person note shares are unsure and kept, unless --first-name takes them', async () => {
  put('people/Alex Brown.md', '---\naliases: [Sammy]\n---\n# Alex Brown\n');
  put('projects/team.md', '# Team\n\nSam joined.\nSammy reviewed.\nSam Lee left.\n');
  const kept = await previewForget(home, vault, { person, date }, options);
  expect(kept.kept.unsure.map(({ line }) => line)).toEqual([3, 4]);
  expect(kept.delete.map(({ line }) => line)).toEqual([5]);
  // With --first-name a shared name is the person's too; as it names Alex as well, its row needs a text.
  const all = await previewForget(home, vault, { person, date, firstName: true }, options);
  expect(all.kept.unsure).toEqual([]);
  expect(all.needs.map(({ line }) => line)).toEqual([4]);
  expect(all.delete.map(({ line }) => line)).toEqual([3, 5]);
  const drop = { person, date, firstName: true, edits: [{ note: 'projects/team.md', line: 4, text: null }] };
  const token = (await previewForget(home, vault, drop, options)).token!;
  await forgetPerson(home, vault, drop, token, options);
  expect(at('projects/team.md')).toBe('# Team\n\n');
});

test('forget kept: rules.md, inbox/ and archive/ files, other files and front matter other than a people: block are listed and unchanged', async () => {
  put('rules.md', '# Rules\n\n## Your rules\n\n### Sam\nSkip: sam lee\n');
  put('inbox/mail.txt', 'From: Sam Lee\n');
  writeFileSync(join(vault, 'archive/2026-12-01/mail.msg'), Buffer.from('From: Sam Lee', 'utf16le'));
  put('inbox/other.txt', 'From: Riya\n');
  put('projects/Sam Lee photo.png', 'png');
  put('projects/meet.md', '---\npeople: ["[[Sam Lee]]", "[[Riya Patel]]"]\nowner: Sam Lee\n---\n# Meet\n');
  put('projects/pair.md', '---\npeople: Sam Lee, Riya Patel\n---\n# Pair\n');
  put('projects/Sam Lee interview.md', '# Interview\n');
  const preview = await previewForget(home, vault, { person, date }, options);
  expect(preview.kept.rules.map(({ line }) => line)).toEqual([5, 6]);
  expect(preview.kept.files).toEqual(['archive/2026-12-01/mail.msg', 'inbox/mail.txt', 'projects/Sam Lee interview.md', 'projects/Sam Lee photo.png']);
  expect(preview.kept.front).toEqual([
    { note: 'projects/meet.md', line: 2, text: 'people: ["[[Sam Lee]]", "[[Riya Patel]]"]' }, { note: 'projects/meet.md', line: 3, text: 'owner: Sam Lee' },
    { note: 'projects/pair.md', line: 2, text: 'people: Sam Lee, Riya Patel' },
  ]);
  const before = tree();
  await forgetPerson(home, vault, { person, date }, preview.token!, options);
  const after = tree();
  for (const path of ['rules.md', 'inbox/mail.txt', 'inbox/other.txt', 'projects/meet.md', 'projects/pair.md', 'projects/Sam Lee interview.md', 'projects/Sam Lee photo.png']) {
    expect(after[path]).toBe(before[path]);
  }
  expect(Object.keys(after).filter((path) => !(path in before))).toEqual([`daily/${date}.md`]);
});

test('forget audit: one commit without a name or path deletes the note from the index, a staged path stays staged, and the audit line holds counts', async () => {
  put('projects/shop.md', shop);
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  put('projects/staged.md', '# Staged\n');
  git('add', 'projects/staged.md');
  const preview = await previewForget(home, vault, input(), options);
  const result = await forgetPerson(home, vault, input(), preview.token!, options);
  const subject = git('log', '-1', '--format=%s').trim();
  expect(subject).toBe(`test: forget a person in 2 notes, 4 mentions, ${result.daily.id}`);
  expect(git('show', '--name-status', '--format=', 'HEAD').trim().split('\n').sort())
    .toEqual(['A\tdaily/2026-12-15.md', 'D\tpeople/Sam Lee.md', 'M\tprojects/shop.md']);
  expect(git('status', '--porcelain').trim()).toBe('A  projects/staged.md');
  const [line] = audit();
  expect(line).toEqual({ at: expect.any(String), client: 'test', op: 'forget', ids: [result.daily.id], notes: 2, mentions: 4, commit: git('rev-parse', 'HEAD').trim() });
  expect(readFileSync(join(home, 'audit.jsonl'), 'utf8')).not.toMatch(/sam|riya|people|shop/i);
});

test('forget commits only its result: the person\'s uncommitted text and an untracked person note never enter history', async () => {
  put('projects/shop.md', shop);
  git('init', '-q', '-b', 'main');
  git('add', 'projects/shop.md');
  git('commit', '-q', '-m', 'start');
  // The person note is untracked; the project note has an uncommitted line naming the person.
  put('projects/shop.md', `${shop}- 2026-12-05 Sam Lee told me the secret plan (source: chat)\n`);
  const edit = [...edits, { note: 'projects/shop.md', line: 21, text: null }];
  const preview = await previewForget(home, vault, input({ edits: edit }), options);
  await forgetPerson(home, vault, input({ edits: edit }), preview.token!, options);
  expect(git('log', '--format=%s').trim().split('\n')).toHaveLength(2);
  expect(git('show', '--name-status', '--format=', 'HEAD').trim().split('\n').sort()).toEqual(['A\tdaily/2026-12-15.md', 'M\tprojects/shop.md']);
  const blobs = git('rev-list', '--all', '--objects').trim().split('\n').map((line) => line.split(' ')[0]);
  const texts = blobs.map((sha) => spawnSync('git', ['-C', vault, 'cat-file', '-p', sha], { encoding: 'utf8' }).stdout);
  expect(texts.some((text) => text.includes('secret plan') || text.includes('# Sam Lee'))).toBe(false);
  expect(audit()[0]).toMatchObject({ op: 'forget', commit: git('rev-parse', 'HEAD').trim() });
});

test('forget refused: a label note, a path outside people/, a linked person note, a note that is not UTF-8', async () => {
  put('people/team.md', '# Team\n');
  put('projects/shop.md', shop);
  const before = tree();
  for (const [path, message] of [['people/team.md', 'a person note of people/'], ['projects/shop.md', 'a person note of people/'],
    ['people/../projects/shop.md', 'a person note of people/']] as const) {
    await expect(previewForget(home, vault, { person: path, date }, options)).rejects.toThrow(message);
  }
  symlinkSync(join(vault, person), join(vault, 'people/Link.md'));
  await expect(previewForget(home, vault, { person: 'people/Link.md', date }, options)).rejects.toThrow('people/Link.md is a symbolic link');
  rmSync(join(vault, 'people/Link.md'));
  writeFileSync(join(vault, 'projects/bad.md'), Buffer.from([0xff, 0xfe, 0x00]));
  await expect(previewForget(home, vault, { person, date }, options)).rejects.toThrow('cannot be read as UTF-8');
  rmSync(join(vault, 'projects/bad.md'));
  expect(tree()).toEqual(before);
});

test('forget consent: forget runs without the crm pack or its consent, and in roles mode', async () => {
  put('projects/team.md', '# Team\n\nSam Lee left.\n');
  for (const data of [{}, { templates: ['crm'] }, { people: 'roles', templates: ['crm'], consent: { crm: '2026-12-01' } }]) {
    config(data);
    const preview = await previewForget(home, vault, { person, date }, options);
    expect(preview.delete).toEqual([{ note: 'projects/team.md', line: 3, text: 'Sam Lee left.', taken: false, others: false }]);
    expect(preview.token).toMatch(/^[0-9a-f]{32}$/);
  }
  await forgetPerson(home, vault, { person, date }, (await previewForget(home, vault, { person, date }, options)).token!, options);
  expect(existsSync(join(vault, person))).toBe(false);
  expect(at('projects/team.md')).toBe('# Team\n\n');
});

test('forget audit: an edit the rules screen refuses writes nothing but a blocked audit line', async () => {
  put('projects/shop.md', shop);
  put('rules.md', '# Rules\n\n## Your rules\n\n### Pay\nSkip line: salary\n');
  const salary = input({ edits: [{ ...edits[0], text: metRiya.replace('Met', 'Met about salary with') }] });
  const before = tree();
  await expect(previewForget(home, vault, salary, options)).rejects.toThrow(RuleError);
  expect(tree()).toEqual(before);
  expect(existsSync(join(home, 'tokens'))).toBe(false);
});

test('forget audit: a delete that fails after the edits landed commits those with their counts, and a pending journal is completed', async () => {
  put('projects/shop.md', shop);
  const preview = await previewForget(home, vault, input(), options);
  chmodSync(join(vault, 'people'), 0o555);
  await expect(forgetPerson(home, vault, input(), preview.token!, options)).rejects.toThrow(/^the forget: 2 of its notes were written but 1 of its notes stayed as they were: EACCES$/);
  chmodSync(join(vault, 'people'), 0o755);
  expect(existsSync(join(vault, person))).toBe(true);
  expect(at('projects/shop.md')).not.toContain('Sam Lee shipped');
  const [line] = audit();
  expect(line).toMatchObject({ op: 'forget', notes: 1, mentions: 4, commit: null, uncommitted: 'no-repository' });

  // A crash after the note writes leaves the journal; the next write completes it from the landed notes.
  const id = line.ids[0];
  writeFileSync(join(home, 'audit.pending'), `${JSON.stringify({ pending: {
    at: '2026-12-15T09:00:00.000Z', client: 'test', op: 'forget', ids: [id], notes: 2, mentions: 4, head: null, uncommitted: 'no-repository',
    written: [{ hash: '0'.repeat(64), ids: [], notes: 1, mentions: 4 }, { hash: '1'.repeat(64), ids: [id], notes: 0, mentions: 0 }],
  } })}\n`);
  await append(home, read(vault, 'projects/shop.md'), [{ kind: 'log', text: '- 2026-12-15 Later (source: chat)' }], options);
  expect(audit()[1]).toEqual({ at: '2026-12-15T09:00:00.000Z', client: 'test', op: 'forget', ids: [id], notes: 0, mentions: 0, commit: null, uncommitted: 'no-repository' });
  expect(existsSync(join(home, 'audit.pending'))).toBe(false);
});

test('forget token: the token of another person, or a note that changes between the preview and the forget, refuses it', async () => {
  const riya = await previewForget(home, vault, { person: 'people/Riya Patel.md', date }, options);
  await expect(forgetPerson(home, vault, { person, date }, riya.token!, options)).rejects.toThrow(TokenError);
  put('projects/shop.md', shop);
  const preview = await previewForget(home, vault, input(), options);
  put('projects/shop.md', `${shop}more\n`);
  await expect(forgetPerson(home, vault, input(), preview.token!, options)).rejects.toThrow(TokenError);
  expect(existsSync(join(vault, person))).toBe(true);
});

test('forget extent: a fence that opens a code block takes the block, and a text row its setext underline', async () => {
  put('projects/code.md', '# Code\n\n```Sam Lee\nx\n```\n\nRiya wrote.\n\nSam Lee\n=======\n\nafter\n');
  // A shorter fence inside a block closes nothing; a block right after another one's closer opens with its fence.
  put('projects/fences.md', '````Sam Lee\nx\n```\ny\n````\n```\na\n```\n```Sam Lee\nb\n```\n\n# After\nkept\n');
  const preview = await previewForget(home, vault, { person, date }, options);
  await forgetPerson(home, vault, { person, date }, preview.token!, options);
  expect(at('projects/code.md')).toBe('# Code\n\n\nRiya wrote.\n\n\nafter\n');
  expect(at('projects/fences.md')).toBe('```\na\n```\n\n# After\nkept\n');
});

// A volume that ignores case, such as the default one of macOS, opens People/ by the path people/.
test.skipIf(!existsSync(tmpdir().toUpperCase()))('forget case: a People/ folder on a volume that ignores case holds the person note, which is deleted, not edited', async () => {
  renameSync(join(vault, 'people'), join(vault, 'People'));
  const preview = await previewForget(home, vault, { person, date }, options);
  expect(preview.delete).toEqual([]);
  await forgetPerson(home, vault, { person, date }, preview.token!, options);
  expect(readdirSync(join(vault, 'People'))).toEqual(['Riya Patel.md']);
});

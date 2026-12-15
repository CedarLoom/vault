import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const pack = (id: string, title: string) => `---\nid: ${id}\ntitle: ${title}\nsummary: The ${title} pack.\nsetup: on\n---\n\n## When\n`;
// A note's text without the block ids the core gives its record lines.
const bare = (text: string) => text.replace(/ \^[a-z][0-9a-z]{6}$/gm, '');

// A scratch HOME with a vault at ~/brain and a plugin folder holding core.md, tools.json and three packs, so the tests
// own the pack files. With the crm pack on, the user agreed to people notes in 2020.
function scratch(templates: string[] = [], thresholds = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'second-brain-')));
  dirs.push(home);
  const plugin = join(home, 'plugin');
  mkdirSync(join(plugin, 'templates'), { recursive: true });
  cpSync(join(root, 'templates/core.md'), join(plugin, 'templates/core.md'));
  cpSync(join(root, 'tools.json'), join(plugin, 'tools.json'));
  writeFileSync(join(plugin, 'templates/crm.md'), pack('crm', 'People'));
  writeFileSync(join(plugin, 'templates/focus.md'), pack('focus', 'Focus'));
  writeFileSync(join(plugin, 'templates/wins.md'), pack('wins', 'Wins'));
  // No git identity, so init starts no repository and the run writes no commit, on every machine.
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tuseConfigOnly = true\n');
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', ...(process.env.TZ && { TZ: process.env.TZ }) };
  const sbRun = (args: string[]) => spawnSync(process.execPath, [sb, ...args], { env, encoding: 'utf8' });
  assert.equal(sbRun(['init', '--vault', '~/brain']).status, 0);
  writeFileSync(join(home, '.config/second-brain/config.json'), JSON.stringify({ vault: '~/brain', thresholds, templates, ...(templates.includes('crm') && { consent: { crm: '2020-01-01' } }) }));
  const vault = join(home, 'brain');
  const planFile = join(home, 'plan.json');
  // A yes and an undo run with --yes after their preview, as an agent runs them after the user's yes.
  const confirmed = (args: string[]) => {
    const preview = sbRun(args);
    return preview.status === 0 ? sbRun([...args, '--yes']) : preview;
  };
  const health = () => sbRun(['health', '--dir', plugin]);
  const answer = (id: string, value: 'yes' | 'no') => (value === 'no' ? sbRun(['answer', id, 'no', '--dir', plugin]) : confirmed(['answer', id, 'yes', '--dir', plugin]));
  const undo = (id: string) => confirmed(['undo', id]);
  const daily = (command: 'duplicates' | 'transcripts') => sbRun(['daily', command]);
  const apply = (plan: unknown) => {
    writeFileSync(planFile, JSON.stringify(plan));
    return sbRun(['daily', 'apply', planFile, '--dir', plugin]);
  };
  const weekly = (plan: unknown) => {
    writeFileSync(planFile, JSON.stringify(plan));
    return sbRun(['daily', 'weekly', planFile]);
  };
  const at = (p: string) => join(vault, p);
  const readNote = (p: string) => bare(readFileSync(at(p), 'utf8'));
  return { home, vault, plugin, at, readNote, apply, weekly, health, answer, undo, daily };
}

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const pointer = 'session-2026-12-06T17-30-00-000Z-claude-code-s1.json';

// The plan the agent writes after reading the fixture inbox: core shapes, a line of the wins pack, its review and a conflict.
const plan = {
  files: [
    {
      file: 'billing.eml',
      source: 'mail 2026-12-05 "Billing draft"',
      add: [
        { note: 'projects/billing.md', heading: 'Tasks', lines: ['- [ ] Send the billing draft to Riya [due:: 2020-01-02]'] },
        { note: 'projects/billing.md', heading: 'Wins', lines: ['- Billing draft done [kind:: delivery]'] },
      ],
      meetings: [
        { date: '2020-01-05', time: '09:30', title: 'Billing sync', lines: ['- Sam asked for the draft'] },
        { date: '2020-01-05', time: '14:00', title: 'Billing review', lines: ['- Sam asked for the draft'] },
      ],
    },
    {
      file: 'staging.eml',
      source: 'mail 2026-12-06 "Staging access"',
      add: [
        { note: 'projects/billing.md', heading: 'Decisions', lines: ['- The billing page launches in March [status:: accepted]'] },
        { note: 'projects/billing.md', heading: 'Log', lines: ['- 2026-12-06 Riya may need staging access'] },
      ],
    },
    {
      file: pointer,
      source: 'session web-shop 2026-12-06',
      add: [{ note: 'projects/web-shop.md', heading: 'Tasks', lines: ['- [ ] Add the checkout tests'] }],
      fixes: [{ slug: 'checkout-timeout', error: 'Error: ETIMEDOUT checkout', lines: ['- Raise the client timeout to 30 s'] }],
    },
    // A due marker in the source is not the task's due date.
    { file: '.meeting.txt', source: 'file .meeting.txt \u{1F4C5} 2020-01-03', add: [{ note: 'projects/web-shop.md', heading: 'Tasks', lines: ['- [ ] Book the room'] }] },
  ],
  review: { wins: ['  - Billing draft done (source: [billing](<../projects/billing.md>))'] },
  conflicts: [{ note: 'projects/web-shop.md', rule: 'Customer data stays out of notes' }],
};

test('two mails and a session pointer give project notes, a meeting, a fix, archive moves and the review', () => {
  // Thresholds the source dates of the fixture stay below for years.
  const { at, apply, readNote } = scratch(['wins', 'focus'], { undatedTaskDays: 36500 });
  const day = today();
  writeFileSync(at('rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### No notes from #payroll\nSkip: #payroll\n');
  writeFileSync(at('inbox/billing.eml'), 'From: Sam Lee <sam@example.com>\nDate: Sat, 5 Dec 2026 09:00:00 +0100\nSubject: Billing draft\n\nPlease send the draft to Riya by January 2.\n');
  writeFileSync(at('inbox/staging.eml'), 'From: Riya Patel <riya@example.com>\nDate: Sun, 6 Dec 2026 10:00:00 +0100\nSubject: Staging access\n\nThe page launches in March. I may need staging access.\n');
  writeFileSync(at(`inbox/${pointer}`), JSON.stringify({ agent: 'claude-code', project: 'web-shop', session_id: 's1', transcript_path: null, ended_at: '2026-12-06T17:30:00.000Z' }));
  writeFileSync(at('inbox/.meeting.txt'), 'Nothing to keep.\n');
  writeFileSync(at('inbox/Unread.MD'), 'not in the plan');
  writeFileSync(at('inbox/scan.pdf'), 'not read by the daily run');
  mkdirSync(at(`archive/${day}`));
  writeFileSync(at(`archive/${day}/billing.eml`), 'an older mail');
  const billing = [
    '# billing', '', 'The new billing page.', '', '```md', '~~~', '## Tasks', '- [ ] Example [due:: 2020-01-03]', '```', '',
    '## Tasks', '', '- [ ] My own task [due:: 2999-01-01]', '', '### Later', '', '- [/] Someday [due:: 2020-01-01]', '',
    '## Log', '', '- [ ] Stray box [due:: 2020-01-01]', '',
  ];
  writeFileSync(at('projects/billing.md'), billing.join('\n'));
  writeFileSync(at('projects/hr.md'), '# hr\n\nFrom #payroll.\n');

  const r = apply(plan);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^files left in inbox\/: 1$/m);

  assert.equal(readNote('projects/billing.md'), [
    '# billing', '', 'The new billing page.', '', '```md', '~~~', '## Tasks', '- [ ] Example [due:: 2020-01-03]', '```', '',
    '## Tasks', '', '- [ ] My own task [due:: 2999-01-01]',
    '- [ ] Send the billing draft to Riya [due:: 2020-01-02] (source: mail 2026-12-05 "Billing draft")', '',
    '### Later', '', '- [/] Someday [due:: 2020-01-01]', '',
    '## Log', '', '- [ ] Stray box [due:: 2020-01-01]',
    '- 2026-12-06 Riya may need staging access (source: mail 2026-12-06 "Staging access")', '',
    '## Wins', '', '- Billing draft done [kind:: delivery] (source: mail 2026-12-05 "Billing draft")', '',
    '## Decisions', '', '- The billing page launches in March [status:: accepted] (source: mail 2026-12-06 "Staging access")', '',
  ].join('\n'));
  assert.equal(readNote('projects/web-shop.md'),
    '# web-shop\n\n## Tasks\n\n- [ ] Add the checkout tests (source: session web-shop 2026-12-06)\n- [ ] Book the room (source: file .meeting.txt \u{1F4C5} 2020-01-03)\n');
  assert.equal(readNote('research/fix-checkout-timeout.md'), '# Error: ETIMEDOUT checkout\n\n- Raise the client timeout to 30 s (source: session web-shop 2026-12-06)\n');
  assert.equal(readNote('daily/2020-01-05.md'), [
    '# 2020-01-05', '', '## Meetings', '',
    '### 09:30 Billing sync', '', '- Sam asked for the draft (source: mail 2026-12-05 "Billing draft")', '',
    '### 14:00 Billing review', '', '- Sam asked for the draft (source: mail 2026-12-05 "Billing draft")', '',
  ].join('\n'));

  assert.deepEqual(readdirSync(at('inbox')).sort(), ['Unread.MD', 'scan.pdf']);
  assert.deepEqual(readdirSync(at(`archive/${day}`)).sort(), ['.meeting.txt', 'billing-1.eml', 'billing.eml', pointer, 'staging.eml']);
  assert.equal(readNote(`archive/${day}/billing.eml`), 'an older mail');

  const review = [
    '## Review', '',
    '### Tasks', '',
    '- Overdue 2020-01-01: Someday (source: [billing](<../projects/billing.md>))',
    '- Overdue 2020-01-02: Send the billing draft to Riya (source: [billing](<../projects/billing.md>))', '',
    '### Wins', '', '- Billing draft done (source: [billing](<../projects/billing.md>))', '',
    '### Focus', '', '- None', '',
    '### Visibility chances', '', '- None', '',
    '### Possible rule conflicts', '',
    '- [projects/hr.md](<../projects/hr.md>): No notes from #payroll (source: rules.md)',
    '- [projects/web-shop.md](<../projects/web-shop.md>): Customer data stays out of notes (source: rules.md)', '',
    '### Duplicates', '', '- None', '',
  ].join('\n');
  // The first run of the month runs every check; a second run that day only the daily ones, which find nothing new.
  const daily = '"inbox-processed":0,"inbox-old":0,"conflict-copy":0,"front-matter-broken":0,"front-matter-missing":0,"front-matter-value":0,"duplicate":0,"alias-twice":0,"person-unknown":0,"links":0';
  const health = [
    '', '### Health', '',
    '- Moved: orphan 4 (was 0), task-overdue 3 (was 0).',
    '- Not checked: people in owe, wait and people (crm pack off).',
    `<!-- health {"counts":{${daily},"link-unresolved":0,"orphan":4,"project-stale":0,"task-undated":0,"task-overdue":3,"task-twice":0,"note-long":0,"person-quiet":0}} -->`, '',
  ].join('\n');
  const ok = `\n### Health\n\n- Ok: 8 notes checked, inbox 2 files, nothing for you.\n<!-- health {"counts":{${daily}}} -->\n`;
  assert.equal(readNote(`daily/${day}.md`), `# ${day}\n\n${review}${health}`);

  // A pack line that breaks a rule is left out of the review, and the run says so and goes on; a later run's audit does
  // not flag the earlier reviews' conflicts, which name the rule.
  const payroll = '- Paid through #payroll (source: [billing](<../projects/billing.md>))';
  const dropped = apply({ files: [], review: { wins: [payroll] }, conflicts: plan.conflicts });
  assert.equal(dropped.status, 0);
  assert.equal(dropped.stderr, `sb daily: a line for daily/${day}.md was left out by the rule "No notes from #payroll"\n`);
  const withoutWin = review.replace('- Billing draft done (source: [billing](<../projects/billing.md>))\n', '');
  assert.equal(readNote(`daily/${day}.md`), `# ${day}\n\n${review}${health}\n${withoutWin}${ok}`);
  const again = apply({ files: [], review: { wins: ['- Billing draft done (source: [billing](<../projects/billing.md>))'] }, conflicts: plan.conflicts });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readNote(`daily/${day}.md`), `# ${day}\n\n${review}${health}\n${withoutWin}${ok}\n${review}${ok}`);
});

test('a note written before its archive move fails is printed, and a rerun plans the file as a duplicate, so its lines are not filed again', () => {
  const { vault, at, apply, readNote } = scratch();
  writeFileSync(at('inbox/call.txt'), 'Call Sam.\n');
  const calls = {
    files: [{
      file: 'call.txt',
      source: 'file call.txt 2026-12-06',
      add: [{ note: 'projects/calls.md', heading: 'Tasks', lines: ['- [ ] Call Sam'] }],
      fixes: [{ slug: 'dial-error', error: 'Error: no line', lines: ['- Dial 0 first'] }],
    }],
  };
  chmodSync(join(vault, 'archive'), 0o500);
  const r = apply(calls);
  chmodSync(join(vault, 'archive'), 0o700);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, 'added call.txt to projects/calls.md\nadded call.txt to research/fix-dial-error.md\n');
  assert.ok(existsSync(at('inbox/call.txt')));
  writeFileSync(at('projects/calls.md'), '# calls\n\n## Tasks\n\n- [x] Call Sam (source: file call.txt 2026-12-06) [completion:: 2026-12-07]\n');
  writeFileSync(at('research/fix-dial-error.md'), '# Error: no line\n\n- Dial 0 first (source: file call.txt 2026-12-06)\n- My own note\n');
  // Its hash was stored before the move, so the same plan is refused and the file goes as a duplicate, unread.
  const again = apply(calls);
  assert.equal(again.status, 2);
  assert.equal(again.stderr, 'sb daily: files[0].file holds the content of inbox/call.txt, filed before: plan it as a duplicate: call.txt\n');
  const r2 = apply({ files: [{ file: 'call.txt', duplicate: true }] });
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(!existsSync(at('inbox/call.txt')));
  assert.equal(readNote('projects/calls.md'), '# calls\n\n## Tasks\n\n- [x] Call Sam (source: file call.txt 2026-12-06) [completion:: 2026-12-07]\n');
  assert.equal(readNote('research/fix-dial-error.md'), '# Error: no line\n\n- Dial 0 first (source: file call.txt 2026-12-06)\n- My own note\n');
});

test('a line whose text another source filed is not added again, unless that row is a closed task or only starts with it', () => {
  const { at, apply, readNote } = scratch();
  const entry = (file) => ({ file, source: `file ${file} 2026-12-06`, add: [
    { note: 'projects/calls.md', heading: 'Tasks', lines: ['- [ ] Call Sam', '- [ ] Book the room', '- [ ] Send the draft', '- [ ] Order chairs'] },
    { note: 'projects/calls.md', heading: 'Log', lines: ['- 2026-12-06 Riya joined'] },
  ] });
  writeFileSync(at('projects/calls.md'), [
    '# calls', '', '## Tasks', '',
    '- [ ] Call Sam back (source: file a.txt 2026-12-05)',
    '- [/] Book the room (source: file a.txt 2026-12-05)',
    '- [x] Send the draft (source: file a.txt 2026-12-05) [completion:: 2026-12-06]',
    '- [-] Order chairs (source: file a.txt 2026-12-05)', '',
    '## Log', '', '- 2026-12-06 Riya joined (source: file a.txt 2026-12-05)', '',
  ].join('\n'));
  writeFileSync(at('inbox/b.txt'), 'b');
  writeFileSync(at('inbox/c.txt'), 'c');
  const r = apply({ files: [entry('b.txt'), entry('c.txt')] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote('projects/calls.md'), [
    '# calls', '', '## Tasks', '',
    '- [ ] Call Sam back (source: file a.txt 2026-12-05)',
    '- [/] Book the room (source: file a.txt 2026-12-05)',
    '- [x] Send the draft (source: file a.txt 2026-12-05) [completion:: 2026-12-06]',
    '- [-] Order chairs (source: file a.txt 2026-12-05)',
    '- [ ] Call Sam (source: file b.txt 2026-12-06)',
    '- [ ] Send the draft (source: file b.txt 2026-12-06)',
    '- [ ] Order chairs (source: file b.txt 2026-12-06)', '',
    '## Log', '', '- 2026-12-06 Riya joined (source: file a.txt 2026-12-05)', '',
  ].join('\n'));
});

test('daily spawn: sb daily apply with a plan whose bad entry follows a good one changes nothing', () => {
  const { at, apply } = scratch(['wins']);
  writeFileSync(at('inbox/a.txt'), 'a');
  writeFileSync(at('inbox/b.txt'), 'b');
  writeFileSync(at('inbox/scan.pdf'), 'pdf');
  writeFileSync(at('research/fix-taken.md'), '# Error: other\n');
  const good = { file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note: 'projects/a.md', heading: 'Log', lines: ['- 2026-12-06 A'] }] };
  const bad = (more) => ({ files: [good, { file: 'b.txt', source: 'file b.txt 2026-12-06', ...more }] });
  const cases = [
    [bad({ add: [{ note: 'people/sam.md', heading: 'Log', lines: ['- 2026-12-06 Sam'] }] }), /crm pack/],
    [bad({ add: [{ note: 'projects/a.md', heading: 'Mentioned', lines: ['- x'] }] }), /heading must be one of/],
    [bad({ add: [{ note: 'daily/2026-12-11.md', heading: 'Weekly status', lines: ['- x'] }] }), /heading must be one of/],
    [{ ...bad({}), weekly: ['- Shipped it'] }, /weekly\[0\] must be/],
    [{ ...bad({}), weekly: ['- Shipped it [kind:: delivery] (source: chat)'] }, /may not hold a \[field::\]/],
    [{ ...bad({}), weekly: Array.from({ length: 21 }, (_, k) => `- Win ${k} (source: chat)`) }, /at most 20/],
    [{ ...bad({}), weekly: ['- Shipped it (kind:: delivery) (source: chat)'] }, /may not hold a \[field::\]/],
    [{ ...bad({}), weekly: ['-  [x] Shipped it (source: chat)'] }, /weekly\[0\] must be/],
    [{ ...bad({}), visibility: ['- Show the win to Riya (source: chat)'] }, /goals\.md/],
    [{ ...bad({}), visibility: ['- Show the win to Riya (source: chat; people/riya.md)'] }, /goals\.md/],
    [bad({ add: [{ note: 'projects/../x.md', heading: 'Log', lines: ['- x'] }] }), /note must be/],
    [bad({ add: [{ note: 'projects/a.md', heading: 'Tasks', lines: ['- x'] }] }), /open task/],
    [bad({ add: [{ note: 'projects/a.md', heading: 'Tasks', lines: ['- [ ] x [due:: 2026-02-30]'] }] }), /due:: 2026-02-30/],
    [bad({ fixes: [{ slug: 'a/b', error: 'E', lines: ['- x'] }] }), /slug/],
    [bad({ fixes: [{ slug: 'taken', error: 'Error: new', lines: ['- x'] }] }), /exists with other text/],
    [{ ...bad({}), review: { focus: ['- x (source: chat)'] } }, /not an active pack/],
    [{ ...bad({}), conflicts: [{ note: '../x.md', rule: 'R' }] }, /inside the vault/],
    [{ ...bad({}), conflicts: [{ note: 'projects/a](x) [b.md', rule: 'R' }] }, /inside the vault/],
    [{ ...bad({}), review: { wins: ['- [ ] x (source: chat)'] } }, /without a checkbox/],
    [bad({ file: 'scan.pdf' }), /is not a/],
  ];
  for (const [p, error] of cases) {
    const r = apply(p);
    assert.equal(r.status, 2, String(error));
    assert.match(r.stderr, error);
    assert.deepEqual(readdirSync(at('inbox')).sort(), ['a.txt', 'b.txt', 'scan.pdf']);
    assert.deepEqual(readdirSync(at('projects')), []);
    assert.deepEqual(readdirSync(at('archive')), []);
    assert.deepEqual(readdirSync(at('daily')), []);
  }
});

test('an unreadable .md folder in projects/ is skipped with a log line so the review still writes', () => {
  const { at, apply, readNote } = scratch();
  const locked = at('projects/locked.md');
  writeFileSync(at('projects/billing.md'), '# billing\n\n## Tasks\n\n- [ ] Send draft [due:: 2020-01-02]\n');
  mkdirSync(locked);
  chmodSync(locked, 0o000);
  const r = apply({ files: [] });
  chmodSync(locked, 0o700);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /projects\/locked\.md/);
  const day = today();
  assert.equal(readNote(`daily/${day}.md`), [
    `# ${day}`, '', '## Review', '',
    '### Tasks', '', '- Overdue 2020-01-02: Send draft (source: [billing](<../projects/billing.md>))', '',
    '### Visibility chances', '', '- None', '',
    '### Possible rule conflicts', '', '- None', '',
    '### Duplicates', '', '- None', '',
    '### Health', '',
    '- Moved: orphan 1 (was 0), task-overdue 1 (was 0).',
    '- Not checked: projects/locked.md (EACCES); people in owe, wait and people (crm pack off).',
    '<!-- health {"counts":{"inbox-processed":0,"inbox-old":0,"conflict-copy":0,"front-matter-broken":0,"front-matter-missing":0,"front-matter-value":0,"duplicate":0,"alias-twice":0,"person-unknown":0,"links":0,"link-unresolved":0,"orphan":1,"project-stale":0,"task-undated":0,"task-overdue":1,"task-twice":0,"note-long":0,"person-quiet":0}} -->', '',
  ].join('\n'));
});

test('a broken symlink at daily/<date>.md is refused and writes nothing outside the vault', () => {
  const { home, at, apply } = scratch();
  const outside = join(home, 'outside.md');
  symlinkSync(outside, at(`daily/${today()}.md`));
  const r = apply({ files: [] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /symbolic link/);
  assert.equal(existsSync(outside), false);
});

test('files in inbox/<project>/ and inbox/general/ file and archive by their folder, and a project folder files into its note alone', () => {
  // General/ in any case is general/, and a name stored decomposed (NFD) is found under its composed (NFC) form.
  const { home, at, apply, readNote } = scratch();
  const day = today();
  for (const d of ['inbox/web-shop/deeper', 'inbox/General', 'inbox/skipped']) mkdirSync(at(d), { recursive: true });
  mkdirSync(join(home, 'outside'));
  writeFileSync(join(home, 'outside/p.txt'), 'outside');
  symlinkSync(join(home, 'outside'), at('inbox/linked'));
  for (const f of ['web-shop/a.txt', 'web-shop/left.txt', 'web-shop/deeper/d.txt', 'web-shop/Cafe\u0301.txt', 'General/b.txt', 'skipped/x.txt', 'c.txt']) writeFileSync(at(`inbox/${f}`), f);
  const tree = () => ['', 'web-shop', 'web-shop/deeper', 'General', 'skipped'].map((d) => readdirSync(at(`inbox/${d}`)).sort());
  const before = tree();
  const entry = (file, note) => ({ file, source: `file ${file.split('/').pop()} 2026-12-06`, add: [{ note, heading: 'Log', lines: [`- 2026-12-06 ${file}`] }] });

  for (const [file, error] of [['web-shop/a.txt', /files into projects\/web-shop\.md/], ['skipped/x.txt'], ['web-shop/deeper/d.txt'], ['web-shop/../c.txt'], ['linked/p.txt']]) {
    const r = apply({ files: [entry('c.txt', 'projects/billing.md'), entry(file, 'projects/billing.md')] });
    assert.equal(r.status, 2, file);
    assert.match(r.stderr, error ?? /is not a .* file in inbox\/ or one of its folders/);
    assert.deepEqual(tree(), before);
    assert.deepEqual(readdirSync(at('projects')), []);
    assert.equal(readFileSync(join(home, 'outside/p.txt'), 'utf8'), 'outside');
  }

  const files = [entry('web-shop/a.txt', 'projects/web-shop.md'), entry('web-shop/Caf\u00e9.txt', 'projects/web-shop.md'), entry('General/b.txt', 'projects/billing.md'), entry('c.txt', 'projects/billing.md')];
  const r = apply({ files });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^files left in inbox\/: 1$/m);
  assert.equal(readNote('projects/web-shop.md'),
    '# web-shop\n\n## Log\n\n- 2026-12-06 web-shop/a.txt (source: file a.txt 2026-12-06)\n- 2026-12-06 web-shop/Caf\u00e9.txt (source: file Caf\u00e9.txt 2026-12-06)\n');
  assert.deepEqual(readdirSync(at(`archive/${day}`)).sort(), ['General', 'c.txt', 'web-shop']);
  assert.deepEqual(readdirSync(at(`archive/${day}/web-shop`)).map((f) => f.normalize('NFC')).sort(), ['Caf\u00e9.txt', 'a.txt']);
  assert.deepEqual(readdirSync(at(`archive/${day}/General`)), ['b.txt']);
  assert.deepEqual(tree(), [['General', 'linked', 'skipped', 'web-shop'], ['deeper', 'left.txt'], ['d.txt'], [], ['x.txt']]);
});

test('a project folder files into its note as stored, also when the folder and the plan name it in another Unicode form', () => {
  const { at, apply, readNote } = scratch();
  const [nfc, nfd] = ['Caf\u00e9', 'Cafe\u0301'];
  writeFileSync(at(`projects/${nfc}.md`), `# ${nfc}\n`);
  mkdirSync(at(`inbox/${nfd}`));
  writeFileSync(at(`inbox/${nfd}/menu.txt`), 'menu');
  const r = apply({ files: [{ file: `${nfd}/menu.txt`, source: 'file menu.txt 2026-12-06', add: [{ note: `projects/${nfd}.md`, heading: 'Log', lines: ['- 2026-12-06 New menu'] }] }] });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(at('projects')), [`${nfc}.md`]);
  assert.equal(readNote(`projects/${nfc}.md`), `# ${nfc}\n\n## Log\n\n- 2026-12-06 New menu (source: file menu.txt 2026-12-06)\n`);
});

test('a folder whose archive name an earlier run gave to a file archives under a numbered name, and both stay', () => {
  const { at, apply, readNote } = scratch();
  const day = today();
  writeFileSync(at('inbox/x.md'), 'top');
  assert.equal(apply({ files: [{ file: 'x.md', source: 'file x.md 2026-12-06' }] }).status, 0);
  mkdirSync(at('inbox/x.md'));
  writeFileSync(at('inbox/x.md/a.txt'), 'inner');
  const r = apply({ files: [{ file: 'x.md/a.txt', source: 'file a.txt 2026-12-06' }] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote(`archive/${day}/x.md`), 'top');
  assert.equal(readNote(`archive/${day}/x.md-1/a.txt`), 'inner');
});

const win = '- Shipped the billing page (source: [billing](<../projects/billing.md>))';
const chance = '- Show the billing page to Riya Patel, who asked for it (source: [billing](<../projects/billing.md>); goals.md)';

test('the daily run writes the weekly status before the review, and the visibility chances into it', () => {
  const { apply, readNote } = scratch();
  const day = today();
  const r = apply({ files: [], weekly: [win], visibility: [chance] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^weekly status in daily/${day}\\.md\nreview in daily/${day}\\.md\n`));
  assert.equal(readNote(`daily/${day}.md`), [
    `# ${day}`, '', '## Weekly status', '', win, '',
    '## Review', '', '### Tasks', '', '- None', '', '### Visibility chances', '', chance, '', '### Possible rule conflicts', '', '- None', '',
    '### Duplicates', '', '- None', '',
    '### Health', '', '- Ok: 3 notes checked, inbox empty, nothing for you.',
    '<!-- health {"counts":{"inbox-processed":0,"inbox-old":0,"conflict-copy":0,"front-matter-broken":0,"front-matter-missing":0,"front-matter-value":0,"duplicate":0,"alias-twice":0,"person-unknown":0,"links":0,"link-unresolved":0,"orphan":0,"project-stale":0,"task-undated":0,"task-overdue":0,"task-twice":0,"note-long":0,"person-quiet":0}} -->', '',
  ].join('\n'));
});

test('the weekly command writes only the weekly status, adds a line once and keeps the user\'s text', () => {
  const { at, weekly, readNote } = scratch();
  const day = today();
  writeFileSync(at('inbox/call.txt'), 'Call Sam.\n');
  writeFileSync(at(`daily/${day}.md`), `# ${day}\n\nMy own note.\n`);
  assert.equal(weekly({ files: [{ file: 'call.txt', source: 'file call.txt 2026-12-06' }], weekly: [win] }).status, 2);
  assert.equal(readNote(`daily/${day}.md`), `# ${day}\n\nMy own note.\n`);
  const r = weekly({ weekly: [win] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `weekly status in daily/${day}.md\n`);
  assert.equal(weekly({ weekly: [win, '- Decided to launch in March (source: [billing](<../projects/billing.md>))'] }).status, 0);
  assert.equal(readNote(`daily/${day}.md`),
    `# ${day}\n\nMy own note.\n\n## Weekly status\n\n${win}\n- Decided to launch in March (source: [billing](<../projects/billing.md>))\n`);
  assert.deepEqual(readdirSync(at('inbox')), ['call.txt']);
  assert.deepEqual(readdirSync(at('archive')), []);
  // The limit holds for the whole section, and an empty draft adds no "- None" to it.
  const more = Array.from({ length: 19 }, (_, k) => `- Win ${k} (source: chat)`);
  assert.match(weekly({ weekly: more }).stderr, /would hold 21 weekly status lines/);
  assert.deepEqual([weekly({ weekly: [] })].map((r) => [r.status, r.stdout]), [[0, '']]);
  assert.equal(weekly([win]).status, 2);
  assert.equal(readNote(`daily/${day}.md`),
    `# ${day}\n\nMy own note.\n\n## Weekly status\n\n${win}\n- Decided to launch in March (source: [billing](<../projects/billing.md>))\n`);
  // A line that breaks a rule stays out, and stderr names the rule, not the line.
  writeFileSync(at('rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Clients\nSkip: acmecorp\n');
  const dropped = weekly({ weekly: ['- Shipped for acmecorp (source: chat)', '- Shipped the export (source: chat)'] });
  assert.deepEqual([dropped.status, dropped.stdout, dropped.stderr], [0, `weekly status in daily/${day}.md\n`,
    `sb daily: a line for daily/${day}.md was left out by the rule "Clients"\n`]);
  assert.equal(readNote(`daily/${day}.md`), `# ${day}\n\nMy own note.\n\n## Weekly status\n\n${win}\n` +
    '- Decided to launch in March (source: [billing](<../projects/billing.md>))\n- Shipped the export (source: chat)\n');
});

test('a daily run whose weekly status would pass the limit moves no file', () => {
  const { at, apply, readNote } = scratch();
  const day = today();
  const full = Array.from({ length: 20 }, (_, k) => `- Win ${k} (source: chat)`);
  writeFileSync(at(`daily/${day}.md`), `# ${day}\n\n## Weekly status\n\n${full.join('\n')}\n`);
  writeFileSync(at('inbox/a.txt'), 'a');
  const r = apply({ files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note: 'projects/a.md', heading: 'Log', lines: ['- 2026-12-06 A'] }] }], weekly: [win] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /would hold 21/);
  assert.deepEqual(readdirSync(at('inbox')), ['a.txt']);
  assert.deepEqual(readdirSync(at('projects')), []);
  // A section the user grew past the limit takes a run that adds nothing.
  writeFileSync(at(`daily/${day}.md`), `# ${day}\n\n## Weekly status\n\n${full.join('\n')}\n${win}\n`);
  assert.equal(apply({ files: [], weekly: [win] }).status, 0);
  // A line the section or an earlier line of the run holds from another source adds nothing and counts toward no limit.
  writeFileSync(at(`daily/${day}.md`), `# ${day}\n\n## Weekly status\n\n${full.slice(0, 19).join('\n')}\n`);
  const again = apply({ files: [], weekly: ['- Win 3 (source: mail 2026-12-01 x)', '- Win 20 (source: chat)', '- Win 20 (source: mail 2026-12-02 y)'] });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readNote(`daily/${day}.md`).split('\n\n## Review')[0], `# ${day}\n\n## Weekly status\n\n${full.slice(0, 19).join('\n')}\n- Win 20 (source: chat)`);
});

test('a plan with weekly null writes no weekly status, and a people/ note names a person only while the crm pack is on', () => {
  const { apply, readNote } = scratch(['crm']);
  const people = '- Show the billing page to Sam (source: [billing](<../projects/billing.md>); people/sam.md)';
  assert.equal(apply({ files: [], weekly: null, visibility: [people] }).status, 0);
  const text = readNote(`daily/${today()}.md`);
  assert.doesNotMatch(text, /Weekly status/);
  assert.match(text, /### Visibility chances\n\n- Show the billing page to Sam/);
});

test('in roles mode a plan files into the note of a group label and refuses a people/ note of a person', () => {
  const { home, at, apply, readNote } = scratch(['crm']);
  const file = join(home, '.config/second-brain/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), people: 'roles' }));
  writeFileSync(at('inbox/a.txt'), 'a');
  const plan = (note) => ({ files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note, heading: 'Log', lines: ['- 2026-12-06 Asked for the price list'] }] }] });
  const r = apply(plan('people/Sam Lee.md'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /people is "roles", so a people\/ note is one of team, management, customer side, other org: people\/Sam Lee\.md/);
  assert.ok(!existsSync(at('people/Sam Lee.md')));
  // A folder name could be a person's, so a label note in a folder is refused too.
  const folder = apply(plan('people/Sam Lee/team.md'));
  assert.equal(folder.status, 2);
  assert.match(folder.stderr, /people is "roles"/);
  assert.ok(!existsSync(at('people/Sam Lee')));
  assert.equal(apply(plan('people/customer side.md')).status, 0);
  assert.equal(readNote('people/customer side.md'), '---\nconsent: 2020-01-01\n---\n# customer side\n\n## Log\n\n- 2026-12-06 Asked for the price list (source: file a.txt 2026-12-06)\n');
});

test('daily run skips a line: a filed line that holds a likely secret stays out, the rest is filed, and stderr names the note and rule', () => {
  const { at, apply, readNote } = scratch();
  writeFileSync(at('rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n');
  writeFileSync(at('inbox/a.txt'), 'a');
  // Built at run time so no tracked file holds a string that looks like a live token.
  const token = 'ghp_' + 'Zq7Xw3Kp9Rt2Vm5Ny8Lb4Hc6Jd1Fg0SaEq7Xw3'.slice(0, 36);
  const r = apply({ files: [{ file: 'a.txt', source: 'file a.txt 2026-12-06', add: [{ note: 'projects/billing.md', heading: 'Log', lines: [`- 2026-12-06 Deploy with ${token}`, '- 2026-12-06 Sent the invoice'] }] }] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, 'sb daily: a line for projects/billing.md was left out by the rule "secret: GitHub token"\n');
  assert.match(r.stdout, /^added a\.txt to projects\/billing\.md\n/);
  assert.match(readNote('projects/billing.md'), /^# billing\n\n## Log\n\n- 2026-12-06 Sent the invoice \(source: file a\.txt 2026-12-06\)\n$/);
  assert.ok(!existsSync(at('inbox/a.txt')));
});

test('daily run skips a file: a Skip: term in a line of a .msg moves it to inbox/skipped/ whole and files the rest', () => {
  const { vault, at, apply, readNote } = scratch();
  writeFileSync(at('rules.md'), '# Rules\n\n## Employer rules\n\n## Your rules\n\n### Clients\nSkip: acmecorp\n');
  writeFileSync(at('inbox/a.msg'), Buffer.from('Deal notes', 'utf16le'));
  writeFileSync(at('inbox/b.txt'), 'b');
  const r = apply({ files: [
    { file: 'a.msg', source: 'file a.msg 2026-12-06', add: [{ note: 'projects/billing.md', heading: 'Log', lines: ['- 2026-12-06 Called acmecorp', '- 2026-12-06 Agreed the price'] }] },
    { file: 'b.txt', source: 'file b.txt 2026-12-06', add: [{ note: 'projects/billing.md', heading: 'Log', lines: ['- 2026-12-06 Sent the invoice'] }] },
  ] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^added b\.txt to projects\/billing\.md\nskipped a\.msg by the rule "Clients"\narchived b\.txt to archive\/\d{4}-\d{2}-\d{2}\/b\.txt\n/);
  assert.match(readNote('projects/billing.md'), /^# billing\n\n## Log\n\n- 2026-12-06 Sent the invoice \(source: file b\.txt 2026-12-06\)\n$/);
  assert.deepEqual(readdirSync(join(vault, 'inbox/skipped')), ['a.msg']);
  assert.match(readFileSync(join(vault, 'skipped.log'), 'utf8'), /^\d{4}-\d{2}-\d{2}\ta\.msg\tClients\n$/);
});

test('an empty weekly status says none', () => {
  const { weekly, readNote } = scratch();
  const day = today();
  assert.equal(weekly({ weekly: [] }).status, 0);
  assert.equal(readNote(`daily/${day}.md`), `# ${day}\n\n## Weekly status\n\n- None\n`);
});

// Noon local time, so the day is 2020-01-01 in every time zone.
const old = new Date(2020, 0, 1, 12);
// A minute ahead: a note that names a file's source changed after the file came in. Linux stamps a file in the same
// clock tick as one written just before it, so the tests set the order.
const ahead = (path) => utimesSync(path, new Date(Date.now() + 60000), new Date(Date.now() + 60000));

// Every file's text under the folder, by path.
function texts(dir, base = dir, out = {}) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) texts(p, base, out);
    else out[p.slice(base.length + 1)] = readFileSync(p, 'utf8');
  }
  return out;
}

test('the Health step makes only its fix, never over a file, asks before a front matter change, leaves a broken block, and undo reverses each for good', () => {
  const { at, apply, vault, readNote, answer, undo } = scratch();
  const day = today();
  writeFileSync(at('inbox/notes.txt'), 'Call Sam.\n');
  utimesSync(at('inbox/notes.txt'), old, old);
  writeFileSync(at('projects/calls.md'), '# calls\n\n## Log\n\n- 2020-01-01 Call Sam (source: file notes.txt 2020-01-01)\n');
  ahead(at('projects/calls.md'));
  mkdirSync(at(`archive/${day}`));
  writeFileSync(at(`archive/${day}/notes.txt`), 'an older file');
  const dated = '---\npeople: []\n---\n# 2020-01-05\n\nMy text.\n';
  writeFileSync(at('daily/2020-01-05.md'), dated);
  writeFileSync(at('projects/broken.md'), '---\nstatus: active\n# Never closed\n');
  // Findings with a question: an old inbox file, a value off the list only by case, and a duplicate person. None changes.
  writeFileSync(at('inbox/scan.pdf'), 'pdf');
  utimesSync(at('inbox/scan.pdf'), old, old);
  writeFileSync(at('projects/billing.md'), '---\nstatus: Active\ndate: 2020-01-01\npeople: []\nproject: billing\nsource: chat\n---\n# billing\n');
  writeFileSync(at('people/Sam Lee.md'), '# Sam Lee\n');
  writeFileSync(at('people/sam-lee.md'), '# sam lee\n');
  // A note below a project folder is no project note: it gets no project key.
  mkdirSync(at('projects/web-shop'));
  writeFileSync(at('projects/web-shop/kickoff.md'), '---\ndate: 2020-01-01\n---\n# kickoff\n');
  const before = texts(vault);

  const r = apply({ files: [] });
  assert.equal(r.status, 0, r.stderr);
  const after = texts(vault);
  assert.deepEqual(Object.keys(after).filter((p) => after[p] !== before[p]).sort(), [`archive/${day}/notes-1.txt`, `daily/${day}.md`]);
  assert.deepEqual(Object.keys(before).filter((p) => !(p in after)), ['inbox/notes.txt']);
  assert.equal(after[`archive/${day}/notes.txt`], 'an older file');
  assert.equal(after[`archive/${day}/notes-1.txt`], 'Call Sam.\n');
  assert.equal(after['daily/2020-01-05.md'], dated);
  const moved = `- Done H-893b9c55: moved "inbox/notes.txt" to "archive/${day}/notes-1.txt"`;
  const block = after[`daily/${day}.md`].split('### Health\n\n')[1].split('\n');
  assert.deepEqual(block.slice(0, 3), [
    '- Moved: inbox-old 1 (was 0), front-matter-broken 1 (was 0), front-matter-missing 6 (was 0), front-matter-value 1 (was 0), duplicate 1 (was 0), orphan 5 (was 0).', moved,
    '- Ask H-bf621042: Archive inbox/scan.pdf, unchanged since 2020-01-01? Answer "H-bf621042 yes" or "H-bf621042 no".',
  ]);
  assert.ok(block.includes('- Ask H-e08afbaa: Add "date: 2020-01-05" to the front matter of daily/2020-01-05.md? Answer "H-e08afbaa yes" or "H-e08afbaa no".'));
  const yes = answer('H-e08afbaa', 'yes');
  assert.equal(yes.status, 0, yes.stderr);
  assert.equal(readNote('daily/2020-01-05.md'), '---\npeople: []\ndate: 2020-01-05\n---\n# 2020-01-05\n\nMy text.\n');
  assert.match(readNote(`daily/${day}.md`), /\n- H-e08afbaa: yes\n- Done H-e08afbaa: added "date: 2020-01-05" to "daily\/2020-01-05\.md"\n/);

  for (const id of ['H-893b9c55', 'H-e08afbaa']) {
    const u = undo(id);
    assert.equal(u.status, 0, u.stderr);
  }
  assert.equal(readNote('inbox/notes.txt'), 'Call Sam.\n');
  assert.equal(statSync(at('inbox/notes.txt')).mtimeMs, old.getTime());
  assert.equal(existsSync(at(`archive/${day}/notes-1.txt`)), false);
  assert.equal(readNote('daily/2020-01-05.md'), dated);
  assert.match(readNote(`daily/${day}.md`), /\n- H-893b9c55: no\n- H-e08afbaa: no\n$/);
  assert.match(undo('H-893b9c55').stderr, /not reversed/);

  // Answered no by the undo: the next run makes neither change again.
  assert.equal(apply({ files: [] }).status, 0);
  assert.equal(readNote('inbox/notes.txt'), 'Call Sam.\n');
  assert.equal(readNote('daily/2020-01-05.md'), dated);
  assert.equal(readNote('projects/broken.md'), '---\nstatus: active\n# Never closed\n');
});

test('a later run of the week asks three questions, an answer no is never asked again, and a yes merges without deleting', () => {
  // The crm pack's consent lets a merge change people notes.
  const { at, apply, readNote, answer, undo } = scratch(['crm']);
  const day = today();
  for (const f of ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf']) {
    writeFileSync(at(`inbox/${f}`), f);
    utimesSync(at(`inbox/${f}`), old, old);
  }
  const billing = '---\nstatus: Active\ndate: 2020-01-01\npeople: []\nproject: billing\nsource: chat\n---\n# billing\n';
  writeFileSync(at('projects/billing.md'), billing);
  writeFileSync(at('people/Sam Lee.md'), '# Sam Lee\n\nWorks on billing.\n');
  writeFileSync(at('people/sam-lee.md'), '# sam lee\n');
  writeFileSync(at(`daily/${day}.md`), `# ${day}\n\n## Review\n\n### Health\n\n<!-- health {"counts":{}} -->\n`);
  const asks = (text) => text.split('\n').filter((l) => /^- (Ask|\d+ more)/.test(l));

  assert.equal(apply({ files: [] }).status, 0);
  assert.deepEqual(asks(readNote(`daily/${day}.md`)), [
    '- Ask H-584c51be: Archive inbox/a.pdf, unchanged since 2020-01-01? Answer "H-584c51be yes" or "H-584c51be no".',
    '- Ask H-45c37253: Archive inbox/b.pdf, unchanged since 2020-01-01? Answer "H-45c37253 yes" or "H-45c37253 no".',
    '- Ask H-6f5a30f2: Archive inbox/c.pdf, unchanged since 2020-01-01? Answer "H-6f5a30f2 yes" or "H-6f5a30f2 no".',
    '- 3 more questions wait for the first run of the week.',
  ]);

  assert.equal(answer('H-584c51be', 'no').status, 0);
  assert.match(answer('H-584c51be', 'yes').stderr, /H-584c51be is no open question/);
  const yes = answer('H-d5786b62', 'yes');
  assert.equal(yes.status, 0, yes.stderr);
  assert.equal(readNote('projects/billing.md'), billing.replace('status: Active', 'status: active'));
  assert.equal(undo('H-d5786b62').status, 0);
  assert.equal(readNote('projects/billing.md'), billing);

  const merge = answer('H-fde185c5', 'yes');
  assert.equal(merge.status, 0, merge.stderr);
  assert.equal(readNote('people/sam-lee.md'), '---\nmerged_into: "[[Sam Lee]]"\n---\n# sam lee\n');
  assert.equal(readNote('people/Sam Lee.md'), '---\naliases: ["sam-lee"]\n---\n# Sam Lee\n\nWorks on billing.\n');
  const note = readNote(`daily/${day}.md`);
  assert.match(note, /\n- H-584c51be: no\n- H-d5786b62: yes\n- Done H-d5786b62: changed "status: Active" to "status: active" in "projects\/billing.md"\n- H-d5786b62: no\n- H-fde185c5: yes\n/);
  assert.match(note, /\n- Done H-fde185c5: added "---\\naliases: \[\\"sam-lee\\"\]\\n---" to "people\/Sam Lee.md"\n- Done H-fde185c5: added "---\\nmerged_into: \\"\[\[Sam Lee\]\]\\"\\n---" to "people\/sam-lee.md"\n/);

  // The questions answered no stay away; the rest come up.
  assert.equal(apply({ files: [] }).status, 0);
  assert.deepEqual(asks(readNote(`daily/${day}.md`).split('## Review').at(-1)), [
    '- Ask H-45c37253: Archive inbox/b.pdf, unchanged since 2020-01-01? Answer "H-45c37253 yes" or "H-45c37253 no".',
    '- Ask H-6f5a30f2: Archive inbox/c.pdf, unchanged since 2020-01-01? Answer "H-6f5a30f2 yes" or "H-6f5a30f2 no".',
    '- Ask H-9db4bd4e: Archive inbox/d.pdf, unchanged since 2020-01-01? Answer "H-9db4bd4e yes" or "H-9db4bd4e no".',
  ]);

  assert.equal(undo('H-fde185c5').status, 0);
  assert.equal(readNote('people/sam-lee.md'), '# sam lee\n');
  assert.equal(readNote('people/Sam Lee.md'), '# Sam Lee\n\nWorks on billing.\n');
});

test('a yes quotes the links of a front matter key, its Done line adds no link, and undo restores the note', () => {
  const { at, readNote, health, answer, undo } = scratch();
  // A comment row and a blank row inside the block list; the body repeats the unquoted row, which stays as it is.
  const note = '---\npeople:\n  # met at [[Offsite]]\n  - [[Kim]] # c\n\n  - "[[Riya]]"\n---\n# demo\n\n  - [[Kim]] # c\n';
  writeFileSync(at('research/demo.md'), note);
  const report = () => JSON.parse(health().stdout.split('\n')[0]);
  const unresolved = (r) => r.findings.filter((f) => f.check === 'link-unresolved').map((f) => `${f.path} ${f.detail}`);
  const before = report();
  assert.deepEqual(unresolved(before), ['research/demo.md Offsite', 'research/demo.md Kim', 'research/demo.md Riya']);

  const yes = answer('H-f80db2e3', 'yes');
  assert.equal(yes.status, 0, yes.stderr);
  assert.equal(readNote('research/demo.md'), '---\npeople:\n  # met at [[Offsite]]\n  - "[[Kim]]" # c\n\n  - "[[Riya]]"\n---\n# demo\n\n  - [[Kim]] # c\n');
  assert.match(readNote(`daily/${today()}.md`), /\n- Done H-f80db2e3: changed "people:\\n {2}# met at \[\[Offsite\]\]\\n {2}- \[\[Kim\]\] # c\\n\\n {2}- \\"\[\[Riya\]\]\\"" to /);
  // The Done line holds [[Kim]], [[Offsite]] and [[Riya]]: undo data, so neither a new unresolved link nor a higher count.
  const after = report();
  assert.deepEqual(unresolved(after), unresolved(before));
  assert.equal(after.counts.links, before.counts.links);

  assert.equal(undo('H-f80db2e3').status, 0);
  assert.equal(readNote('research/demo.md'), note);
});

test('a daily note that ends inside an open code fence takes no answer and no review, and nothing changes', () => {
  const { at, apply, readNote, answer } = scratch();
  const day = today();
  const billing = '---\nstatus: Active\ndate: 2020-01-01\npeople: []\nproject: billing\nsource: chat\n---\n# billing\n';
  writeFileSync(at('projects/billing.md'), billing);
  const note = `# ${day}\n\n\`\`\`\nnever closed\n`;
  writeFileSync(at(`daily/${day}.md`), note);
  const yes = answer('H-d5786b62', 'yes');
  assert.equal(yes.status, 2);
  assert.match(yes.stderr, /daily\/\d{4}-\d{2}-\d{2}\.md: the new lines would land inside a code fence that never closes/);
  assert.match(apply({ files: [] }).stderr, /daily\/\d{4}-\d{2}-\d{2}\.md ends inside a code fence that never closes/);
  assert.equal(readNote('projects/billing.md'), billing);
  assert.equal(readNote(`daily/${day}.md`), note);
});

test('undo refuses a Done line that leads out of the vault or stands outside the Health block', () => {
  const { home, at, readNote, undo } = scratch();
  const day = today();
  writeFileSync(join(home, 'outside.md'), '---\nkey: x\n---\n');
  writeFileSync(at('projects/a.md'), '---\nkey: x\n---\n');
  writeFileSync(at('projects/b.md'), '# b\n\nBody.\nMore.\n');
  writeFileSync(at(`daily/${day}.md`), [
    `# ${day}`, '', '## Meetings', '', '- Done H-0000000a: added "key: x" to "projects/a.md"', '',
    '## Review', '', '### Health', '', '- Done H-0000000b: added "key: x" to "../outside.md"',
    '- Done H-0000000c: moved "inbox/x" to "archive/../../outside.md"',
    '- Done H-0000000d: added "# b\\n\\nBody." to "projects/b.md"',
    '- Done H-0000000e: changed "status: active\\n---\\nInjected" to "status: active" in "projects/c.md"', '',
  ].join('\n'));
  writeFileSync(at('projects/c.md'), '---\nstatus: active\n---\n# c\n');
  for (const id of ['H-0000000a', 'H-0000000b', 'H-0000000c', 'H-0000000d', 'H-0000000e']) assert.equal(undo(id).status, 2, id);
  assert.equal(readNote('projects/c.md'), '---\nstatus: active\n---\n# c\n');
  assert.equal(readNote('projects/b.md'), '# b\n\nBody.\nMore.\n');
  assert.equal(readFileSync(join(home, 'outside.md'), 'utf8'), '---\nkey: x\n---\n');
  assert.equal(readNote('projects/a.md'), '---\nkey: x\n---\n');
});

test('a check that fires on four runs in a row names the pack whose heading holds its lines', () => {
  const { at, apply, plugin, readNote } = scratch(['commit']);
  writeFileSync(join(plugin, 'templates/commit.md'), `${pack('commit', 'Commitments')}\n## Ingest\n\nAdd the line under \`## Commitments\` of \`projects/<name>.md\`.\n`);
  writeFileSync(at('projects/billing.md'), '# billing\n\n## Commitments\n\n- [ ] Send it [due:: 2020-01-02]\n');
  for (const back of [10, 9, 8]) {
    const d = new Date(Date.now() - back * 864e5 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    writeFileSync(at(`daily/${d}.md`), `# ${d}\n\n## Review\n\n### Health\n\n<!-- health {"counts":{"task-overdue":1}} -->\n`);
  }
  assert.equal(apply({ files: [] }).status, 0);
  assert.match(readNote(`daily/${today()}.md`), /\n- task-overdue found something on 4 runs in a row; its lines sit under ## Commitments \(commit pack\)\.\n/);
});

test('a processed inbox file stays in inbox/ when archive/ leads out of the vault', () => {
  const { home, at, apply, readNote } = scratch();
  writeFileSync(at('inbox/notes.txt'), 'Call Sam.\n');
  utimesSync(at('inbox/notes.txt'), old, old);
  writeFileSync(at('projects/calls.md'), '# calls\n\n## Log\n\n- 2020-01-01 Call Sam (source: file notes.txt 2020-01-01)\n');
  ahead(at('projects/calls.md'));
  mkdirSync(join(home, 'outside'));
  rmSync(at('archive'), { recursive: true });
  symlinkSync(join(home, 'outside'), at('archive'));
  const r = apply({ files: [] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote('inbox/notes.txt'), 'Call Sam.\n');
  assert.deepEqual(readdirSync(join(home, 'outside')), []);
  assert.match(readNote(`daily/${today()}.md`), /\n- Not fixed: H-893b9c55 \(archive\/\d{4}-\d{2}-\d{2} is not a folder inside the vault\)\.\n/);
});

test('a processed file of an inbox folder moves to its archive folder and back, and a file that came in after its source line stays', () => {
  const { at, apply, readNote, undo } = scratch();
  const day = today();
  mkdirSync(at('inbox/web-shop'));
  mkdirSync(at('inbox/general'));
  writeFileSync(at('inbox/web-shop/notes.txt'), 'Call Sam.\n');
  utimesSync(at('inbox/web-shop/notes.txt'), old, old);
  writeFileSync(at('projects/web-shop.md'), '# web-shop\n\n## Log\n\n- 2020-01-01 Call Sam (source: file notes.txt 2020-01-01)\n');
  ahead(at('projects/web-shop.md'));
  writeFileSync(at('research/pasted.md'), `# pasted\n\n- ${day} Pasted (source: file ${day}.md ${day})\n`);
  utimesSync(at('research/pasted.md'), old, old);
  // Saved after the line that names its name and date: another file than the one filed.
  writeFileSync(at(`inbox/general/${day}.md`), 'Pasted later.\n');
  // A file holds the folder's archive name, so the folder archives to web-shop-1/.
  mkdirSync(at(`archive/${day}`));
  writeFileSync(at(`archive/${day}/web-shop`), 'a file');

  const r = apply({ files: [] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote(`archive/${day}/web-shop-1/notes.txt`), 'Call Sam.\n');
  assert.equal(readNote(`archive/${day}/web-shop`), 'a file');
  assert.equal(readNote(`inbox/general/${day}.md`), 'Pasted later.\n');
  assert.match(readNote(`daily/${day}.md`), new RegExp(`\\n- Done H-135ce01d: moved "inbox/web-shop/notes\\.txt" to "archive/${day}/web-shop-1/notes\\.txt"\\n`));

  // Undo makes the folder again when it is gone.
  rmSync(at('inbox/web-shop'), { recursive: true });
  const u = undo('H-135ce01d');
  assert.equal(u.status, 0, u.stderr);
  assert.equal(readNote('inbox/web-shop/notes.txt'), 'Call Sam.\n');
  assert.equal(statSync(at('inbox/web-shop/notes.txt')).mtimeMs, old.getTime());
  assert.deepEqual(readdirSync(at(`archive/${day}/web-shop-1`)), []);
});

test('a file that shares its name and date with one this run filed stays in the inbox', () => {
  const { at, apply, readNote } = scratch();
  const day = today();
  for (const d of ['inbox/web-shop', 'inbox/general']) mkdirSync(at(d), { recursive: true });
  writeFileSync(at('projects/web-shop.md'), '# web-shop\n');
  writeFileSync(at(`inbox/web-shop/${day}.md`), 'Filed.\n');
  writeFileSync(at(`inbox/general/${day}.md`), 'Not filed.\n');
  const r = apply({ files: [{ file: `web-shop/${day}.md`, source: `file ${day}.md ${day}`, add: [{ note: 'projects/web-shop.md', heading: 'Log', lines: [`- ${day} Filed`] }] }] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote(`archive/${day}/web-shop/${day}.md`), 'Filed.\n');
  assert.equal(readNote(`inbox/general/${day}.md`), 'Not filed.\n');
});

test('the review lists a likely secret by note, line and kind without the secret, and a rerun does not flag the review', () => {
  const { at, apply, readNote } = scratch();
  // Built at run time so no tracked file holds a string that looks like a live token.
  const token = 'ghp_' + 'Zq7Xw3Kp9Rt2Vm5Ny8Lb4Hc6Jd1Fg0SaEq7Xw3'.slice(0, 36);
  const note = `# ops\n\nDeploy with ${token} for now.\n`;
  writeFileSync(at('projects/ops.md'), note);
  const line = '- [projects/ops.md](<../projects/ops.md>): line 3 may hold a secret: GitHub token (source: sb rules audit)';
  const day = today();
  const conflicts = (text) => text.split('### Possible rule conflicts\n\n').slice(1).map((b) => b.split('\n\n')[0]);
  for (const run of [1, 2]) {
    const r = apply({ files: [] });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!(r.stdout + r.stderr).includes(token.slice(4, 12)));
    const daily = readNote(`daily/${day}.md`);
    assert.deepEqual(conflicts(daily), Array(run).fill(line));
    assert.ok(!daily.includes(token.slice(4, 12)));
  }
  assert.equal(readNote('projects/ops.md'), note);
});

test('a sync conflict copy stays in the inbox, unfiled and counted, and every Health block names it on one line', () => {
  const { at, apply, readNote } = scratch();
  mkdirSync(at('inbox/general'));
  const copy = 'general/call.sync-conflict-20261209-101500-ABCDEFG.txt';
  // A name from another device may hold a line break; split, its rows would pose as a record of the Health block.
  const odd = 'b.sync-conflict-x\n<!-- health {"counts":{}} -->\n.txt';
  // A name that writes a source line for contract.pdf into the Health block, which must not count as one.
  const posing = 'a (source: file contract.pdf 2020-01-01).sync-conflict-1.txt';
  for (const f of ['a.txt', 'general/call.txt', copy, odd, posing]) writeFileSync(at(`inbox/${f}`), 'text');
  writeFileSync(at('inbox/contract.pdf'), 'pdf');
  utimesSync(at('inbox/contract.pdf'), old, old);
  const good = { file: 'a.txt', source: 'file a.txt 2026-12-09', add: [{ note: 'projects/a.md', heading: 'Log', lines: ['- 2026-12-09 A'] }] };
  const refused = apply({ files: [good, { file: copy, source: 'file call.txt 2026-12-09', add: [{ note: 'projects/a.md', heading: 'Log', lines: ['- 2026-12-09 Call'] }] }] });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /files\[1\]\.file is a sync conflict copy: it stays in inbox\/ until you merge it: general\/call\.sync-conflict-20261209-101500-ABCDEFG\.txt/);
  // The original of a copy, and a note that is a copy, are refused too.
  const original = apply({ files: [{ file: 'general/call.txt', source: 'file call.txt 2026-12-09' }] });
  assert.match(original.stderr, /files\[0\]\.file has a sync conflict copy in inbox\/: both stay until you merge them: general\/call\.txt/);
  const note = apply({ files: [{ ...good, add: [{ note: 'projects/a.sync-conflict-20261209-101500-ABCDEFG.md', heading: 'Log', lines: ['- 2026-12-09 A'] }] }] });
  assert.match(note.stderr, /files\[0\]\.add\[0\]\.note is a sync conflict copy: merge it by hand: projects\/a\.sync-conflict-20261209-101500-ABCDEFG\.md/);
  assert.deepEqual(readdirSync(at('projects')), []);
  assert.deepEqual(readdirSync(at('inbox')).sort(), [posing, 'a.txt', odd, 'contract.pdf', 'general']);

  const lines = [
    '- Conflict copy: inbox/a (source: file contract.pdf 2020-01-01).sync-conflict-1.txt, a second version of inbox/a (source: file contract.pdf 2020-01-01).txt; merge them by hand.',
    '- Conflict copy: inbox/b.sync-conflict-x?<!-- health {"counts":{}} -->?.txt, a second version of inbox/b.txt; merge them by hand.',
    '- Conflict copy: inbox/general/call.sync-conflict-20261209-101500-ABCDEFG.txt, a second version of inbox/general/call.txt; merge them by hand.',
  ];
  const block = () => readNote(`daily/${today()}.md`).split('### Health\n\n').at(-1).split('\n');
  // A marker before an inner extension makes no copy: a note may be named so.
  const draft = 'projects/a (Conflicted copy).draft.md';
  const r = apply({ files: [{ ...good, add: [...good.add, { note: draft, heading: 'Log', lines: ['- 2026-12-09 Draft'] }] }] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readNote(draft), /- 2026-12-09 Draft/);
  assert.match(r.stdout, /files left in inbox\/: 4\n$/);
  assert.equal(readNote(`inbox/${copy}`), 'text');
  assert.deepEqual(block().filter((l) => l.startsWith('- Conflict')), lines);
  // A later run the same day moves no count, and the block still names the copies instead of saying Ok.
  assert.equal(apply({ files: [] }).status, 0);
  const later = block();
  assert.deepEqual(later.filter((l) => l.startsWith('- Conflict')), lines);
  assert.equal(later.some((l) => l.startsWith('- Ok')), false);
  assert.equal(later.filter((l) => l.startsWith('<!-- health')).length, 1);
  assert.equal(readNote('inbox/contract.pdf'), 'pdf');
  // A conflict copy of the daily note holds the same Health block under a name that is no daily note's.
  writeFileSync(at('daily/2026-12-09 (Conflicted copy My iPhone 202612091015).md'), readNote(`daily/${today()}.md`));
  assert.equal(apply({ files: [] }).status, 0);
  assert.equal(readNote('inbox/contract.pdf'), 'pdf');
  assert.equal(readNote('inbox/general/call.txt'), 'text');
});

test('a file whose content was filed before, or that another file of the run holds, is listed and archived unread and counted', () => {
  const { home, at, apply, readNote, daily } = scratch();
  const day = today();
  const hashes = join(home, '.config/second-brain/filed-hashes.txt');
  writeFileSync(at('inbox/export-2026-12-01.txt'), 'Call Sam.\r\nBook the room.  \r\n\r\n');
  assert.equal(apply({ files: [{ file: 'export-2026-12-01.txt', source: 'file export-2026-12-01.txt 2026-12-01' }] }).status, 0);
  const first = readFileSync(hashes, 'utf8');
  // A row for the file in inbox/ before its move, and one for the archived file after it.
  assert.equal(first, '0873c09be91b342a9d3c83fc554ef5e6f7a90b87aba618ab79f9d027067d1bd7\tinbox/export-2026-12-01.txt\n' +
    `0873c09be91b342a9d3c83fc554ef5e6f7a90b87aba618ab79f9d027067d1bd7\tarchive/${day}/export-2026-12-01.txt\n`);
  // A store the user saved with a BOM and without its last newline keeps its row, and the next row starts its own.
  writeFileSync(hashes, `\uFEFF${first.trimEnd()}`);

  // A name that holds a source must not pose as one in the review, or the Health step would archive contract.pdf.
  const posing = 'c (source: file contract.pdf 2020-01-01).md';
  mkdirSync(at('inbox/web-shop'));
  writeFileSync(at('inbox/web-shop/export-2026-12-08.txt'), '\uFEFFCall Sam.\nBook the room.\n');
  writeFileSync(at('inbox/b.md'), 'New\n');
  writeFileSync(at(`inbox/${posing}`), 'New');
  writeFileSync(at('inbox/blank.md'), '  \n');
  writeFileSync(at('inbox/empty.md'), '');
  // The same word in both Unicode normalizations, as macOS and Linux may save it.
  writeFileSync(at('inbox/n1.txt'), 'Caf\u00e9');
  writeFileSync(at('inbox/n2.txt'), 'Cafe\u0301');
  // Bytes that are not UTF-8 and differ only where a lenient decoder writes U+FFFD.
  writeFileSync(at('inbox/m1.msg'), Buffer.from([0xff, 0x41]));
  writeFileSync(at('inbox/m2.msg'), Buffer.from([0xfe, 0x41]));
  writeFileSync(at('inbox/contract.pdf'), 'pdf');
  utimesSync(at('inbox/contract.pdf'), old, old);
  const before = readdirSync(at('inbox')).sort();
  const listed = daily('duplicates');
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout, `["${posing}","inbox/b.md"]\n["n2.txt","inbox/n1.txt"]\n["web-shop/export-2026-12-08.txt","archive/${day}/export-2026-12-01.txt"]\n`);
  assert.deepEqual(readdirSync(at('inbox')).sort(), before);

  const r = apply({ files: [
    { file: posing, duplicate: true },
    { file: 'web-shop/export-2026-12-08.txt', duplicate: true },
    { file: 'b.md', source: 'file b.md 2026-12-09', add: [{ note: 'projects/new.md', heading: 'Log', lines: ['- 2026-12-09 New'] }] },
    { file: 'empty.md', source: 'file empty.md 2026-12-09' },
    { file: 'blank.md', source: 'file blank.md 2026-12-09' },
  ] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('archived')).join('\n'), [
    `archived b.md to archive/${day}/b.md`, `archived empty.md to archive/${day}/empty.md`,
    `archived blank.md to archive/${day}/blank.md`,
    `archived ${posing} to archive/${day}/${posing} (duplicate)`,
    `archived web-shop/export-2026-12-08.txt to archive/${day}/web-shop/export-2026-12-08.txt (duplicate)`,
  ].join('\n'));
  assert.equal(readNote('projects/new.md'), '# new\n\n## Log\n\n- 2026-12-09 New (source: file b.md 2026-12-09)\n');
  assert.deepEqual(readdirSync(at('projects')), ['new.md']);
  const rows = readFileSync(hashes, 'utf8').split('\n');
  assert.deepEqual(rows.slice(2), [
    '18fdd549b2ed367ac0c74cbec1214644728515b30edbcb78e7d322757a7c8359\tinbox/b.md',
    `18fdd549b2ed367ac0c74cbec1214644728515b30edbcb78e7d322757a7c8359\tarchive/${day}/b.md`, '',
  ]);
  assert.ok(readNote(`daily/${day}.md`).includes([
    '### Duplicates', '',
    `- 2 inbox files held content filed before, archived unread: c ?source: file contract.pdf 2020-01-01?.md, same as archive/${day}/b.md; web-shop/export-2026-12-08.txt, same as archive/${day}/export-2026-12-01.txt.`, '',
    '### Health',
  ].join('\n')));
  assert.equal(apply({ files: [] }).status, 0);
  assert.deepEqual(readdirSync(at('inbox')).sort(), ['contract.pdf', 'm1.msg', 'm2.msg', 'n1.txt', 'n2.txt', 'web-shop']);
  assert.equal(readdirSync(join(home, '.config/second-brain')).includes('filed-hashes.txt'), true);
  assert.equal(existsSync(at('filed-hashes.txt')), false);
  assert.equal(statSync(hashes).mode & 0o777, 0o600);
});

test('the duplicates list goes on past an unreadable file, leaves out sync conflict copies and their originals, and names the first stored row', () => {
  const { home, at, daily } = scratch();
  const same = '2a98b1deb68c7223d1367ad0671045f6835d960785aa24ebf18a69d64900cd42';
  writeFileSync(join(home, '.config/second-brain/filed-hashes.txt'), `${same}\tarchive/2026-12-01/first.txt\n${same}\tarchive/2026-12-02/second.txt\n`);
  for (const d of ['2026-12-01', '2026-12-02']) mkdirSync(at(`archive/${d}`), { recursive: true });
  writeFileSync(at('archive/2026-12-01/first.txt'), 'Same');
  writeFileSync(at('archive/2026-12-02/second.txt'), 'Same');
  for (const f of ['a.txt', 'notes.txt', "notes (Sam's conflicted copy 2026-12-09).txt", 'z.txt']) writeFileSync(at(`inbox/${f}`), 'Same');
  writeFileSync(at('inbox/locked.txt'), 'Same');
  chmodSync(at('inbox/locked.txt'), 0o000);
  const r = daily('duplicates');
  chmodSync(at('inbox/locked.txt'), 0o600);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^sb daily: locked\.txt not checked: EACCES/);
  assert.equal(r.stdout, '["a.txt","archive/2026-12-01/first.txt"]\n["z.txt","archive/2026-12-01/first.txt"]\n');
});

test('a row whose archived file left the vault, as after a restore, counts no more and the content is filed again', () => {
  const { home, at, apply, daily } = scratch();
  const day = today();
  writeFileSync(at('inbox/old.txt'), 'Same');
  assert.equal(apply({ files: [{ file: 'old.txt', source: 'file old.txt 2026-12-01' }] }).status, 0);
  writeFileSync(at('inbox/again.txt'), 'Same');
  assert.equal(daily('duplicates').stdout, `["again.txt","archive/${day}/old.txt"]\n`);
  rmSync(at(`archive/${day}/old.txt`));
  const listed = daily('duplicates');
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout, '');
  const r = apply({ files: [{ file: 'again.txt', source: 'file again.txt 2026-12-09' }] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(home, '.config/second-brain/filed-hashes.txt'), 'utf8').split('\n')[3], `2a98b1deb68c7223d1367ad0671045f6835d960785aa24ebf18a69d64900cd42\tarchive/${day}/again.txt`);
});

test('a long run of blanks or line breaks in an inbox file is hashed in linear time', () => {
  const { at, daily } = scratch();
  writeFileSync(at('inbox/blanks.txt'), `${' '.repeat(300000)}x`);
  writeFileSync(at('inbox/breaks.txt'), `${'\n'.repeat(300000)}x`);
  const start = Date.now();
  const r = daily('duplicates');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.ok(Date.now() - start < 10000, `took ${Date.now() - start} ms`);
});

test('a plan that files known content, files one content twice or names a duplicate it cannot back changes nothing', () => {
  const { home, at, apply } = scratch();
  const hashes = join(home, '.config/second-brain/filed-hashes.txt');
  writeFileSync(at('inbox/old.txt'), 'Same\n');
  assert.equal(apply({ files: [{ file: 'old.txt', source: 'file old.txt 2026-12-01' }] }).status, 0);
  const stored = readFileSync(hashes, 'utf8');
  for (const [f, text] of [['good.txt', 'Good'], ['again.txt', 'Same'], ['twin1.txt', 'Twin'], ['twin2.txt', 'Twin'], ['fresh.txt', 'Fresh'], ['blank.txt', ' \n']]) writeFileSync(at(`inbox/${f}`), text);
  const before = readdirSync(at('inbox')).sort();
  const good = { file: 'good.txt', source: 'file good.txt 2026-12-09', add: [{ note: 'projects/p.md', heading: 'Log', lines: ['- 2026-12-09 Good'] }] };
  const filed = (file) => ({ file, source: `file ${file} 2026-12-09` });
  for (const [entries, error] of [
    [[filed('again.txt')], /files\[1\]\.file holds the content of archive\/.*\/old\.txt, filed before: plan it as a duplicate: again\.txt/],
    [[filed('twin1.txt'), filed('twin2.txt')], /files\[2\]\.file holds the same content as twin1\.txt/],
    [[{ file: 'fresh.txt', duplicate: true }], /files\[1\]\.file is no duplicate/],
    [[{ file: 'blank.txt', duplicate: true }], /files\[1\]\.file is no duplicate/],
    [[{ file: 'again.txt', duplicate: false }], /files\[1\] must be \{ "file": "\.\.\.", "duplicate": true \}/],
    [[{ ...filed('again.txt'), duplicate: true }], /files\[1\] must be \{ "file": "\.\.\.", "duplicate": true \}/],
  ]) {
    const r = apply({ files: [good, ...entries] });
    assert.equal(r.status, 2, JSON.stringify(entries));
    assert.match(r.stderr, error);
    assert.deepEqual(readdirSync(at('inbox')).sort(), before);
    assert.deepEqual(readdirSync(at('projects')), []);
    assert.equal(readFileSync(hashes, 'utf8'), stored);
  }
});

test('a file whose move fails stays in the inbox with its duplicate, and its stored hash plans it as a duplicate rather than filing it twice', () => {
  const { home, at, apply, daily, readNote } = scratch();
  const day = today();
  mkdirSync(at('inbox/w'));
  writeFileSync(at('inbox/w/a.txt'), 'Same');
  writeFileSync(at('inbox/d.txt'), 'Same');
  mkdirSync(at(`archive/${day}/w`), { recursive: true });
  chmodSync(at(`archive/${day}/w`), 0o500);
  const r = apply({ files: [{ file: 'd.txt', duplicate: true }, { file: 'w/a.txt', source: 'file a.txt 2026-12-09' }] });
  chmodSync(at(`archive/${day}/w`), 0o700);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /EACCES/);
  assert.doesNotMatch(r.stdout, /archived/);
  assert.deepEqual(readdirSync(at('inbox')).sort(), ['d.txt', 'w']);
  assert.equal(readFileSync(join(home, '.config/second-brain/filed-hashes.txt'), 'utf8'), '2a98b1deb68c7223d1367ad0671045f6835d960785aa24ebf18a69d64900cd42\tinbox/w/a.txt\n');
  assert.equal(daily('duplicates').stdout, '["d.txt","inbox/w/a.txt"]\n["w/a.txt","inbox/w/a.txt"]\n');
  // Archived as a duplicate of its own inbox row, the file gets its archived row, which the review names.
  const again = apply({ files: [{ file: 'd.txt', duplicate: true }, { file: 'w/a.txt', duplicate: true }] });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readFileSync(join(home, '.config/second-brain/filed-hashes.txt'), 'utf8'), '2a98b1deb68c7223d1367ad0671045f6835d960785aa24ebf18a69d64900cd42\tinbox/w/a.txt\n' +
    `2a98b1deb68c7223d1367ad0671045f6835d960785aa24ebf18a69d64900cd42\tarchive/${day}/w/a.txt\n`);
  assert.ok(readNote(`daily/${day}.md`).includes(`- 2 inbox files held content filed before, archived unread: d.txt, same as archive/${day}/w/a.txt; w/a.txt, same as archive/${day}/w/a.txt.`));
});

test('a file put back at the inbox path it was filed from matches its archived copy, and is filed again once that left the vault', () => {
  const { at, apply, daily } = scratch();
  const day = today();
  writeFileSync(at('inbox/old.txt'), 'Same');
  assert.equal(apply({ files: [{ file: 'old.txt', source: 'file old.txt 2026-12-01' }] }).status, 0);
  writeFileSync(at('inbox/old.txt'), 'Same');
  assert.equal(daily('duplicates').stdout, `["old.txt","archive/${day}/old.txt"]\n`);
  rmSync(at(`archive/${day}/old.txt`));
  const listed = daily('duplicates');
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout, '');
  const r = apply({ files: [{ file: 'old.txt', source: 'file old.txt 2026-12-01' }] });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(at(`archive/${day}/old.txt`)));
});

// A plan that files one new inbox file into each named project note's Log.
function filing(at, names, tag) {
  return {
    files: names.map((name) => {
      writeFileSync(at(`inbox/${name}-${tag}.txt`), `${name} ${tag}`);
      return { file: `${name}-${tag}.txt`, source: `file ${name}-${tag}.txt 2026-12-10`, add: [{ note: `projects/${name}.md`, heading: 'Log', lines: [`- 2026-12-10 ${name} ${tag}`] }] };
    }),
  };
}

test('each new project note gets its Tasks embed under Tasks by project in Home.md once, in name order, and no other Home.md changes', () => {
  const { home: dir, at, apply, readNote } = scratch();
  // A missing Home.md stays missing; one without the section, or with it only in a code block, stays as it is.
  const none = apply(filing(at, ['p', 'q#'], 'a'));
  assert.equal(none.status, 0);
  assert.equal(none.stderr, '');
  assert.equal(existsSync(at('Home.md')), false);
  for (const [k, text] of ['# Home\n\n## Tasks\n', '# Home\n\n```\n## Tasks by project\n```\n'].entries()) {
    writeFileSync(at('Home.md'), text);
    const r = apply(filing(at, [`p${k}`], 'a'));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readNote('Home.md'), text);
  }
  // The template's section at the end of the file gets the first entry; a name no link can carry gets none.
  const home = readFileSync(join(root, 'obsidian/Home.md'), 'utf8');
  writeFileSync(at('Home.md'), home);
  let r = apply(filing(at, ['gamma', 'c#'], 'a'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /no Tasks embed of projects\/c#\.md in Home\.md: c# holds a character a link cannot carry, or ends in \.md/);
  assert.equal(readNote('Home.md'), `${home}\n### [[projects/gamma|gamma]]\n\n![[projects/gamma#Tasks]]\n`);
  // A heading written by hand in another link form counts as the project's entry; later text in Home.md stays.
  const kappa = '###  [[kappa.md]]\n\n![[projects/kappa#Tasks]]\n\n### [My lambda](projects/my%20lambda.md)\n\n![[projects/my lambda#Tasks]]\n\n';
  writeFileSync(at('Home.md'), `${readNote('Home.md')}\n${kappa}## Notes\n\nKeep this.\n`);
  r = apply(filing(at, ['beta', 'gamma', 'alpha', 'kappa', 'my lambda', 'Zulu'], 'b'));
  assert.equal(r.status, 0, r.stderr);
  const entry = (n) => `### [[projects/${n}|${n}]]\n\n![[projects/${n}#Tasks]]\n\n`;
  const want = `${home}\n${entry('alpha')}${entry('beta')}${entry('gamma')}${kappa}${entry('Zulu')}## Notes\n\nKeep this.\n`;
  assert.equal(readNote('Home.md'), want);
  // Notes that exist add no entry, also one without an entry, such as p from before Home.md had the section.
  assert.equal(apply(filing(at, ['alpha', 'Zulu', 'p'], 'c')).status, 0);
  assert.equal(readNote('Home.md'), want);
  // A symlinked Home.md is not written through; the run files the new note and goes on.
  const outside = join(dir, 'Home-outside.md');
  writeFileSync(outside, want);
  rmSync(at('Home.md'));
  symlinkSync(outside, at('Home.md'));
  r = apply(filing(at, ['omega'], 'a'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /no Tasks embed of projects\/omega\.md in Home\.md/);
  assert.equal(readFileSync(outside, 'utf8'), want);
  assert.equal(existsSync(at('projects/omega.md')), true);
  assert.equal(existsSync(at('inbox/omega-a.txt')), false);
});

test('an inbox file files into a flat or a folder project note, and the review lists the due tasks of both and of the folder notes', () => {
  const { at, apply, vault, readNote } = scratch(['crm']);
  writeFileSync(at('projects/flat.md'), '# flat\n\n## Tasks\n- [ ] Flat task [due:: 2020-01-02]\n');
  mkdirSync(at('projects/big/designs'), { recursive: true });
  writeFileSync(at('projects/big/big.md'), '# big\n\n## Tasks\n- [ ] Big task [due:: 2020-01-03]\n');
  writeFileSync(at('projects/big/designs/cart.md'), '# cart\n\n## Tasks\n- [ ] Cart task [due:: 2020-01-04]\n');
  writeFileSync(at('Home.md'), '# Home\n\n## Tasks by project\n');
  mkdirSync(at('people/team'));
  writeFileSync(at('people/team/Kim Ng.md'), '# Kim Ng\n\n## Log\n');
  for (const [file, text] of [['flat/a.txt', 'A'], ['big/b.txt', 'B'], ['c.txt', 'C'], ['d.txt', 'D'], ['e.txt', 'E']]) {
    mkdirSync(at(join('inbox', file, '..')), { recursive: true });
    writeFileSync(at(join('inbox', file)), `${text}\n`);
  }
  const entry = (file, note, line, heading = 'Log') => ({ file, source: `file ${file} 2020-01-01`, add: [{ note, heading, lines: [line] }] });

  // A note path deeper than one folder, a project folder that is not its note's name, or a dot segment, is refused.
  for (const note of ['projects/big/designs/cart.md', 'projects/big/cart.md', 'projects/../flat.md', 'people/.team/Kim Ng.md', 'daily/2020/2020-01-01.md']) {
    const r = apply({ files: [entry('c.txt', note, '- 2020-01-01 C')] });
    assert.equal(r.status, 2, note);
    assert.match(r.stderr, /must be projects\/<name>\.md, projects\/<name>\/<name>\.md, people\/<name>\.md, people\/<group>\/<name>\.md or daily\/<date>\.md/);
  }
  // A symlinked folder could lead the write out of the vault.
  mkdirSync(join(vault, '..', 'outside'));
  symlinkSync(join(vault, '..', 'outside'), at('projects/out'));
  const out = apply({ files: [entry('c.txt', 'projects/out/out.md', '- 2020-01-01 C')] });
  assert.equal(out.status, 2);
  assert.match(out.stderr, /projects\/out is not a plain folder/);
  assert.deepEqual(readdirSync(join(vault, '..', 'outside')), []);
  rmSync(at('projects/out'));

  const r = apply({
    files: [
      entry('flat/a.txt', 'projects/flat.md', '- 2020-01-01 A'),
      // The flat name of a folder project files into its note, from its folder and from the top of inbox/.
      entry('big/b.txt', 'projects/big.md', '- 2020-01-01 B'),
      entry('c.txt', 'projects/big.md', '- 2020-01-01 C'),
      // A person by the flat name files into the note in a group folder.
      { ...entry('d.txt', 'projects/new/new.md', '- [ ] New task', 'Tasks'), add: [{ note: 'projects/new/new.md', heading: 'Tasks', lines: ['- [ ] New task'] }, { note: 'people/Kim Ng.md', heading: 'Log', lines: ['- 2020-01-01 D'] }] },
      // A new name planned in two forms gets the first one only.
      { ...entry('e.txt', 'projects/newer.md', '- 2020-01-01 E'), add: [{ note: 'projects/newer.md', heading: 'Log', lines: ['- 2020-01-01 E'] }, { note: 'projects/newer/newer.md', heading: 'Log', lines: ['- 2020-01-01 F'] }] },
    ],
    visibility: ['- Show the cart to Kim Ng (source: [cart](<../projects/big/designs/cart.md>); people/team/Kim Ng.md)'],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote('projects/flat.md'), '# flat\n\n## Tasks\n- [ ] Flat task [due:: 2020-01-02]\n\n## Log\n\n- 2020-01-01 A (source: file flat/a.txt 2020-01-01)\n');
  assert.equal(readNote('projects/big/big.md'), '# big\n\n## Tasks\n- [ ] Big task [due:: 2020-01-03]\n\n## Log\n\n- 2020-01-01 B (source: file big/b.txt 2020-01-01)\n- 2020-01-01 C (source: file c.txt 2020-01-01)\n');
  assert.equal(existsSync(at('projects/big.md')), false);
  assert.equal(readNote('projects/new/new.md'), '# new\n\n## Tasks\n\n- [ ] New task (source: file d.txt 2020-01-01)\n');
  assert.equal(readNote('people/team/Kim Ng.md'), '---\nconsent: 2020-01-01\n---\n# Kim Ng\n\n## Log\n- 2020-01-01 D (source: file d.txt 2020-01-01)\n');
  assert.equal(existsSync(at('people/Kim Ng.md')), false);
  assert.equal(readNote('projects/newer.md'), '# newer\n\n## Log\n\n- 2020-01-01 E (source: file e.txt 2020-01-01)\n- 2020-01-01 F (source: file e.txt 2020-01-01)\n');
  assert.equal(existsSync(at('projects/newer')), false);
  assert.equal(readNote('Home.md'), '# Home\n\n## Tasks by project\n\n### [[projects/new/new|new]]\n\n![[projects/new/new#Tasks]]\n\n### [[projects/newer|newer]]\n\n![[projects/newer#Tasks]]\n');
  const tasks = readNote(`daily/${today()}.md`).split('### Tasks\n\n')[1].split('\n\n')[0];
  assert.equal(tasks, [
    '- Overdue 2020-01-02: Flat task (source: [flat](<../projects/flat.md>))',
    '- Overdue 2020-01-03: Big task (source: [big](<../projects/big/big.md>))',
    '- Overdue 2020-01-04: Cart task (source: [cart](<../projects/big/designs/cart.md>))',
  ].join('\n'));
  assert.deepEqual(readdirSync(join(vault, 'inbox')).sort(), ['big', 'flat']);
});

test('a name two notes share is refused, a merged note is passed over, and Home.md keeps a folder project in name order', () => {
  const { at, apply, readNote } = scratch(['crm']);
  for (const d of ['people/team', 'people/customer', 'projects/big']) mkdirSync(at(d), { recursive: true });
  writeFileSync(at('people/team/Sam.md'), '# Sam\n');
  writeFileSync(at('people/customer/Sam.md'), '# Sam\n');
  // A merge kept the folder project's note; the flat one names it.
  writeFileSync(at('projects/big.md'), '---\nmerged_into: "[[projects/big/big]]"\n---\n# big\n');
  writeFileSync(at('projects/big/big.md'), '# big\n');
  // A name with only a merged note files there, and gets no second note.
  mkdirSync(at('projects/old'));
  writeFileSync(at('projects/old/old.md'), '---\nmerged_into: "[[big]]"\n---\n# old\n');
  // A person named by the path, in another Unicode form of its folder, is no shared name.
  mkdirSync(at('people/Zoe\u0308'));
  writeFileSync(at('people/Zoe\u0308/Sam.md'), '# Sam\n');
  writeFileSync(at('Home.md'), '# Home\n\n## Tasks by project\n\n### [[projects/big-data|big-data]]\n\n![[projects/big-data#Tasks]]\n');
  mkdirSync(at('inbox/big'));
  writeFileSync(at('inbox/big/a.txt'), 'A\n');
  writeFileSync(at('inbox/d.txt'), 'D\n');
  writeFileSync(at('inbox/e.txt'), 'E\n');
  writeFileSync(at('inbox/b.txt'), 'B\n');
  writeFileSync(at('inbox/c.txt'), 'C\n');
  const entry = (file, note, line) => ({ file, source: `file ${file} 2020-01-01`, add: [{ note, heading: 'Log', lines: [line] }] });

  const both = apply({ files: [entry('b.txt', 'people/Sam.md', '- 2020-01-01 B')] });
  assert.equal(both.status, 2);
  assert.match(both.stderr, /people\/Sam\.md names people\/Zo.+\/Sam\.md and people\/customer\/Sam\.md and people\/team\/Sam\.md: name the note by its path/);
  assert.equal(readNote('people/team/Sam.md'), '# Sam\n');

  const r = apply({ files: [entry('big/a.txt', 'projects/big.md', '- 2020-01-01 A'), entry('b.txt', 'people/customer/Sam.md', '- 2020-01-01 B'), entry('c.txt', 'projects/apex/apex.md', '- 2020-01-01 C'), entry('d.txt', 'projects/old.md', '- 2020-01-01 D'), entry('e.txt', 'people/Zo\u00eb/Sam.md', '- 2020-01-01 E')] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote('projects/big/big.md'), '# big\n\n## Log\n\n- 2020-01-01 A (source: file big/a.txt 2020-01-01)\n');
  assert.doesNotMatch(readNote('projects/big.md'), /## Log/);
  assert.match(readNote('projects/old/old.md'), /- 2020-01-01 D \(source: file d\.txt 2020-01-01\)/);
  assert.equal(existsSync(at('projects/old.md')), false);
  assert.equal(readNote('people/Zoe\u0308/Sam.md'), '---\nconsent: 2020-01-01\n---\n# Sam\n\n## Log\n\n- 2020-01-01 E (source: file e.txt 2020-01-01)\n');
  assert.equal(readNote('people/customer/Sam.md'), '---\nconsent: 2020-01-01\n---\n# Sam\n\n## Log\n\n- 2020-01-01 B (source: file b.txt 2020-01-01)\n');
  assert.equal(readNote('Home.md'), '# Home\n\n## Tasks by project\n\n### [[projects/apex/apex|apex]]\n\n![[projects/apex/apex#Tasks]]\n\n### [[projects/big-data|big-data]]\n\n![[projects/big-data#Tasks]]\n');
});

test('a new project of an inbox folder gets the folder form the plan names, and Home.md sorts a folder project in another Unicode form by its name', () => {
  const { at, apply, readNote } = scratch();
  mkdirSync(at('projects/Cafe\u0301'));
  writeFileSync(at('projects/Cafe\u0301/Caf\u00e9.md'), '# Caf\u00e9\n');
  writeFileSync(at('Home.md'), '# Home\n\n## Tasks by project\n\n### [[projects/Cafe\u0301/Caf\u00e9|Caf\u00e9]]\n\n![[projects/Cafe\u0301/Caf\u00e9#Tasks]]\n');
  mkdirSync(at('inbox/fresh'));
  writeFileSync(at('inbox/fresh/a.txt'), 'A\n');
  writeFileSync(at('inbox/fresh/c.txt'), 'C\n');
  writeFileSync(at('inbox/b.txt'), 'B\n');
  const entry = (file, note, line) => ({ file, source: `file ${file} 2020-01-01`, add: [{ note, heading: 'Log', lines: [line] }] });
  // An earlier entry of the folder without a project line does not pick the form.
  const r = apply({ files: [{ file: 'fresh/c.txt', source: 'file c.txt 2020-01-01' }, entry('fresh/a.txt', 'projects/fresh/fresh.md', '- 2020-01-01 A'), entry('b.txt', 'projects/Caf\u00e9-a.md', '- 2020-01-01 B')] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote('projects/fresh/fresh.md'), '# fresh\n\n## Log\n\n- 2020-01-01 A (source: file fresh/a.txt 2020-01-01)\n');
  assert.equal(existsSync(at('projects/fresh.md')), false);
  assert.equal(readNote('Home.md'), [
    '# Home', '', '## Tasks by project', '',
    '### [[projects/Cafe\u0301/Caf\u00e9|Caf\u00e9]]', '', '![[projects/Cafe\u0301/Caf\u00e9#Tasks]]', '',
    '### [[projects/Caf\u00e9-a|Caf\u00e9-a]]', '', '![[projects/Caf\u00e9-a#Tasks]]', '',
    '### [[projects/fresh/fresh|fresh]]', '', '![[projects/fresh/fresh#Tasks]]', '',
  ].join('\n'));
});

test('in roles mode a label note in a folder is no match: the plan files into the label note at the top of people/', () => {
  const { home, at, apply, readNote } = scratch(['crm']);
  const file = join(home, '.config/second-brain/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), people: 'roles' }));
  mkdirSync(at('people/Sam Lee'));
  writeFileSync(at('people/Sam Lee/team.md'), '# team\n');
  writeFileSync(at('inbox/a.txt'), 'a');
  const r = apply({ files: [{ file: 'a.txt', source: 'file a.txt 2020-01-01', add: [{ note: 'people/team.md', heading: 'Log', lines: ['- 2020-01-01 A'] }] }] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readNote('people/Sam Lee/team.md'), '# team\n');
  assert.equal(readNote('people/team.md'), '---\nconsent: 2020-01-01\n---\n# team\n\n## Log\n\n- 2020-01-01 A (source: file a.txt 2020-01-01)\n');
});

test('sb daily refuses a config with a bad value, so a typo never turns names or the dashboard back on', () => {
  for (const [key, value, error] of [
    ['people', 'Roles', /people: Invalid option: expected one of "names"\|"roles"/], ['dashboard', false, /dashboard: Invalid option: expected one of "on"\|"off"/],
    ['templates', [1], /templates\.0: Invalid input: expected string/],
    ['thresholds', { days: -1 }, /thresholds\.days: Too small/], ['sessions', 'on', /sessions: Invalid input/],
    ['vault', 'brain', /vault: Invalid string/], ['vault', '~', /a folder of its own/],
  ]) {
    const { home, daily } = scratch();
    const file = join(home, '.config/second-brain/config.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), [key]: value }));
    const r = daily('transcripts');
    assert.equal(r.status, 2, key);
    assert.match(r.stderr, error, key);
  }
});

test('on macOS sb daily refuses a vault under ~/Documents, also through a symlink', { skip: process.platform !== 'darwin' }, () => {
  for (const vault of ['~/Documents/brain', '~/documents/brain', '~/docs/brain']) {
    const { home, daily } = scratch();
    mkdirSync(join(home, 'Documents'));
    symlinkSync(join(home, 'Documents'), join(home, 'docs'));
    const file = join(home, '.config/second-brain/config.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), vault }));
    const r = daily('transcripts');
    assert.equal(r.status, 2, vault);
    assert.match(r.stderr, /macOS privacy protection blocks scheduled jobs/, vault);
  }
});

test('an exported file filed before is copied under a free name and listed as a duplicate', () => {
  const { home, vault, daily } = scratch();
  const file = join(home, '.config/second-brain/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), exports: '~/exports' }));
  writeFileSync(join(vault, 'projects/web-shop.md'), '# web-shop\n');
  const exported = () => {
    mkdirSync(join(home, 'exports/web-shop'), { recursive: true });
    writeFileSync(join(home, 'exports/web-shop/a.md'), 'Same\n');
    utimesSync(join(home, 'exports/web-shop/a.md'), new Date(Date.now() - 3600000), new Date(Date.now() - 3600000));
    const r = spawnSync(process.execPath, [sb, 'exports'], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  exported();
  exported();
  assert.deepEqual(readdirSync(join(vault, 'inbox/web-shop')).sort(), ['a-1.md', 'a.md']);
  const dup = daily('duplicates');
  assert.equal(dup.stdout, '["web-shop/a.md","inbox/web-shop/a-1.md"]\n');
});

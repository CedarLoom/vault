import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { audit, ensureVault, screenInbox } from '../src/index.ts';
import { skip } from '../src/rules.ts';
import { rules, screen } from '../src/screen.ts';

// A scratch HOME per test with the vault at ~/brain, so ~ and the transcript lookup never reach the real ones.
let home: string;
let vault: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'rules-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', '');
  vi.stubEnv('CODEX_HOME', '');
  vault = ensureVault(join(home, 'brain'), 'config.json', true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

// A run of the screen or the audit as the command prints it: its lines as stdout, each error as a stderr line, and
// status 1 when one failed or 2 when the run stopped.
function run(action: 'screen' | 'audit' | 'skip', ...args: string[]) {
  let stdout = '';
  let stderr = '';
  let status = 0;
  try {
    const results = action === 'screen' ? screenInbox(vault) : action === 'audit' ? [...audit(vault)].map((row) => (row instanceof Error ? row : row.join('\t'))) : [skip(vault, args[0], args[1])];
    for (const result of results) {
      if (result instanceof Error) {
        stderr += `${result.message}\n`;
        status = 1;
      } else stdout += `${result}\n`;
    }
  } catch (error) {
    stderr += `${(error as Error).message}\n`;
    status = 2;
  }
  return { stdout, stderr, status };
}

test('a rule "no notes from channel X" makes the screen skip a fixture file and log it', () => {
  {
    writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No notes from channel X\nNothing from channel X goes into my notes.\nSkip: #channel-x\n');
    writeFileSync(join(vault, 'inbox/standup.json'), '{"channel": "#Channel-X", "text": "the salary list"}\n');
    writeFileSync(join(vault, 'inbox/plan.txt'), 'Posted in #general: the plan.\n');

    const r = run('screen');
    assert.equal(r.status, 0, r.stderr);
    const line = /^\d{4}-\d{2}-\d{2}\tstandup\.json\tNo notes from channel X\n$/;
    assert.match(r.stdout, line);
    assert.match(readFileSync(join(vault, 'skipped.log'), 'utf8'), line);
    assert.ok(!existsSync(join(vault, 'inbox/standup.json')));
    assert.ok(existsSync(join(vault, 'inbox/skipped/standup.json')));
    assert.ok(existsSync(join(vault, 'inbox/plan.txt')));
  }
});

test('a pointer without a transcript path is screened with the path the resolver finds', () => {
  {
    writeFileSync(join(vault, 'rules.md'), '# Rules\n\n## No client work\nSkip: secret-client\n');
    mkdirSync(join(home, '.claude/projects/-w-secret-client'), { recursive: true });
    writeFileSync(join(home, '.claude/projects/-w-secret-client/s9.jsonl'), '{}\n');
    const pointer = (id: string) => JSON.stringify({ agent: 'claude-code', project: 'web', session_id: id, transcript_path: null, ended_at: '2026-12-06T17:30:00.000Z' });
    writeFileSync(join(vault, 'inbox/a.json'), pointer('s9'));
    writeFileSync(join(vault, 'inbox/b.json'), pointer('s8'));

    const r = run('screen');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^\d{4}-\d{2}-\d{2}\ta\.json\tNo client work\n$/);
    assert.deepEqual(readdirSync(join(vault, 'inbox')).sort(), ['b.json', 'skipped']);
  }
});

test('screen also skips forbidden files in project folders and general/, but leaves skipped/ and symlinked folders alone', () => {
  {
    const at = (p: string) => join(vault, p);
    writeFileSync(at('rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n\n## No merger\nSkip: acme-merger\n');
    for (const d of ['inbox/web-shop', 'inbox/general', 'inbox/skipped', 'inbox/web-shop/deeper', 'inbox/acme-merger', 'outside']) mkdirSync(at(d));
    // The folder name counts as part of the file's name.
    writeFileSync(at('inbox/acme-merger/notes.txt'), 'the plan\n');
    for (const f of ['inbox/web-shop/pay.txt', 'inbox/general/pay.txt', 'inbox/skipped/old.txt', 'inbox/web-shop/deeper/pay.txt', 'outside/pay.txt']) {
      writeFileSync(at(f), 'from #payroll\n');
    }
    writeFileSync(at('inbox/web-shop/plan.txt'), 'the plan\n');
    symlinkSync(at('outside'), at('inbox/linked'));

    const r = run('screen');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^(\d{4}-\d{2}-\d{2}\t[\w.-]+\tNo (payroll|merger)\n){3}$/);
    assert.deepEqual(r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t').slice(1).join('\t')).sort(),
      ['notes.txt\tNo merger', 'pay-1.txt\tNo payroll', 'pay.txt\tNo payroll']);
    assert.deepEqual(readdirSync(at('inbox/skipped')).sort(), ['notes.txt', 'old.txt', 'pay-1.txt', 'pay.txt']);
    assert.deepEqual(readdirSync(at('inbox/acme-merger')), []);
    assert.deepEqual(readdirSync(at('inbox/web-shop')).sort(), ['deeper', 'plan.txt']);
    assert.deepEqual(readdirSync(at('inbox/general')), []);
    assert.ok(existsSync(at('inbox/web-shop/deeper/pay.txt')));
    assert.ok(existsSync(at('outside/pay.txt')));

    // skip takes no file through a symlinked folder, so the file outside the vault stays.
    const s = run('skip', at('inbox/linked/pay.txt'), 'No payroll');
    assert.equal(s.status, 2);
    assert.ok(existsSync(at('outside/pay.txt')));
  }
});

// macOS stores one name per Unicode form, so only Linux holds both beside each other.
test('skip refuses a symlink whose name differs from a listed file only in Unicode form', { skip: process.platform === 'darwin' }, () => {
  {
    const at = (p: string) => join(vault, p);
    writeFileSync(at('rules.md'), '# Rules\n\n## No payroll\nSkip: #payroll\n');
    writeFileSync(at('inbox/Café.txt'), 'menu\n');
    writeFileSync(join(home, 'target.txt'), 'outside\n');
    symlinkSync(join(home, 'target.txt'), at('inbox/Café.txt'));
    const r = run('skip', at('inbox/Café.txt'), 'No payroll');
    assert.equal(r.status, 2);
    assert.deepEqual(readdirSync(at('inbox')).sort(), ['Café.txt', 'Café.txt'].sort());
  }
});

// Fake secrets, built at run time so no tracked file holds a string that looks like a live token.
const tail = (n: number) => 'Zq7Xw3Kp9Rt2Vm5Ny8Lb4Hc6Jd1Fg0SaE'.repeat(3).slice(0, n);
const secrets = {
  key: ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' '),
  aws: 'AKIA' + tail(16).toUpperCase(),
  google: 'AIza' + tail(35),
  github: 'ghp_' + tail(36),
  gitlab: 'glpat-' + tail(20),
  slack: 'xoxb-' + '7341920586-' + tail(24),
  hook: 'https://hooks.slack.com/services/' + 'T0QX7WZ3K/B0RT2VM5N/' + tail(24),
  stripe: 'sk_' + 'live_' + tail(24),
  anthropic: 'sk-' + 'ant-' + tail(30),
  openai: 'sk-' + 'proj-' + tail(30),
  url: 'postgres://app:' + tail(14) + '@db.internal/app',
  redis: 'redis://:' + tail(12) + '@cache.internal:6379',
  dollar: 'postgres://app:$' + tail(12) + '@db.internal/app',
  star: 'amqp://app:*' + tail(12) + '@mq.internal',
  paren: 'postgres://app:$(' + tail(12) + '@db.internal/app',
  caret: 'postgres://app:' + tail(6) + '^`}\\' + tail(6) + '@db.internal/app',
  restricted: 'rk_' + 'live_' + tail(26),
  xapp: 'xapp-' + '1-' + tail(30),
  svcacct: 'sk-' + 'svcacct-' + tail(30),
  goals: 'github_pat_' + tail(40).toLowerCase(),
  rules: 'ASIA' + tail(16).toUpperCase().split('').reverse().join(''),
  daily: 'glpat-' + tail(20).toLowerCase(),
  inbox: 'sk-' + 'ant-' + tail(28).toLowerCase(),
};

const tree = (dir: string, base = dir): string[][] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = join(dir, e.name);
  return e.isDirectory() ? tree(p, base) : [[p.slice(base.length), readFileSync(p, 'utf8')]];
});

test('audit names the note, line and kind of each likely secret, never the secret, and changes nothing', () => {
  {
    const at = (p: string) => join(vault, p);
    const s = secrets;
    writeFileSync(at('rules.md'), `# Rules\n\n## No Anthropic keys\nSkip: sk-ant-\nOld key ${s.rules}\n`);
    // CRLF line ends, and a rule term that the rule check skips in goals.md.
    writeFileSync(at('goals.md'), `# Goals\r\n\r\nDeploy key ${s.goals}\r\nNo sk-ant- keys here.\r\n`);
    writeFileSync(at('projects/keys.md'), [
      '# Keys', s.key, `aws ${s.aws}`, `google ${s.google}`, `gh ${s.github}`, `gitlab ${s.gitlab}`, `slack ${s.slack}`, `hook ${s.hook}`,
      `stripe ${s.stripe}`, `ant ${s.anthropic}`, `openai ${s.openai}`, '```', s.url, '```', s.redis,
      `restricted ${s.restricted}`, `app ${s.xapp}`, `openai ${s.svcacct}`, s.dollar, s.star, s.caret, s.paren, '',
    ].join('\n'));
    writeFileSync(at('projects/misses.md'), [
      'https://user@host.example/a', 'AKIA1234', '-----BEGIN PUBLIC KEY-----', 'Bot tokens start with xoxb- and are long.',
      'ASIAPACIFICHEADQUARTERS', 'ssh://git@github.com:org/r.git', 'https://example.com:8080/a@b',
      'mongodb+srv://admin:<db_password>@cluster0.example.net', 'postgres://app:${DB_PASS}@db/app',
      'postgres://app:$DB_PASS@db/app', 'postgres://app:$(DB_PASS)@db/app', 'postgres://app:****@db/app', 'mongodb://user:[password]@host',
      '{"url":"https://example.com:8080","email":"alice@example.com"}', '|https://example.com:8080|alice@example.com|', '<a href="https://localhost:3000">alice@example.com</a>', '//TODO:alice@example.com', '',
    ].join('\n'));
    writeFileSync(at('daily/2026-12-01.md'), [
      '# 2026-12-01', '', '## Review', '', '### Possible rule conflicts', '',
      '- [projects/keys.md](<../projects/keys.md>): No Anthropic keys (source: rules.md)', '', '### Health', '', `- token ${s.daily}`, '',
    ].join('\n'));
    writeFileSync(at('inbox/x.md'), `${s.inbox}\n`);
    const before = tree(at(''));

    const r = run('audit');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split('\n').filter(Boolean).sort(), [
      'daily/2026-12-01.md\tline 11\tGitLab token',
      'goals.md\tline 3\tGitHub token',
      'projects/keys.md\tNo Anthropic keys',
      'projects/keys.md\tline 10\tAnthropic API key',
      'projects/keys.md\tline 11\tOpenAI API key',
      'projects/keys.md\tline 13\tURL with password',
      'projects/keys.md\tline 15\tURL with password',
      'projects/keys.md\tline 16\tStripe secret key',
      'projects/keys.md\tline 17\tSlack token',
      'projects/keys.md\tline 18\tOpenAI API key',
      'projects/keys.md\tline 19\tURL with password',
      'projects/keys.md\tline 2\tprivate key',
      'projects/keys.md\tline 20\tURL with password',
      'projects/keys.md\tline 21\tURL with password',
      'projects/keys.md\tline 22\tURL with password',
      'projects/keys.md\tline 3\tAWS access key',
      'projects/keys.md\tline 4\tGoogle API key',
      'projects/keys.md\tline 5\tGitHub token',
      'projects/keys.md\tline 6\tGitLab token',
      'projects/keys.md\tline 7\tSlack token',
      'projects/keys.md\tline 8\tSlack webhook',
      'projects/keys.md\tline 9\tStripe secret key',
      'rules.md\tline 5\tAWS access key',
    ]);
    const out = r.stdout + r.stderr;
    for (const v of Object.values(s)) for (let k = 0; k + 8 <= v.length; k++) assert.ok(!out.includes(v.slice(k, k + 8)), `output holds part of ${v}`);
    assert.deepEqual(tree(at('')), before);
  }
});

test('a Skip line rule files a .txt or .md copy without the matching lines and skips other matching files whole', () => {
  {
    const at = (p: string) => join(vault, p);
    // The Skip line rules come first, so a Skip term must win by its kind, not by its place.
    writeFileSync(at('rules.md'), '# Rules\n\n## No salaries\nSkip line: salary\n\n## No acme\nSkip line: ACME-merger\nSkip line: #board\n\n## No payroll\nSkip: #payroll\n');
    const exported = '﻿Header\r\nThe Salary list\r\nlunch plan\r\nacme-merger call\nfrom #board\nlast line';
    writeFileSync(at('inbox/export.txt'), exported);
    chmodSync(at('inbox/export.txt'), 0o660);
    utimesSync(at('inbox/export.txt'), 1700000000, 1700000000);
    mkdirSync(at('inbox/skipped'));
    writeFileSync(at('inbox/skipped/export.txt'), 'older\n');
    writeFileSync(at('inbox/both.md'), 'salary\nfrom #payroll\n');
    writeFileSync(at('inbox/salary-notes.txt'), 'nothing\n');
    mkdirSync(at('inbox/web-shop'));
    writeFileSync(at('inbox/web-shop/mail.eml'), 'Subject: salary\n\nhello\n');
    writeFileSync(at('inbox/session.json'), '{\n  "session_id": "s1",\n  "transcript_path": "/t.jsonl",\n  "project": "acme-merger"\n}\n');
    writeFileSync(at('inbox/blob.txt'), Buffer.from([0xff, 0xfe, 0x0a, ...Buffer.from('salary\nrest\n')]));
    writeFileSync(at('inbox/plan.txt'), 'the plan\n');
    writeFileSync(at('research/r.md'), 'the salary talk\n');

    const r = run('screen');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.match(r.stdout, /^(\d{4}-\d{2}-\d{2}\t[^\n]+\n){6}$/);
    assert.deepEqual(r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t').slice(1).join('\t')).sort(), [
      'blob.txt\tNo salaries',
      'both.md\tNo payroll',
      'export-1.txt\tNo salaries\tdropped lines: 3',
      'mail.eml\tNo salaries',
      'salary-notes.txt\tNo salaries',
      'session.json\tNo acme',
    ]);
    const log = readFileSync(at('skipped.log'), 'utf8');
    assert.equal(log, r.stdout);
    for (const text of ['Salary list', 'acme-merger call', '#board', 'lunch']) assert.ok(!log.includes(text), text);

    assert.equal(readFileSync(at('inbox/export.txt'), 'utf8'), '﻿Header\r\nlunch plan\r\nlast line');
    const copy = statSync(at('inbox/export.txt'));
    assert.equal(copy.mode & 0o777, 0o660);
    assert.equal(copy.mtimeMs, 1700000000000);
    assert.equal(readFileSync(at('inbox/skipped/export-1.txt'), 'utf8'), exported);
    assert.deepEqual(readdirSync(at('inbox/skipped')).sort(), ['blob.txt', 'both.md', 'export-1.txt', 'export.txt', 'mail.eml', 'salary-notes.txt', 'session.json']);
    assert.ok(existsSync(at('inbox/plan.txt')));
    assert.deepEqual(readdirSync(at('inbox/web-shop')), []);

    // The copy holds no term, so the next screen leaves it.
    assert.equal(run('screen').stdout, '');
    assert.equal(run('audit').stdout, 'research/r.md\tNo salaries\n');
  }
});

test('a term matches text in another Unicode form: a bare term before a combining accent, and a composed term in decomposed text', () => {
  const at = (p: string) => join(vault, p);
  writeFileSync(at('rules.md'), '# Rules\n\n## No Jose\nSkip line: jose\n\n## No Muller\nSkip: Müller\n');
  // Decomposed: e and o with a combining accent, as macOS file names and some mail hold them.
  writeFileSync(at('inbox/n.md'), 'keep\nmet José today\n');
  writeFileSync(at('inbox/m.txt'), 'from Müller\n');
  const r = run('screen');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t').slice(1).join('\t')).sort(), [
    'm.txt\tNo Muller', 'n.md\tNo Jose\tdropped lines: 1',
  ].sort());
  assert.equal(readFileSync(at('inbox/n.md'), 'utf8'), 'keep\n');
  assert.deepEqual(screen(rules(vault), ['met José today']), { rule: 'No Jose', reason: 'refused by the rule "No Jose" in rules.md' });
  assert.equal(screen(rules(vault), ['met Joseph today'])?.rule, 'No Jose');
  assert.equal(screen(rules(vault), ['met Müller'])?.rule, 'No Muller');
  // A decomposed term before a combining accent in the text matches as typed: NFC would compose the text's last letter.
  writeFileSync(at('rules.md'), '# Rules\n\n## No Mulle\nSkip: Mu\u0308lle\n');
  assert.equal(screen(rules(vault), ['from Mu\u0308lle\u0301r'])?.rule, 'No Mulle');
});

test('the screen and the audit stop before any change when rules.md is missing', () => {
  rmSync(join(vault, 'rules.md'));
  writeFileSync(join(vault, 'inbox/n.txt'), 'note\n');
  for (const action of ['screen', 'audit'] as const) {
    const r = run(action);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /no rules\.md in /);
  }
  assert.equal(readFileSync(join(vault, 'inbox/n.txt'), 'utf8'), 'note\n');
});

import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { parseLine, serializeLine } from '../src/index.ts';

const golden = fileURLToPath(new URL('../../../test/golden/', import.meta.url));

// The list lines of the line records table in docs/architecture/data-model.md.
test.each([
  [
    '- [ ] Send billing draft [due:: 2026-12-09] [ref:: JIRA-12] (source: mail 2026-12-05 "Billing draft") ^t8f2k1',
    {
      indent: '', marker: '-', checkbox: ' ', text: 'Send billing draft [due:: 2026-12-09] [ref:: JIRA-12]',
      source: 'mail 2026-12-05 "Billing draft"', id: 't8f2k1', end: '',
      fields: { due: ['2026-12-09'], ref: ['JIRA-12'] }, author: 'agent',
    },
  ],
  [
    '- [ ] Pricing review [owe:: [[Riya Patel]]] [due:: 2026-12-11] (source: chat 2026-12-08) ^c3n9q0',
    {
      indent: '', marker: '-', checkbox: ' ', text: 'Pricing review [owe:: [[Riya Patel]]] [due:: 2026-12-11]',
      source: 'chat 2026-12-08', id: 'c3n9q0', end: '',
      fields: { owe: ['[[Riya Patel]]'], due: ['2026-12-11'] }, author: 'agent',
    },
  ],
  [
    '- 2026-12-10 Keep old checkout until March [status:: accepted] **[supersedes:: ^d1a2b3]** (source: chat) ^d7xk2p',
    {
      indent: '', marker: '-', text: '2026-12-10 Keep old checkout until March [status:: accepted] **[supersedes:: ^d1a2b3]**',
      source: 'chat', id: 'd7xk2p', end: '',
      fields: { status: ['accepted'], supersedes: ['d1a2b3'] }, author: 'agent',
    },
  ],
  [
    '- 2026-12-09 Moves to platform team in January [project:: platform] (source: chat) ^l0p9zz',
    {
      indent: '', marker: '-', text: '2026-12-09 Moves to platform team in January [project:: platform]',
      source: 'chat', id: 'l0p9zz', end: '', fields: { project: ['platform'] }, author: 'agent',
    },
  ],
  [
    '- 2026-12-09 Shipped new billing page [type:: win] [kind:: delivery] [effect:: support tickets down a third] ' +
      '[part:: built the page and the migration] [seen:: Riya Patel] [criterion:: Customer impact] [goal:: ^g-cust] ' +
      '(source: chat) ^a5m1rt',
    {
      indent: '', marker: '-',
      text: '2026-12-09 Shipped new billing page [type:: win] [kind:: delivery] [effect:: support tickets down a third] ' +
        '[part:: built the page and the migration] [seen:: Riya Patel] [criterion:: Customer impact] [goal:: ^g-cust]',
      source: 'chat', id: 'a5m1rt', end: '',
      fields: {
        type: ['win'], kind: ['delivery'], effect: ['support tickets down a third'], part: ['built the page and the migration'],
        seen: ['Riya Patel'], criterion: ['Customer impact'], goal: ['g-cust'],
      },
      author: 'agent',
    },
  ],
  [
    '- 2026-11-20 Thanked for incident write-up [type:: praise] [kind:: docs] [said:: clearest postmortem this year] ' +
      '[seen:: Sam Lee] (source: notes) ^a2w7nc',
    {
      indent: '', marker: '-',
      text: '2026-11-20 Thanked for incident write-up [type:: praise] [kind:: docs] [said:: clearest postmortem this year] ' +
        '[seen:: Sam Lee]',
      source: 'notes', id: 'a2w7nc', end: '',
      fields: { type: ['praise'], kind: ['docs'], said: ['clearest postmortem this year'], seen: ['Sam Lee'] },
      author: 'agent',
    },
  ],
  [
    '- 2026-09-10 Asked to lead billing project [type:: ask] [kind:: company] [asked:: lead billing next quarter] ' +
      '[answer:: yes from Q1] (source: notes) ^a9d4hs',
    {
      indent: '', marker: '-',
      text: '2026-09-10 Asked to lead billing project [type:: ask] [kind:: company] [asked:: lead billing next quarter] ' +
        '[answer:: yes from Q1]',
      source: 'notes', id: 'a9d4hs', end: '',
      fields: { type: ['ask'], kind: ['company'], asked: ['lead billing next quarter'], answer: ['yes from Q1'] },
      author: 'agent',
    },
  ],
  [
    '- [claim:: Paylane fees drop above 10k tx/month] [status:: supported] [confidence:: medium] [src:: s2] ' +
      '(source: dig 2026-12-10) ^k4r8vj',
    {
      indent: '', marker: '-',
      text: '[claim:: Paylane fees drop above 10k tx/month] [status:: supported] [confidence:: medium] [src:: s2]',
      source: 'dig 2026-12-10', id: 'k4r8vj', end: '',
      fields: {
        claim: ['Paylane fees drop above 10k tx/month'], status: ['supported'], confidence: ['medium'], src: ['s2'],
      },
      author: 'agent',
    },
  ],
])('line records: %s', (line, record) => {
  expect(parseLine(line)).toEqual(record);
});

// Every line of a golden note that starts like a list item, found without the parser, so a line it rejects fails.
const goldenLines = globSync('**/*.md', { cwd: golden }).flatMap((path) =>
  (readFileSync(golden + path, 'utf8').match(/[^\n]*\n|[^\n]+$/g) ?? []).filter((line) =>
    /^[ \t]*([-*+]|\d+[.)]) /.test(line),
  ),
);

test('line round trip', () => {
  expect(goldenLines.length).toBeGreaterThan(0);
  expect(goldenLines.map((line) => serializeLine(parseLine(line)!))).toEqual(goldenLines);
});

test('line round trip of irregular lines', () => {
  const lines = [
    '  1. [x] Done  (source: a (b)) ^id-1\r\n',
    '* Read the (source: book) chapter (source: chat)',
    '+ [ ]no blank after the box [due:: 2026-12-01',
    '- ',
    '- text ^not an id',
    '- [ ] Send draft (source: chat) ^t8f2k1 \t\n',
    '\u{FEFF}- [ ] Pay rent (source: chat) ^t1\n',
  ];
  expect(lines.map((line) => serializeLine(parseLine(line)!))).toEqual(lines);
  expect(parseLine(lines[0])).toEqual({
    indent: '  ', marker: '1.', checkbox: 'x', text: 'Done ', source: 'a (b)', id: 'id-1', end: '\r\n', fields: {},
    author: 'agent',
  });
  expect(parseLine(lines[1])).toMatchObject({ text: 'Read the (source: book) chapter', source: 'chat' });
  expect(parseLine(lines[2])).toMatchObject({ text: '[ ]no blank after the box [due:: 2026-12-01', fields: {} });
  expect(parseLine(lines[5])).toMatchObject({ text: 'Send draft', source: 'chat', id: 't8f2k1', end: ' \t\n' });
  expect(parseLine(lines[6])).toMatchObject({ indent: '\u{FEFF}', text: 'Pay rent', source: 'chat', id: 't1' });
});

// ADR-002: a tick in Obsidian writes the done date between the source and the block id.
test('line ticked in Obsidian', () => {
  const line = '- [x] Send billing draft [due:: 2026-12-09] (source: chat) \u{2705} 2026-12-12 ^t8f2k1\n';
  expect(parseLine(line)).toEqual({
    indent: '', marker: '-', checkbox: 'x', text: 'Send billing draft [due:: 2026-12-09]', source: 'chat',
    stamps: ' \u{2705} 2026-12-12', id: 't8f2k1', end: '\n', fields: { due: ['2026-12-09'], completion: ['2026-12-12'] },
    author: 'agent',
  });
  expect(serializeLine(parseLine(line)!)).toBe(line);
  // An edit in the Tasks modal writes priority, recurrence and other dates there too.
  const edited =
    '- [x] Send report (source: chat) \u{23EB} \u{1F501} every week \u{23F3} 2026-12-15 \u{2705} 2026-12-12 ^t1a2b3';
  expect(parseLine(edited)).toEqual({
    indent: '', marker: '-', checkbox: 'x', text: 'Send report', source: 'chat',
    stamps: ' \u{23EB} \u{1F501} every week \u{23F3} 2026-12-15 \u{2705} 2026-12-12', id: 't1a2b3', end: '',
    fields: { scheduled: ['2026-12-15'], completion: ['2026-12-12'] }, author: 'agent',
  });
  expect(serializeLine(parseLine(edited)!)).toBe(edited);
});

test('legacy due marker', () => {
  expect(parseLine('- [ ] Renew the domain \u{1F4C5} 2026-12-20 (source: chat)\n')).toEqual({
    indent: '', marker: '-', checkbox: ' ', text: 'Renew the domain \u{1F4C5} 2026-12-20', source: 'chat', end: '\n',
    fields: { due: ['2026-12-20'] }, author: 'agent',
  });
  // A date inside another field's value is that field's.
  expect(parseLine('- 2026-11-20 Thanked [said:: great \u{1F4C5} 2026-12-20 launch] (source: notes)')?.fields).toEqual({
    said: ['great \u{1F4C5} 2026-12-20 launch'],
  });
});

test('user line', () => {
  expect(parseLine('- [ ] Budget review with finance next week [due:: 2026-12-18]\n')).toEqual({
    indent: '', marker: '-', checkbox: ' ', text: 'Budget review with finance next week [due:: 2026-12-18]', end: '\n',
    fields: { due: ['2026-12-18'] }, author: 'user',
  });
  // The closing parenthesis belongs to `(see notes)`, so the line has no source.
  expect(parseLine('- Read (source: Knuth) [due:: 2026-12-01] then decide (see notes)')).toEqual({
    indent: '', marker: '-', text: 'Read (source: Knuth) [due:: 2026-12-01] then decide (see notes)', end: '',
    fields: { due: ['2026-12-01'] }, author: 'user',
  });
});

test.each(['## Tasks\n', '---\n', '- - -\n', '* * *', '-no blank\n', 'Plain text\n', '**bold**\n'])(
  'not a list line: %j',
  (line) => {
    expect(parseLine(line)).toBeUndefined();
  },
);

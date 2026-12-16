import { expect, test } from 'vitest';
import { normalized, parse, parseLine, records } from '../../src/core/index.ts';
import { brain } from './shipped.ts';

const note = [
  '---', 'date: 2026-12-01', '---', '# 2026-12-01',
  '## Meetings', '### 10:00 Billing sync ^m6b0te', '- Agreed on the draft (source: chat)',
  '## Tasks',
  '- [ ] Send the draft [due:: 2026-12-09] (source: chat) ^t8f2k1',
  '- [x] Call the bank [owe:: Sam] (source: chat) [completion:: 2026-12-03]',
  '- Pay the invoice',
  '  - [ ] A nested line',
  '```', '- [ ] A fenced line', '```',
  '## Wins',
  '- 2026-12-09 Shipped the page [kind:: delivery] [seen:: Riya] [criterion:: A] [criterion:: B]',
  '- Undated win [kind:: docs]',
  '## Claims',
  '- [claim:: Fees drop] [status:: supported] (source: dig)',
  '- Fees drop [claim:: Fees drop [[Paylane]]] (source: dig)',
  '## Notes',
  '- [ ] Not a record',
].join('\n');

test('records maps the lines of a note to records', () => {
  const items = records(brain, parse(note), 'daily/2026-12-01.md');
  expect(items.map(({ kind, heading, line, record, error }) => ({ kind, heading, line, record: { ...record }, error })))
    .toEqual([
      {
        kind: 'meeting', heading: 'Meetings', line: 6, error: undefined,
        record: { kind: 'meeting', id: 'm6b0te', date: '2026-12-01', time: '10:00', title: 'Billing sync' },
      },
      {
        kind: 'task', heading: 'Tasks', line: 9, error: undefined,
        record: {
          kind: 'task', id: 't8f2k1', source: 'chat', state: 'open', text: 'Send the draft [due:: 2026-12-09]',
          fields: { due: '2026-12-09' },
        },
      },
      // The tick field after the source keeps the line's source.
      {
        kind: 'task', heading: 'Tasks', line: 10, error: undefined,
        record: {
          kind: 'task', source: 'chat', state: 'done', text: 'Call the bank [owe:: Sam] [completion:: 2026-12-03]',
          fields: { owe: 'Sam', completion: '2026-12-03' },
        },
      },
      {
        kind: 'task', heading: 'Tasks', line: 11, error: 'a line under ## Tasks has no checkbox, such as - [ ]',
        record: { kind: 'task', text: 'Pay the invoice', fields: {} },
      },
      {
        kind: 'achievement', heading: 'Wins', line: 17, error: undefined,
        record: {
          kind: 'achievement', date: '2026-12-09',
          text: 'Shipped the page [kind:: delivery] [seen:: Riya] [criterion:: A] [criterion:: B]',
          fields: { kind: 'delivery', seen: ['Riya'], criterion: ['A', 'B'] },
        },
      },
      {
        kind: 'achievement', heading: 'Wins', line: 18, error: 'a line under ## Wins starts with no YYYY-MM-DD date',
        record: { kind: 'achievement', text: 'Undated win [kind:: docs]', fields: { kind: 'docs' } },
      },
      {
        kind: 'claim', heading: 'Claims', line: 20, error: undefined,
        record: { kind: 'claim', source: 'dig', fields: { claim: 'Fees drop', status: 'supported' } },
      },
      {
        kind: 'claim', heading: 'Claims', line: 21, error: 'a line under ## Claims holds text beside its fields',
        record: { kind: 'claim', source: 'dig', fields: { claim: 'Fees drop [[Paylane]]' } },
      },
    ]);
  expect(items[1].parts?.id).toBe('t8f2k1');
});

test('records reads no meeting outside a daily note', () => {
  expect(records(brain, parse('## Meetings\n### 10:00 Billing sync\n'), 'projects/shop.md')).toEqual([]);
});

test('normalized drops the closed tick fields in time linear in a line of unclosed ones', () => {
  const open = '[cancelled::'.repeat(40000);
  const line = parseLine(`- [x] Pay  the bill [completion:: 2026-12-03] ${open}`);
  if (!line) throw new Error('no list line');
  const start = performance.now();
  expect(normalized(line)).toBe(`Pay the bill ${open}`);
  expect(performance.now() - start).toBeLessThan(500);
});

import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { parse, serialize } from '../src/index.ts';

const golden = fileURLToPath(new URL('../../../test/golden/', import.meta.url));
const read = (path: string) => readFileSync(golden + path, 'utf8');

test.each(globSync('**/*.md', { cwd: golden }))('golden round trip: %s', (path) => {
  const bytes = readFileSync(golden + path);
  expect(Buffer.from(serialize(parse(bytes.toString('utf8'))))).toEqual(bytes);
});

test.each([
  [
    'second-brain/ingest/vault/projects/billing.md',
    {
      front: { lines: ['---\n', 'keywords: [invoice, fees]\n', '---\n'], data: { keywords: ['invoice', 'fees'] }, raw: { keywords: '[invoice, fees]' }, links: [] },
      lines: ['\n'],
      sections: [
        { level: 1, title: 'billing', heading: '# billing\n', lines: ['\n'] },
        { level: 2, title: 'Tasks', heading: '## Tasks\n', lines: ['\n', '- [ ] Send the December invoices (source: chat)\n'] },
      ],
    },
  ],
  [
    'second-brain/daily/vault/people/Sam Lee.md',
    {
      front: {
        lines: [
          '---\n', 'aliases: [Sam Lee, sam.lee@example.com]\n', 'org: Example GmbH\n', 'role: Product owner\n',
          'relation: stakeholder\n', '---\n',
        ],
        data: { aliases: ['Sam Lee', 'sam.lee@example.com'], org: 'Example GmbH', role: 'Product owner', relation: 'stakeholder' },
        raw: { aliases: '[Sam Lee, sam.lee@example.com]', org: 'Example GmbH', role: 'Product owner', relation: 'stakeholder' },
        links: [],
      },
      lines: ['\n'],
      sections: [
        {
          level: 2, title: 'Working with', heading: '## Working with\n',
          lines: ['\n', '- 2026-11-20 Prefers decisions in writing. (source: mail 2026-11-20 "Payment provider")\n', '\n'],
        },
        {
          level: 2, title: 'Log', heading: '## Log\n',
          lines: [
            '\n',
            '- 2026-11-20 Decided on Paylane for card payments [project:: [[web-shop]]] (source: mail 2026-11-20 "Payment provider")\n',
          ],
        },
      ],
    },
  ],
  [
    'log-vault/vault/projects/platform.md',
    {
      lines: [],
      sections: [
        { level: 1, title: 'Platform', heading: '# Platform\n', lines: ['\n'] },
        {
          level: 2, title: 'Wins', heading: '## Wins\n',
          lines: [
            '\n',
            '- 2026-11-04 Moved the release notes to the docs site [kind:: docs] [effect:: support tickets about release changes dropped from 14 to 5]\n',
            '- 2026-11-10 Cut the nightly build time [kind:: delivery] [effect:: the nightly build went from 42 to 18 minutes] [seen:: Dana]\n',
          ],
        },
      ],
    },
  ],
])('parsed notes: %s', (path, note) => {
  expect(parse(read(path))).toEqual(note);
});

test.each([
  [
    'crlf',
    '---\r\ndate: 2026-12-05\r\n---\r\n# Day\r\n- a\r\n',
    {
      front: { lines: ['---\r\n', 'date: 2026-12-05\r\n', '---\r\n'], data: { date: '2026-12-05' }, raw: { date: '2026-12-05' }, links: [] },
      lines: [],
      sections: [{ level: 1, title: 'Day', heading: '# Day\r\n', lines: ['- a\r\n'] }],
    },
  ],
  [
    'no final newline',
    'intro\n## Log\n- a',
    { lines: ['intro\n'], sections: [{ level: 2, title: 'Log', heading: '## Log\n', lines: ['- a'] }] },
  ],
  [
    'broken yaml',
    '---\npeople: [Sam\n---\n## Log\n',
    {
      front: {
        lines: ['---\n', 'people: [Sam\n', '---\n'],
        error: 'Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:\n\npeople: [Sam\n\n^\n',
      },
      lines: [],
      sections: [{ level: 2, title: 'Log', heading: '## Log\n', lines: [] }],
    },
  ],
  [
    'front matter not a mapping',
    '---\n- a\n---\n',
    { front: { lines: ['---\n', '- a\n', '---\n'], error: 'the front matter is not a mapping' }, lines: [], sections: [] },
  ],
  [
    'front matter without closing line',
    '---\ndate: 2026-12-05\n## Log\n',
    {
      front: { lines: ['---\n', 'date: 2026-12-05\n', '## Log\n'], error: 'the front matter opened on line 1 has no closing ---' },
      lines: [],
      sections: [],
    },
  ],
  [
    'heading in a code block',
    '## Notes\n````sh\n# comment\n```\n````\n#tag\n',
    { lines: [], sections: [{ level: 2, title: 'Notes', heading: '## Notes\n', lines: ['````sh\n', '# comment\n', '```\n', '````\n', '#tag\n'] }] },
  ],
  [
    'unresolved alias',
    '---\ntitle: *Important*\n---\n',
    {
      front: {
        lines: ['---\n', 'title: *Important*\n', '---\n'],
        error: 'Unresolved alias (the anchor must be set before the alias): Important*',
      },
      lines: [],
      sections: [],
    },
  ],
  [
    'front matter a set',
    '---\n!!set\n? a\n---\n',
    { front: { lines: ['---\n', '!!set\n', '? a\n', '---\n'], error: 'the front matter is not a mapping' }, lines: [], sections: [] },
  ],
  [
    'byte order mark',
    '\uFEFF---\n# a comment: 1\n---\n## Log ##\n',
    {
      front: { lines: ['\uFEFF---\n', '# a comment: 1\n', '---\n'], data: {}, raw: {}, links: [] },
      lines: [],
      sections: [{ level: 2, title: 'Log', heading: '## Log ##\n', lines: [] }],
    },
  ],
  [
    'front matter null',
    '---\nnull\n---\n',
    { front: { lines: ['---\n', 'null\n', '---\n'], error: 'the front matter is not a mapping' }, lines: [], sections: [] },
  ],
  [
    'byte order mark before a heading',
    '\uFEFF# Title\n- a\n',
    { lines: [], sections: [{ level: 1, title: 'Title', heading: '\uFEFF# Title\n', lines: ['- a\n'] }] },
  ],
  [
    'inline code span at line start',
    '```npm i``` ran fine\n## Log\n',
    { lines: ['```npm i``` ran fine\n'], sections: [{ level: 2, title: 'Log', heading: '## Log\n', lines: [] }] },
  ],
  ['empty', '', { lines: [], sections: [] }],
])('round trip edge cases: %s', (_, text, note) => {
  const parsed = parse(text);
  expect(parsed).toEqual(note);
  expect(serialize(parsed)).toBe(text);
});

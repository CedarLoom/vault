import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { day } from '../src/day.ts';

// A scratch vault: no test reaches the real vault.
let vault: string;
beforeEach(() => {
  vault = mkdtempSync(join(tmpdir(), 'day-vault-'));
  mkdirSync(join(vault, 'daily'));
});
afterEach(() => rmSync(vault, { recursive: true, force: true }));
const note = (date: string, ...rows: string[]) => writeFileSync(join(vault, 'daily', `${date}.md`), [`# ${date}`, '', ...rows, ''].join('\n'));
const ask = (id: string, text: string) => `- Ask ${id}: ${text} Answer "${id} yes" or "${id} no".`;

test('day parts: the newest run review, its unanswered questions and the meetings with lines in 7 days', () => {
  // Before the 7 days: left out.
  note('2026-12-06', '## Meetings', '', '### 08:00 Old', '', '- Too old (source: chat)');
  note('2026-12-10', '## Review', '', '### Tasks', '', '- Older review', '', '### Health', '', ask('H-0000000c', 'Old question?'));
  note('2026-12-12',
    '## Meetings', '', '### 09:30 Sync ^m1a2b3c', '', '- Agreed to ship on Friday (source: chat)', '', '### 11:00 No notes', '',
    '## Review', '', '### Tasks', '', '- [ ] Fix the refund call [due:: 2026-12-12]', '', '```', '### Not a block', '```', '',
    '### Visibility chances', '', '- None', '',
    '### Health', '', ask('H-0000000a', 'Merge A into B?'), ask('H-0000000b', 'Archive C?'));
  // An answer alone writes a Health block: it answers, and the review stays the run's.
  note('2026-12-13', '## Review', '', '### Health', '', '- H-0000000a: yes');
  expect(day(vault, '2026-12-13')).toEqual({
    review: {
      note: 'daily/2026-12-12.md',
      blocks: [
        { title: 'Tasks', lines: ['- [ ] Fix the refund call [due:: 2026-12-12]'] },
        { title: 'Visibility chances', lines: ['- None'] },
      ],
    },
    questions: [{ id: 'H-0000000b', text: 'Archive C?' }],
    meetings: [{ note: 'daily/2026-12-12.md', line: 5, title: '09:30 Sync', lines: ['- Agreed to ship on Friday (source: chat)'] }],
    unreadable: [],
  });
});

test('day parts: of two runs in one note, the later review and its questions count; a meeting keeps its deeper headings', () => {
  note('2026-12-13',
    '## Meetings', '', '### 14:00 Retro', '', '#### Decisions', '', '- Keep the Friday demo (source: chat)', '',
    '## Review', '', '### Tasks', '', '- Morning', '', '### Health', '', ask('H-0000000a', 'Merge A into B?'), ask('H-0000000b', 'Archive C?'), '',
    '## Review', '', '### Tasks', '', '- Afternoon', '', '#### Due later', '', '- Next week', '', '### Health', '', ask('H-0000000b', 'Archive C?'), '',
    '## Review ##', '', '### Health', '', ask('H-0000000d', 'Not a run?'));
  expect(day(vault, '2026-12-13')).toEqual({
    review: { note: 'daily/2026-12-13.md', blocks: [{ title: 'Tasks', lines: ['- Afternoon', '#### Due later', '- Next week'] }] },
    questions: [{ id: 'H-0000000b', text: 'Archive C?' }],
    meetings: [{ note: 'daily/2026-12-13.md', line: 5, title: '14:00 Retro', lines: ['#### Decisions', '- Keep the Friday demo (source: chat)'] }],
    unreadable: [],
  });
});

test('day parts: no daily note in 7 days gives none; a linked or broken daily note is listed unread, the others are read', () => {
  expect(day(vault, '2026-12-13')).toEqual({ review: null, questions: [], meetings: [], unreadable: [] });
  writeFileSync(join(vault, 'elsewhere.md'), '## Review\n\n### Tasks\n\n- Linked\n');
  symlinkSync(join(vault, 'elsewhere.md'), join(vault, 'daily', '2026-12-13.md'));
  writeFileSync(join(vault, 'daily', '2026-12-12.md'), Buffer.from([0x23, 0x20, 0xff, 0x0a]));
  note('2026-12-11', '## Review', '', '### Tasks', '', '- Read');
  expect(day(vault, '2026-12-13')).toEqual({
    review: { note: 'daily/2026-12-11.md', blocks: [{ title: 'Tasks', lines: ['- Read'] }] }, questions: [], meetings: [],
    unreadable: ['daily/2026-12-12.md is not valid UTF-8', 'daily/2026-12-13.md is a symbolic link'],
  });
});

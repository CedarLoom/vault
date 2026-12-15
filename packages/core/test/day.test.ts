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
const ok = '- Ok: 12 notes checked, inbox empty, nothing for you.';

test('day parts: the newest run review without its Health block and the meetings with lines in 7 days', () => {
  // Before the 7 days: left out.
  note('2026-12-06', '## Meetings', '', '### 08:00 Old', '', '- Too old (source: chat)');
  note('2026-12-10', '## Review', '', '### Tasks', '', '- Older review', '', '### Health', '', ok);
  note('2026-12-12',
    '## Meetings', '', '### 09:30 Sync ^m1a2b3c', '', '- Agreed to ship on Friday (source: chat)', '', '### 11:00 No notes', '',
    '## Review', '', '### Tasks', '', '- [ ] Fix the refund call [due:: 2026-12-12]', '', '```', '### Not a block', '```', '',
    '### Visibility chances', '', '- None', '',
    '### Health', '', '- Done H-0000000a: moved "inbox/a.txt" to "archive/2026-12-12/a.txt"');
  // A review of a Health block alone is no run's: the review stays the one before it.
  note('2026-12-13', '## Review', '', '### Health', '', ok);
  expect(day(vault, '2026-12-13')).toEqual({
    review: {
      note: 'daily/2026-12-12.md',
      blocks: [
        { title: 'Tasks', lines: ['- [ ] Fix the refund call [due:: 2026-12-12]'] },
        { title: 'Visibility chances', lines: ['- None'] },
      ],
    },
    meetings: [{ note: 'daily/2026-12-12.md', line: 5, title: '09:30 Sync', lines: ['- Agreed to ship on Friday (source: chat)'] }],
    unreadable: [],
  });
});

test('day parts: of two runs in one note, the later review counts; a meeting keeps its deeper headings', () => {
  note('2026-12-13',
    '## Meetings', '', '### 14:00 Retro', '', '#### Decisions', '', '- Keep the Friday demo (source: chat)', '',
    '## Review', '', '### Tasks', '', '- Morning', '', '### Health', '', ok, '',
    '## Review', '', '### Tasks', '', '- Afternoon', '', '#### Due later', '', '- Next week', '', '### Health', '', '#### Not a block', '', ok, '',
    '## Review ##', '', '### Health', '', ok);
  expect(day(vault, '2026-12-13')).toEqual({
    review: { note: 'daily/2026-12-13.md', blocks: [{ title: 'Tasks', lines: ['- Afternoon', '#### Due later', '- Next week'] }] },
    meetings: [{ note: 'daily/2026-12-13.md', line: 5, title: '14:00 Retro', lines: ['#### Decisions', '- Keep the Friday demo (source: chat)'] }],
    unreadable: [],
  });
});

test('day parts: no daily note in 7 days gives none; a linked or broken daily note is listed unread, the others are read', () => {
  expect(day(vault, '2026-12-13')).toEqual({ review: null, meetings: [], unreadable: [] });
  writeFileSync(join(vault, 'elsewhere.md'), '## Review\n\n### Tasks\n\n- Linked\n');
  symlinkSync(join(vault, 'elsewhere.md'), join(vault, 'daily', '2026-12-13.md'));
  writeFileSync(join(vault, 'daily', '2026-12-12.md'), Buffer.from([0x23, 0x20, 0xff, 0x0a]));
  note('2026-12-11', '## Review', '', '### Tasks', '', '- Read');
  expect(day(vault, '2026-12-13')).toEqual({
    review: { note: 'daily/2026-12-11.md', blocks: [{ title: 'Tasks', lines: ['- Read'] }] }, meetings: [],
    unreadable: ['daily/2026-12-12.md is not valid UTF-8', 'daily/2026-12-13.md is a symbolic link'],
  });
});

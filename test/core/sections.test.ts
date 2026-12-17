import { expect, test } from 'vitest';
import { addLines } from '../../src/core/sections.ts';

test('addLines gives a CRLF note CRLF rows and one CR on a last row cut after its CR', () => {
  expect(addLines('n.md', '## Open\r\n\r\n- a', ['## Open'], ['- b'], true)).toBe('## Open\r\n\r\n- a\r\n- b\r\n');
  expect(addLines('n.md', '## Open\r\n\r\n- a\r', ['## Open'], ['- b'], true)).toBe('## Open\r\n\r\n- a\r\n- b\r\n');
  expect(addLines('n.md', '## Open\n\n- a\n', ['## Open'], ['- b'], true)).toBe('## Open\n\n- a\n- b\n');
});

test('addLines adds a list once under a missing heading as under a held one: a line an earlier line holds stays out', () => {
  // The daily run's mode: a row holds a line it starts with.
  const lines = ['- ab', '- a', '- ab'];
  expect(addLines('n.md', '# Day\n', ['## Tasks'], lines)).toBe('# Day\n\n## Tasks\n\n- ab\n');
  expect(addLines('n.md', '# Day\n\n## Tasks\n', ['## Tasks'], lines)).toBe('# Day\n\n## Tasks\n\n- ab\n');
  // The exact mode of a view placed at a heading: each distinct line once.
  expect(addLines('n.md', '# Log\n', ['## Run'], lines, true)).toBe('# Log\n\n## Run\n\n- ab\n- a\n');
});

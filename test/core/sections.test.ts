import { expect, test } from 'vitest';
import { addLines } from '../../src/core/sections.ts';

test('addLines gives a CRLF note CRLF rows and one CR on a last row cut after its CR', () => {
  expect(addLines('n.md', '## Open\r\n\r\n- a', ['## Open'], ['- b'], true)).toBe('## Open\r\n\r\n- a\r\n- b\r\n');
  expect(addLines('n.md', '## Open\r\n\r\n- a\r', ['## Open'], ['- b'], true)).toBe('## Open\r\n\r\n- a\r\n- b\r\n');
  expect(addLines('n.md', '## Open\n\n- a\n', ['## Open'], ['- b'], true)).toBe('## Open\n\n- a\n- b\n');
});

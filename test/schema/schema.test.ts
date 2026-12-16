import { expect, test } from 'vitest';
import { Config } from '../../src/schema/index.ts';

test('config: the offline and reminders keys of an older config stay valid and unread', () => {
  expect(Config.safeParse({ vault: '~/brain', offline: 'yes', reminders: false }).success).toBe(true);
});

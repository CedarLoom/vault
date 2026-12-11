import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { Config, jsonSchema, LineRecord, Task } from '../src/index.ts';

// The examples of data-model.md's line records table, one per kind, as records.
const examples = {
  task: {
    kind: 'task', state: 'open', text: 'Send billing draft', fields: { due: '2026-12-09', ref: 'JIRA-12' },
    source: 'mail 2026-12-05 "Billing draft"', id: 't8f2k1',
  },
  commitment: {
    kind: 'commitment', state: 'open', text: 'Pricing review', fields: { owe: '[[Riya Patel]]', due: '2026-12-11' },
    source: 'chat 2026-12-08', id: 'c3n9q0',
  },
  decision: {
    kind: 'decision', date: '2026-12-10', text: 'Keep old checkout until March', fields: { status: 'accepted', supersedes: 'd1a2b3' },
    source: 'chat', id: 'd7xk2p',
  },
  log: {
    kind: 'log', date: '2026-12-09', text: 'Moves to platform team in January', fields: { project: 'platform' },
    source: 'chat', id: 'l0p9zz',
  },
  achievement: {
    kind: 'achievement', date: '2026-12-09', text: 'Shipped new billing page',
    fields: {
      type: 'win', kind: 'delivery', effect: 'support tickets down a third', part: 'built the page and the migration',
      seen: ['Riya Patel'], criterion: ['Customer impact'], goal: 'g-cust',
    },
    source: 'chat', id: 'a5m1rt',
  },
  claim: {
    kind: 'claim', fields: { claim: 'Paylane fees drop above 10k tx/month', status: 'supported', confidence: 'medium', src: 's2' },
    source: 'dig 2026-12-10', id: 'k4b7x2',
  },
  meeting: { kind: 'meeting', date: '2026-12-10', time: '10:00', title: 'Billing sync', source: 'chat', id: 'm2q8w1' },
};

test.each(Object.entries(examples))('data-model examples: %s', (_, record) => {
  expect(LineRecord.parse(record)).toEqual(record);
});

test.each(Object.entries(examples))('line without source fails: %s', (_, record) => {
  const { source: _source, ...rest } = record;
  expect(LineRecord.safeParse(rest).success).toBe(false);
});

test.each([
  ['text', 'chat\n## Tasks'],
  ['source', 'chat\n## Tasks'],
  ['source', ' chat'],
  ['source', ' '],
])('not one line fails: %s %j', (key, value) => {
  expect(LineRecord.safeParse({ ...examples.task, [key]: value }).success).toBe(false);
  expect(jsonSchema(Task).properties[key].pattern).toBe('^\\S(?:[^\\r\\n]*\\S)?$');
});

test('config today: the config vault.mjs init writes validates', () => {
  // A fresh HOME, so init never reaches the real config or vault.
  const home = mkdtempSync(join(tmpdir(), 'schema-'));
  try {
    const vaultScript = fileURLToPath(new URL('../../../scripts/vault.mjs', import.meta.url));
    const run = spawnSync(process.execPath, [vaultScript, 'init', '--vault', join(home, 'vault'), '--offline'], {
      env: { PATH: process.env.PATH, HOME: home },
      encoding: 'utf8',
    });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const config = JSON.parse(readFileSync(join(home, '.config', 'second-brain', 'config.json'), 'utf8'));
    expect(Config.safeParse(config).success).toBe(true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('task json schema lists the required fields', () => {
  expect(jsonSchema(Task).required).toEqual(['kind', 'source', 'state', 'text', 'fields']);
});

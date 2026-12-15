import { spawn, spawnSync } from 'node:child_process';
import { cpSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../../cli/src/sb.ts', import.meta.url));
const golden = fileURLToPath(new URL('../../../test/golden/second-brain/ask/vault', import.meta.url));

// A scratch HOME per test that holds a copy of the golden ask vault and a config folder naming it: no test reaches the
// real config or vault. Each test closes its server.
const scratch: string[] = [];
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closing.splice(0).map((close) => close()));
  scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
function home() {
  const dir = mkdtempSync(join(tmpdir(), 'sb-mcp-'));
  scratch.push(dir);
  cpSync(golden, join(dir, 'vault'), { recursive: true });
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, 'config', 'config.json'), JSON.stringify({ vault: join(dir, 'vault') }));
  return dir;
}
const env = (dir: string) => ({ PATH: process.env.PATH!, HOME: dir, SECOND_BRAIN_HOME: join(dir, 'config') });

// `sb mcp` spawned as a host spawns it, with a client of the SDK on its standard input and output.
async function connect(dir: string) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [sb, 'mcp'], env: env(dir), stderr: 'pipe' }));
  closing.push(() => client.close());
  return client;
}

test('tools list: the server lists the six read tools, each an sb command', async () => {
  const client = await connect(home());
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name)).toEqual(['get', 'search', 'related', 'timeline', 'open_items', 'brief']);
});

test('search schema: the search tool takes the options of sb search', async () => {
  const client = await connect(home());
  const { tools } = await client.listTools();
  expect(tools.find((tool) => tool.name === 'search')!.inputSchema).toEqual(SCHEMA);
});

test('search hits: search answers with the hits of sb search --json, each with note, line and id', async () => {
  const client = await connect(home());
  const result = await client.callTool({ name: 'search', arguments: { query: 'Sam Lee', kinds: ['commitment'], states: ['open'] } });
  expect(result.isError).toBeFalsy();
  expect(JSON.parse((result.content as { text: string }[])[0].text)).toEqual([
    {
      id: 'h:74162b4b0b8bf621f230e1a4f264c56cfb780075', kind: 'commitment', note: 'projects/web-shop.md', line: 18,
      heading: 'Commitments', text: 'Share the vendor review notes [owe:: [[Sam Lee]]]', state: 'open', occurred_on: null,
    },
    {
      id: 'h:845df6ae0f1e24d9f867695e60cc77e0f8d368fa', kind: 'commitment', note: 'projects/web-shop.md', line: 16,
      heading: 'Commitments', text: 'Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12]', state: 'open',
      occurred_on: '2026-12-12',
    },
  ]);
  // An unknown kind, or an option sb search does not know, is refused, not left out.
  for (const args of [{ query: 'Sam', kinds: ['note'] }, { query: 'Sam', kind: ['decision'] }]) {
    expect((await client.callTool({ name: 'search', arguments: args })).isError).toBe(true);
  }
});

test('tools answer: related, timeline, open_items and brief answer what their sb command prints with --json', async () => {
  const dir = home();
  const client = await connect(dir);
  for (const [name, args, command] of [
    ['related', { start: 'projects/web-shop.md', depth: 2 }, ['related', 'projects/web-shop.md', '--depth', '2']],
    ['timeline', { person: 'Sam Lee', kinds: ['commitment'], limit: 3 }, ['timeline', '--person', 'Sam Lee', '--kind', 'commitment', '--limit', '3']],
    ['open_items', { kinds: ['task'] }, ['open', '--kind', 'task']],
    ['brief', { date: '2026-12-14' }, ['brief', '--date', '2026-12-14']],
  ] as const) {
    const result = await client.callTool({ name, arguments: args });
    const cli = spawnSync(process.execPath, [sb, ...command, '--json'], { env: env(dir), encoding: 'utf8' });
    expect([name, JSON.parse((result.content as { text: string }[])[0].text)]).toEqual([name, JSON.parse(cli.stdout)]);
  }
  const text = async (name: string, args: object) => JSON.parse(((await client.callTool({ name, arguments: args })).content as { text: string }[])[0].text);
  expect(await text('open_items', { kinds: ['task'] })).toEqual([{
    id: 'h:fa0016281309dc5663a7fc3d74434b9e9a328e06', kind: 'task', note: 'projects/web-shop.md', line: 29, heading: 'Tasks',
    text: 'Fix the refund call that fails with a 422', state: 'open', occurred_on: null, due: null, completed_on: null,
  }]);
  expect(await text('brief', { date: '2026-12-14' })).toMatchObject({
    date: '2026-12-14', overdue: [{ id: 'h:845df6ae0f1e24d9f867695e60cc77e0f8d368fa', due: '2026-12-12' }], open: { task: 1, commitment: 2 },
  });
});

test('clean stdout: every line on stdout is a JSON-RPC message, and a skipped note goes to stderr', async () => {
  const dir = home();
  // A note with a second hard link is one get skips.
  linkSync(join(dir, 'vault', 'projects', 'web-shop.md'), join(dir, 'vault', 'projects', 'twin.md'));
  const child = spawn(process.execPath, [sb, 'mcp'], { env: env(dir), stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  closing.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/call', params: { name: 'get', arguments: { id: 'nothing' } } });
  let gone = false;
  child.on('exit', () => (gone = true));
  // Both answers, within 20 seconds, under the test's own limit; afterEach ends the child either way.
  const deadline = Date.now() + 20_000;
  await new Promise<void>((resolve, reject) => {
    const wait = () => {
      if (stdout.split('\n').filter(Boolean).length >= 2) resolve();
      else if (gone) reject(new Error(`sb mcp ended early: ${stderr}`));
      else if (Date.now() > deadline) reject(new Error(`sb mcp sent ${JSON.stringify(stdout)} in 20 seconds: ${stderr}`));
      else setTimeout(wait, 20);
    };
    wait();
  });
  child.stdin.end();
  expect(await exited).toBe(0);
  const lines = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  expect(lines.map(({ jsonrpc, id }) => [jsonrpc, id])).toEqual([['2.0', 1], ['2.0', 2]]);
  expect(lines[1].result).toEqual({ content: [{ type: 'text', text: 'no line holds ^nothing' }], isError: true });
  expect(stderr).toMatch(/^sb mcp: get skipped projects\/(twin|web-shop)\.md: /m);
});

// zod's ISO date pattern, as the schema of sb's dates gives it.
const pattern = '^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$';
const SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    query: { type: 'string', minLength: 1, description: 'the words to find' },
    kinds: {
      type: 'array', description: 'keeps the records of these kinds',
      items: { type: 'string', enum: ['task', 'commitment', 'decision', 'log', 'achievement', 'claim', 'meeting'] },
    },
    states: {
      type: 'array', description: 'keeps the records in these states',
      items: { type: 'string', enum: ['open', 'doing', 'done', 'cancelled', 'accepted', 'superseded', 'hypothesis', 'supported', 'refuted', 'outdated'] },
    },
    since: { type: 'string', format: 'date', pattern, description: 'the earliest date, YYYY-MM-DD, inclusive' },
    until: { type: 'string', format: 'date', pattern, description: 'the latest date, YYYY-MM-DD, inclusive' },
    limit: { type: 'integer', minimum: 1, maximum: 9999, default: 20, description: 'the most results, from 1 to 9999' },
  },
  required: ['query'],
  additionalProperties: false,
};

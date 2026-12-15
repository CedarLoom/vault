// `sb mcp`: a stdio MCP server on the official TypeScript SDK. Its read tools mirror the sb commands get, search,
// related, timeline, open and brief, take their options, and call the same functions of packages/index. Each tool but
// get syncs the index in the config folder first, which writes only index.sqlite there and nothing to the vault. A tool
// answers with the JSON its command prints with --json; a call the command refuses, or an error, is a tool error.
// An option the command does not know is refused, as the command refuses it. The vault is read from the config at each
// call, as each command reads it. Stdout carries only JSON-RPC: what a command prints to stderr, such as the notes get
// skipped, goes to stderr.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { localDate } from '@second-brain/core';
import { brief, findIndexedItem, openItems, related, search, sync, timeline } from '@second-brain/index';
import { Claim, Decision, IsoDate, LineRecord, Task } from '@second-brain/schema';
import { z } from 'zod';

const kinds = LineRecord.options.map((option) => option.shape.kind.value);
const states = [...new Set<string>([
  ...Task.shape.state.options, ...Decision.shape.fields.shape.status.options, ...Claim.shape.fields.shape.status.options,
])];
const limit = (fallback?: number) => {
  const count = z.number().int().min(1).max(9999).describe('the most results, from 1 to 9999');
  return fallback === undefined ? count.optional() : count.default(fallback);
};
const person = z.string().optional().describe('keeps the records that involve the person or link to them, and those in their note');
const since = IsoDate.optional().describe('the earliest date, YYYY-MM-DD, inclusive');
const until = IsoDate.optional().describe('the latest date, YYYY-MM-DD, inclusive');

// The server of the vault `vault()` names, its index in the config folder `home`. `version` is the version of sb.
export function server(home: string, vault: () => string, version: string) {
  const mcp = new McpServer({ name: 'second-brain', version });
  const answer = (query: () => unknown) => {
    try {
      return { content: [{ type: 'text' as const, text: JSON.stringify(query()) }] };
    } catch (error) {
      return { content: [{ type: 'text' as const, text: (error as Error).message }], isError: true };
    }
  };
  const synced = (query: (root: string) => unknown) => answer(() => {
    const root = vault();
    sync(root, home);
    return query(root);
  });
  mcp.registerTool('get', {
    description: 'The record of a search id, as sb get: its note, line number, line and parsed record.',
    inputSchema: z.strictObject({ id: z.string().regex(/^\^?(?:[A-Za-z0-9-]+|h:[0-9a-f]{40})$/).describe('a block id, with or without its caret, or an h: id') }),
  }, ({ id }) => answer(() => {
    const { found, skipped } = findIndexedItem(vault(), id.replace(/^\^/, ''));
    for (const { note, reason } of skipped) console.error(`sb mcp: get skipped ${note}: ${reason}`);
    if (found === undefined) throw new Error(`no line holds ^${id.replace(/^\^/, '')}`);
    return found;
  }));
  mcp.registerTool('search', {
    description: 'The line records whose text holds every word of the query, in any case and without diacritics, best match first, as sb search.',
    inputSchema: z.strictObject({
      query: z.string().min(1).describe('the words to find'),
      kinds: z.array(z.enum(kinds)).optional().describe('keeps the records of these kinds'),
      states: z.array(z.enum(states)).optional().describe('keeps the records in these states'),
      since, until, limit: limit(20),
    }),
  }, ({ query, ...filters }) => synced(() => search(home, query, filters)));
  mcp.registerTool('related', {
    description: 'The notes, records and names within depth links of a note, by its path, name or alias, or of a record, by its id, nearest first, as sb related.',
    inputSchema: z.strictObject({
      start: z.string().min(1).describe('a note path, name or alias, or a record id'),
      depth: z.number().int().min(1).max(9).default(1).describe('the most links away, from 1 to 9'),
    }),
  }, ({ start, depth }) => synced(() => related(home, start, depth)));
  mcp.registerTool('timeline', {
    description: 'The records with a date, oldest first: a leading date, else a due date, else a completion date, as sb timeline.',
    inputSchema: z.strictObject({ person, kinds: z.array(z.enum(kinds)).optional().describe('keeps the records of these kinds'), since, until, limit: limit() }),
  }, (selection) => synced(() => timeline(home, selection)));
  mcp.registerTool('open_items', {
    description: 'The open tasks and commitments, in progress included, by due date, those without one last, as sb open.',
    inputSchema: z.strictObject({ person, kinds: z.array(z.enum(['task', 'commitment'])).optional().describe('keeps tasks or commitments'), limit: limit() }),
  }, (selection) => synced(() => openItems(home, selection)));
  mcp.registerTool('brief', {
    description: 'The brief of a date, as sb brief: open tasks and commitments overdue, due on it and due in the 7 days after it, what was done and decided in the 7 days up to it, and the daily review.',
    inputSchema: z.strictObject({ date: IsoDate.optional().describe('the date, YYYY-MM-DD; today by default') }),
  }, ({ date }) => synced((root) => brief(home, root, date ?? localDate())));
  return mcp;
}

// Serves the vault on standard input and output until the client closes standard input, or standard output.
export async function serve(home: string, vault: () => string, version: string) {
  // A client that closed standard output reads no more answers: the server ends as on a closed standard input. Any other
  // error of standard output is one.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') console.error(`sb mcp: ${error.message}`);
    process.exit(error.code === 'EPIPE' ? 0 : 1);
  });
  await server(home, vault, version).connect(new StdioServerTransport());
}

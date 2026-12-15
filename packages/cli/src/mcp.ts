// `sb mcp`: starts the stdio MCP server of packages/mcp on the configured vault, with the read tools get, search,
// related, timeline, open_items and brief, each the sb command of its name. It serves until the client closes standard
// input. Each tool reads the vault from the config, as each command does. Stdout carries only JSON-RPC. Exit 2 on a bad
// call or when the config names no vault at the start.
import { serve } from '@second-brain/mcp';
import { configHome, configuredVault } from './config.ts';

export async function mcp(args: string[], version: string): Promise<number> {
  if (args.length > 0) {
    console.error('usage: sb mcp');
    return 2;
  }
  let home;
  try {
    home = configHome();
    configuredVault();
  } catch (error) {
    console.error(`sb mcp: ${(error as Error).message}`);
    return 2;
  }
  await serve(home, configuredVault, version);
  return 0;
}

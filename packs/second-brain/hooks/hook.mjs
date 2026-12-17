import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HINT = 'second-brain: run /brain-setup to configure your vault.';
const HOSTS = new Set(['claude-code', 'codex', 'antigravity', 'copilot']);
const args = process.argv.slice(2);
const hi = args.indexOf('--host');
const host = hi !== -1 ? args[hi + 1] : '';

function format(text) {
  if (host === 'antigravity') return { injectSteps: [{ systemMessage: { systemMessage: text } }] };
  if (host === 'copilot') return { additionalContext: text };
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } };
}

function loadText() {
  const env = process.env.CVAULT_HOME;
  const home = env && env.trim() ? resolve(env) : join(homedir(), '.config', 'cvault');
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  } catch {
    return HINT;
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || cfg.mode !== 'personal') {
    return HINT;
  }
  if (typeof cfg.vault !== 'string' || !cfg.vault.trim()) return HINT;
  const vault = cfg.vault.trim();
  const dir = dirname(fileURLToPath(import.meta.url));
  const session = readFileSync(join(dir, '..', 'templates', 'session.md'), 'utf8').trimEnd();
  return `vault: ${vault}\ninbox: ${join(vault, 'inbox')}/\nrules: ${join(vault, 'rules.md')}\n${session}`;
}

if (args.includes('start') && HOSTS.has(host)) {
  process.stdout.write(`${JSON.stringify(format(loadText()))}\n`);
}

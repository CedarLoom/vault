#!/usr/bin/env node
// Strict standalone verification for a cedarloom-wiki team vault and Hermes profile.
// Uses only Node.js built-in modules (Node >= 22, zero external npm dependencies).
// Usage:
//   node check.mjs [--profile <name>] [--cvault-home <path>] [--hermes-root <path>] [--skills-dir <path>] [--json]

import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_GITIGNORE = [
  '/inbox/',
  '/archive/',
  '/skipped.log',
  '/.obsidian/workspace*.json',
];
const REQUIRED_CRON_JOBS = ['wiki-check', 'wiki-ingest', 'wiki-lint'];
const GUARD_FILES = ['plugin.yaml', '__init__.py'];
const PROFILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const INT_OR_FLOAT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const HEX_RE = /^0x[0-9a-fA-F]+$/;
const OCT_RE = /^0o[0-7]+$/;
const BLOCK_SCALAR_RE = /^[|>][+-]?\d*$/;

function expandHome(rawPath) {
  if (rawPath === '~') return homedir();
  if (rawPath.startsWith('~/')) return join(homedir(), rawPath.slice(2));
  return rawPath;
}

function realpathOrResolve(targetPath) {
  const abs = resolve(expandHome(targetPath));
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function lstatOrNull(targetPath) {
  try {
    return lstatSync(targetPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function usage() {
  return (
    'Usage: node check.mjs [--profile <name>] [--cvault-home <path>] ' +
    '[--hermes-root <path>] [--skills-dir <path>] [--json]'
  );
}

function parseArgs(argv) {
  const defaultSkillsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const opts = {
    profile: 'wiki',
    cvaultHome: process.env.CVAULT_HOME || join(homedir(), '.config', 'cvault'),
    hermesRoot: join(homedir(), '.hermes'),
    skillsDir: defaultSkillsDir,
    json: false,
  };
  const valueFlags = new Map([
    ['--profile', 'profile'],
    ['--cvault-home', 'cvaultHome'],
    ['--hermes-root', 'hermesRoot'],
    ['--skills-dir', 'skillsDir'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      opts.json = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      console.log(usage());
      process.exit(0);
    }
    const field = valueFlags.get(arg);
    if (!field) {
      throw new Error(`unknown argument: ${arg}\n${usage()}`);
    }
    if (i + 1 >= argv.length || !argv[i + 1]) {
      throw new Error(`missing value for ${arg}\n${usage()}`);
    }
    opts[field] = argv[i + 1];
    i += 1;
  }
  if (!PROFILE_RE.test(opts.profile)) {
    throw new Error(`invalid --profile ${JSON.stringify(opts.profile)}`);
  }
  return {
    profile: opts.profile,
    cvaultHome: resolve(expandHome(opts.cvaultHome)),
    hermesRoot: resolve(expandHome(opts.hermesRoot)),
    skillsDir: resolve(expandHome(opts.skillsDir)),
    json: opts.json,
  };
}

function runCmd(cmd, args, { cwd, env } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env: env ?? process.env,
    encoding: 'utf8',
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    ok: !res.error && res.status === 0,
    status: res.status ?? 1,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
    error: res.error ? res.error.message : '',
  };
}

function canStartQuote(text, index) {
  if (index === 0) return true;
  const prev = text[index - 1];
  return prev === ' ' || prev === '\t' || prev === ':' || prev === ',' || prev === '[' || prev === '{';
}

function stripInlineComment(text) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else quote = null;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && canStartQuote(text, i)) {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
      return text.slice(0, i).trimEnd();
    }
  }
  if (quote !== null) throw new Error('unclosed quoted string');
  return text.trimEnd();
}

function parseQuotedString(raw, startIndex = 0) {
  const quote = raw[startIndex];
  if (quote === '"') {
    let escaped = false;
    for (let i = startIndex + 1; i < raw.length; i += 1) {
      const ch = raw[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        const token = raw.slice(startIndex, i + 1);
        return { value: JSON.parse(token), end: i + 1 };
      }
    }
    throw new Error('unclosed double-quoted string');
  }
  let out = '';
  for (let i = startIndex + 1; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "'") {
      if (raw[i + 1] === "'") {
        out += "'";
        i += 1;
      } else {
        return { value: out, end: i + 1 };
      }
    } else {
      out += ch;
    }
  }
  throw new Error('unclosed single-quoted string');
}

function parseScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === 'null' || trimmed === '~') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed[0] === '"' || trimmed[0] === "'") {
    const parsed = parseQuotedString(trimmed, 0);
    if (parsed.end !== trimmed.length) throw new Error(`unexpected trailing characters after quoted string`);
    return parsed.value;
  }
  if (HEX_RE.test(trimmed)) return Number.parseInt(trimmed.slice(2), 16);
  if (OCT_RE.test(trimmed)) return Number.parseInt(trimmed.slice(2), 8);
  if (INT_OR_FLOAT_RE.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isNaN(num)) return num;
  }
  return trimmed;
}

function splitFlow(inner, delimiter) {
  const parts = [];
  let buf = '';
  let quote = null;
  let escaped = false;
  let sq = 0;
  let cu = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }
    if (quote === '"') {
      buf += ch;
      if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      buf += ch;
      if (ch === "'") {
        if (inner[i + 1] === "'") {
          buf += "'";
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && canStartQuote(inner, i)) {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '[') sq += 1;
    else if (ch === ']') sq -= 1;
    else if (ch === '{') cu += 1;
    else if (ch === '}') cu -= 1;
    if (sq < 0 || cu < 0) throw new Error(`unexpected closing delimiter '${ch}'`);
    if (ch === delimiter && sq === 0 && cu === 0) {
      parts.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (quote !== null || sq !== 0 || cu !== 0) throw new Error('unclosed flow collection or string');
  if (buf.trim() !== '' || parts.length > 0) parts.push(buf);
  return parts;
}

function parseFlowValue(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    if (!trimmed.endsWith(']')) throw new Error('unclosed flow sequence');
    const inner = trimmed.slice(1, -1).trim();
    if (inner === '') return [];
    const items = splitFlow(inner, ',');
    const out = [];
    for (let i = 0; i < items.length; i += 1) {
      const part = items[i].trim();
      if (part === '' && i === items.length - 1) continue;
      if (part === '') throw new Error('empty element in flow sequence');
      out.push(parseFlowValue(part));
    }
    return out;
  }
  if (trimmed.startsWith('{')) {
    if (!trimmed.endsWith('}')) throw new Error('unclosed flow mapping');
    const inner = trimmed.slice(1, -1).trim();
    if (inner === '') return {};
    const entries = splitFlow(inner, ',');
    const obj = {};
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i].trim();
      if (entry === '' && i === entries.length - 1) continue;
      const kv = splitMappingLine(entry);
      if (!kv) throw new Error(`invalid flow mapping entry: ${entry}`);
      obj[kv.key] = parseFlowValue(kv.rest);
    }
    return obj;
  }
  return parseScalar(trimmed);
}

function splitMappingLine(content) {
  let key;
  let afterKey;
  if (content[0] === '"' || content[0] === "'") {
    const parsed = parseQuotedString(content, 0);
    key = String(parsed.value);
    afterKey = content.slice(parsed.end);
    const match = /^[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/.exec(afterKey);
    if (!match) return null;
    return { key, rest: (match[1] ?? '').trim() };
  }
  const match = /^([^:#[\]{},][^:]*?)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/.exec(content);
  if (!match) return null;
  key = match[1].trim();
  if (!key) return null;
  return { key, rest: (match[2] ?? '').trim() };
}

function hasBalancedFlow(text) {
  let quote = null;
  let escaped = false;
  let sq = 0;
  let cu = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else quote = null;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && canStartQuote(text, i)) {
      quote = ch;
      continue;
    }
    if (ch === '[') sq += 1;
    else if (ch === ']') sq -= 1;
    else if (ch === '{') cu += 1;
    else if (ch === '}') cu -= 1;
  }
  return quote === null && sq === 0 && cu === 0;
}

export function parseYaml(text) {
  const rawLines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const lines = [];
  let inBlockScalar = false;
  let blockParentIndent = -1;
  let blockContentIndent = -1;
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (inBlockScalar) {
      if (line.trim() === '') continue;
      let ind = 0;
      while (ind < line.length && line[ind] === ' ') ind += 1;
      if (blockContentIndent === -1) {
        if (ind > blockParentIndent) {
          blockContentIndent = ind;
          continue;
        }
        inBlockScalar = false;
      } else if (ind >= blockContentIndent) {
        continue;
      } else {
        inBlockScalar = false;
      }
    }
    let indent = 0;
    while (indent < line.length && line[indent] === ' ') indent += 1;
    if (line[indent] === '\t') {
      throw new Error(`line ${i + 1}: tab character is not allowed in indentation`);
    }
    const stripped = stripInlineComment(line.slice(indent));
    if (stripped === '' || stripped === '---' || stripped === '...') continue;
    lines.push({ lineNo: i + 1, indent, content: stripped });
    const kv = splitMappingLine(stripped);
    if (kv && BLOCK_SCALAR_RE.test(kv.rest)) {
      inBlockScalar = true;
      blockParentIndent = indent;
      blockContentIndent = -1;
    } else if (stripped.startsWith('- ') && BLOCK_SCALAR_RE.test(stripped.slice(2).trim())) {
      inBlockScalar = true;
      blockParentIndent = indent;
      blockContentIndent = -1;
    }
  }

  let pos = 0;

  function consumeBlockScalar(parentIndent, headerLineNo) {
    const startIdx = headerLineNo;
    let blockIndent = -1;
    const collected = [];
    for (let i = startIdx; i < rawLines.length; i += 1) {
      const rl = rawLines[i];
      if (rl.trim() === '') {
        collected.push('');
        continue;
      }
      let ind = 0;
      while (ind < rl.length && rl[ind] === ' ') ind += 1;
      if (blockIndent === -1) {
        if (ind <= parentIndent) break;
        blockIndent = ind;
      } else if (ind < blockIndent) {
        break;
      }
      collected.push(rl.slice(blockIndent));
      while (pos < lines.length && lines[pos].lineNo <= i + 1) pos += 1;
    }
    return collected.join('\n');
  }

  function consumeFlow(initial, parentLineNo) {
    let combined = initial;
    while (!hasBalancedFlow(combined)) {
      if (pos >= lines.length) throw new Error(`line ${parentLineNo}: unclosed flow collection`);
      combined += ` ${lines[pos].content}`;
      pos += 1;
    }
    return parseFlowValue(combined);
  }

  function parseValue(rest, parentIndent, lineNo) {
    if (BLOCK_SCALAR_RE.test(rest)) {
      return consumeBlockScalar(parentIndent, lineNo);
    }
    if (rest.startsWith('[') || rest.startsWith('{')) {
      return consumeFlow(rest, lineNo);
    }
    return parseScalar(rest);
  }

  function parseSequence(seqIndent) {
    const arr = [];
    while (pos < lines.length) {
      const cur = lines[pos];
      if (cur.indent < seqIndent) break;
      if (cur.indent > seqIndent) throw new Error(`line ${cur.lineNo}: unexpected indentation in sequence`);
      if (cur.content !== '-' && !cur.content.startsWith('- ')) break;
      pos += 1;
      const afterDash = cur.content === '-' ? '' : cur.content.slice(2).trim();
      if (afterDash === '') {
        if (pos < lines.length && lines[pos].indent > seqIndent) {
          arr.push(parseNode(lines[pos].indent));
        } else {
          arr.push(null);
        }
        continue;
      }
      if (!afterDash.startsWith('[') && !afterDash.startsWith('{')) {
        const inlineKv = splitMappingLine(afterDash);
        if (inlineKv) {
          const itemObj = {};
          const itemIndent = cur.indent + 2;
          if (inlineKv.rest === '') {
            itemObj[inlineKv.key] = pos < lines.length && lines[pos].indent > itemIndent
              ? parseNode(lines[pos].indent)
              : null;
          } else {
            itemObj[inlineKv.key] = parseValue(inlineKv.rest, itemIndent, cur.lineNo);
          }
          if (pos < lines.length && lines[pos].indent === itemIndent && !lines[pos].content.startsWith('- ')) {
            Object.assign(itemObj, parseMapping(itemIndent));
          }
          arr.push(itemObj);
          continue;
        }
      }
      arr.push(parseValue(afterDash, seqIndent, cur.lineNo));
    }
    return arr;
  }

  function parseMapping(mapIndent) {
    const obj = {};
    while (pos < lines.length) {
      const cur = lines[pos];
      if (cur.indent < mapIndent) break;
      if (cur.indent > mapIndent) throw new Error(`line ${cur.lineNo}: unexpected indentation in mapping`);
      if (cur.content === '-' || cur.content.startsWith('- ')) break;
      const kv = splitMappingLine(cur.content);
      if (!kv) throw new Error(`line ${cur.lineNo}: expected 'key: value' mapping entry`);
      pos += 1;
      if (kv.rest === '') {
        if (pos < lines.length) {
          const next = lines[pos];
          if (next.indent > mapIndent) {
            obj[kv.key] = parseNode(next.indent);
          } else if (next.indent === mapIndent && (next.content === '-' || next.content.startsWith('- '))) {
            obj[kv.key] = parseSequence(mapIndent);
          } else {
            obj[kv.key] = null;
          }
        } else {
          obj[kv.key] = null;
        }
      } else {
        obj[kv.key] = parseValue(kv.rest, mapIndent, cur.lineNo);
      }
    }
    return obj;
  }

  function parseNode(indent) {
    const cur = lines[pos];
    if (cur.content === '-' || cur.content.startsWith('- ')) {
      return parseSequence(indent);
    }
    if (cur.content.startsWith('{') || cur.content.startsWith('[')) {
      pos += 1;
      return consumeFlow(cur.content, cur.lineNo);
    }
    return parseMapping(indent);
  }

  if (lines.length === 0) return {};
  const root = parseNode(lines[0].indent);
  if (pos < lines.length) {
    throw new Error(`line ${lines[pos].lineNo}: unexpected trailing content`);
  }
  return root;
}

function parseEnvValue(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
    return trimmed.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  if (trimmed.length >= 2 && trimmed[0] === "'" && trimmed[trimmed.length - 1] === "'") {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function readEnvMap(envPath) {
  const text = readFileSync(envPath, 'utf8');
  const map = new Map();
  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(.*)$/.exec(trimmed);
    if (match) map.set(match[1], parseEnvValue(match[2]));
  }
  return map;
}

function resolveDefaultBranch(vaultPath) {
  const origin = runCmd('git', ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], { cwd: vaultPath });
  if (origin.ok && origin.stdout) {
    const name = origin.stdout.replace(/^refs\/remotes\/origin\//, '');
    if (name) return name;
  }
  for (const candidate of ['main', 'master']) {
    if (runCmd('git', ['show-ref', '--verify', '-q', `refs/heads/${candidate}`], { cwd: vaultPath }).ok) {
      return candidate;
    }
  }
  return 'main';
}

function checkCronJobs(profile) {
  const jsonRes = runCmd('hermes', ['-p', profile, 'cron', 'list', '--json']);
  let foundNames = null;
  if (jsonRes.ok && jsonRes.stdout) {
    try {
      const parsed = JSON.parse(jsonRes.stdout);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.jobs) ? parsed.jobs : null;
      if (list) {
        foundNames = new Set(
          list
            .map((item) => (typeof item === 'string' ? item : item?.name))
            .filter((name) => typeof name === 'string'),
        );
      }
    } catch {
      foundNames = null;
    }
  }
  if (!foundNames) {
    const textRes = runCmd('hermes', ['-p', profile, 'cron', 'list']);
    if (!textRes.ok) {
      return {
        ok: false,
        detail: textRes.stderr || textRes.stdout || textRes.error || `exit ${textRes.status}`,
      };
    }
    const output = textRes.stdout;
    const missing = REQUIRED_CRON_JOBS.filter(
      (job) => !new RegExp(`(^|[\\s|:,])${job}([\\s|:,]|$)`, 'm').test(output),
    );
    if (missing.length > 0) {
      return { ok: false, detail: `missing cron job(s): ${missing.join(', ')}` };
    }
    return { ok: true, detail: REQUIRED_CRON_JOBS.join(', ') };
  }
  const missing = REQUIRED_CRON_JOBS.filter((job) => !foundNames.has(job));
  if (missing.length > 0) {
    return { ok: false, detail: `missing cron job(s): ${missing.join(', ')}` };
  }
  return { ok: true, detail: REQUIRED_CRON_JOBS.join(', ') };
}

export function runChecks(opts) {
  const results = [];
  const pass = (name, detail) => results.push({ name, ok: true, detail });
  const fail = (name, detail) => results.push({ name, ok: false, detail });

  // 1. cvault CLI
  const cvaultRes = runCmd('cvault', ['--version']);
  if (cvaultRes.ok) pass('cvault', cvaultRes.stdout || 'installed');
  else fail('cvault', 'cvault is not installed or not on PATH');

  // 2. config.json
  const configPath = join(opts.cvaultHome, 'config.json');
  let config = null;
  const cfgStat = lstatOrNull(configPath);
  if (!cfgStat) {
    fail('config.json', `missing ${configPath}`);
  } else if (cfgStat.isSymbolicLink() || !cfgStat.isFile()) {
    fail('config.json', `${configPath} must be a regular file`);
  } else {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.vault !== 'string' || !parsed.vault) {
        fail('config.json', 'must contain a non-empty string "vault" field');
      } else {
        config = parsed;
        pass('config.json', configPath);
      }
    } catch (error) {
      fail('config.json', `invalid JSON: ${error.message}`);
    }
  }

  // 3. mode === "team"
  if (!config) {
    fail('mode', 'cannot verify without valid config.json');
  } else if (config.mode === 'team') {
    pass('mode', 'team');
  } else {
    fail('mode', `expected "team", got ${JSON.stringify(config.mode)}`);
  }

  // 4. vault directory
  let vaultPath = null;
  if (!config) {
    fail('vault', 'cannot verify without valid config.json');
  } else {
    const candidate = resolve(expandHome(config.vault));
    const vStat = lstatOrNull(candidate);
    if (!vStat) fail('vault', `missing ${candidate}`);
    else if (vStat.isSymbolicLink() || !vStat.isDirectory()) fail('vault', `${candidate} must be a real directory`);
    else {
      vaultPath = candidate;
      pass('vault', vaultPath);
    }
  }

  // 5-11. Vault git and wiki checks
  let gitDir = null;
  if (!vaultPath) {
    for (const name of ['git', 'git-identity', 'gitignore', 'pre-commit', 'branch', 'wiki-checks', 'rules.md']) {
      fail(name, 'cannot verify without vault directory');
    }
  } else {
    const gitEntry = lstatOrNull(join(vaultPath, '.git'));
    const inside = gitEntry ? runCmd('git', ['rev-parse', '--is-inside-work-tree'], { cwd: vaultPath }) : { ok: false };
    if (inside.ok && inside.stdout === 'true') {
      const gd = runCmd('git', ['rev-parse', '--git-dir'], { cwd: vaultPath });
      gitDir = gd.ok ? (isAbsolute(gd.stdout) ? gd.stdout : resolve(vaultPath, gd.stdout)) : join(vaultPath, '.git');
      pass('git', vaultPath);
    } else {
      fail('git', `${vaultPath} is not a git repository`);
    }

    const userName = runCmd('git', ['config', 'user.name'], { cwd: vaultPath });
    const userEmail = runCmd('git', ['config', 'user.email'], { cwd: vaultPath });
    if (userName.ok && userName.stdout && userEmail.ok && userEmail.stdout) {
      pass('git-identity', 'user.name and user.email set');
    } else {
      fail('git-identity', 'git user.name and user.email must both be configured');
    }

    const giPath = join(vaultPath, '.gitignore');
    const giStat = lstatOrNull(giPath);
    if (!giStat || giStat.isSymbolicLink() || !giStat.isFile()) {
      fail('gitignore', `missing ${giPath}`);
    } else {
      const lines = new Set(readFileSync(giPath, 'utf8').split(/\r?\n/).map((l) => l.trim()));
      const missing = REQUIRED_GITIGNORE.filter((entry) => !lines.has(entry));
      if (missing.length === 0) pass('gitignore', 'required entries present');
      else fail('gitignore', `missing entries: ${missing.join(', ')}`);
    }

    if (!gitDir) {
      fail('pre-commit', 'cannot verify without git repository');
    } else {
      // Where git looks for the hook: core.hooksPath and linked worktrees move it.
      const gp = runCmd('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd: vaultPath });
      const hookPath = gp.ok ? resolve(vaultPath, gp.stdout) : join(gitDir, 'hooks', 'pre-commit');
      const hStat = lstatOrNull(hookPath);
      if (!hStat) {
        fail('pre-commit', `missing ${hookPath}`);
      } else if (hStat.isSymbolicLink() || !hStat.isFile()) {
        fail('pre-commit', `${hookPath} must be a regular file`);
      } else if ((hStat.mode & 0o111) === 0) {
        fail('pre-commit', `${hookPath} is not executable`);
      } else {
        const content = readFileSync(hookPath, 'utf8');
        if (content.includes('cvault check --staged')) pass('pre-commit', hookPath);
        else fail('pre-commit', `${hookPath} does not invoke cvault check --staged`);
      }
    }

    if (!gitDir) {
      fail('branch', 'cannot verify without git repository');
    } else {
      const branchRes = runCmd('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: vaultPath });
      const current = branchRes.ok ? branchRes.stdout : '';
      const def = resolveDefaultBranch(vaultPath);
      if (!current) {
        fail('branch', 'detached HEAD; switch to a review branch');
      } else if (current === def || current === 'main' || current === 'master') {
        fail('branch', `on default branch "${current}"; switch to a review branch`);
      } else {
        pass('branch', `${current} (default: ${def})`);
      }
    }

    const wfPath = join(vaultPath, '.github', 'workflows', 'wiki-checks.yml');
    const wfStat = lstatOrNull(wfPath);
    if (wfStat && !wfStat.isSymbolicLink() && wfStat.isFile()) {
      pass('wiki-checks', wfPath);
    } else {
      fail('wiki-checks', `missing ${wfPath}`);
    }

    const rulesPath = join(vaultPath, 'rules.md');
    const rStat = lstatOrNull(rulesPath);
    if (rStat && !rStat.isSymbolicLink() && rStat.isFile()) {
      pass('rules.md', rulesPath);
    } else {
      fail('rules.md', `missing ${rulesPath}`);
    }
  }

  // 12. hermes CLI
  const hermesRes = runCmd('hermes', ['--version']);
  const hasHermes = hermesRes.ok;
  if (hasHermes) pass('hermes', hermesRes.stdout || 'installed');
  else fail('hermes', 'hermes is not installed or not on PATH');

  // 13. profile directory
  const profileDir = join(opts.hermesRoot, 'profiles', opts.profile);
  const pStat = lstatOrNull(profileDir);
  if (pStat && !pStat.isSymbolicLink() && pStat.isDirectory()) {
    pass('hermes-profile', profileDir);
  } else {
    fail('hermes-profile', `missing ${profileDir}`);
  }

  // 14. .env
  const envPath = join(profileDir, '.env');
  const eStat = lstatOrNull(envPath);
  if (!eStat || eStat.isSymbolicLink() || !eStat.isFile()) {
    fail('hermes-env', `missing ${envPath}`);
  } else {
    const envMap = readEnvMap(envPath);
    const configured = envMap.get('CVAULT_HOME');
    if (!configured) {
      fail('hermes-env', 'CVAULT_HOME is not set in .env');
    } else if (realpathOrResolve(configured) !== realpathOrResolve(opts.cvaultHome)) {
      fail('hermes-env', `CVAULT_HOME in .env (${configured}) does not match ${opts.cvaultHome}`);
    } else {
      pass('hermes-env', 'CVAULT_HOME matches');
    }
  }

  // 15. cedarloom-guard plugin
  const guardDir = join(profileDir, 'plugins', 'cedarloom-guard');
  const guardProblems = [];
  for (const fileName of GUARD_FILES) {
    const st = lstatOrNull(join(guardDir, fileName));
    if (!st) guardProblems.push(`missing ${fileName}`);
    else if (st.isSymbolicLink()) guardProblems.push(`${fileName} is a symlink`);
    else if (!st.isFile()) guardProblems.push(`${fileName} is not a regular file`);
  }
  if (guardProblems.length === 0) pass('cedarloom-guard', guardDir);
  else fail('cedarloom-guard', guardProblems.join('; '));

  // 16. vault-check.sh
  const scriptPath = join(profileDir, 'scripts', 'vault-check.sh');
  const sStat = lstatOrNull(scriptPath);
  if (!sStat) fail('vault-check-script', `missing ${scriptPath}`);
  else if (sStat.isSymbolicLink() || !sStat.isFile()) fail('vault-check-script', `${scriptPath} must be a regular file`);
  else if ((sStat.mode & 0o111) === 0) fail('vault-check-script', `${scriptPath} is not executable`);
  else pass('vault-check-script', scriptPath);

  // 17. config.yaml
  const yamlPath = join(profileDir, 'config.yaml');
  const yStat = lstatOrNull(yamlPath);
  if (!yStat || yStat.isSymbolicLink() || !yStat.isFile()) {
    fail('config.yaml', `missing ${yamlPath}`);
  } else {
    try {
      const parsed = parseYaml(readFileSync(yamlPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail('config.yaml', 'root must be a YAML mapping');
      } else {
        const problems = [];
        const expectedSkills = realpathOrResolve(opts.skillsDir);
        const extDirs = parsed.skills?.external_dirs;
        if (!Array.isArray(extDirs) || !extDirs.some((d) => typeof d === 'string' && realpathOrResolve(d) === expectedSkills)) {
          problems.push(`skills.external_dirs missing ${opts.skillsDir}`);
        }
        if (parsed.skills?.write_approval !== true) {
          problems.push('skills.write_approval must be true');
        }
        const enabled = parsed.plugins?.enabled;
        if (!Array.isArray(enabled) || !enabled.includes('cedarloom-guard')) {
          problems.push('plugins.enabled missing cedarloom-guard');
        }
        const disabled = parsed.plugins?.disabled;
        if (Array.isArray(disabled) && disabled.includes('cedarloom-guard')) {
          problems.push('plugins.disabled contains cedarloom-guard');
        }
        const timeout = parsed.plugins?.hook_callback_timeout;
        if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
          problems.push('plugins.hook_callback_timeout must be a positive number');
        }
        const passthrough = parsed.terminal?.env_passthrough;
        if (!Array.isArray(passthrough) || !passthrough.includes('CVAULT_HOME')) {
          problems.push('terminal.env_passthrough missing CVAULT_HOME');
        }
        if (problems.length === 0) pass('config.yaml', yamlPath);
        else fail('config.yaml', problems.join('; '));
      }
    } catch (error) {
      fail('config.yaml', `YAML parse error: ${error.message}`);
    }
  }

  // 18. 3 cron jobs
  if (!hasHermes) {
    fail('cron-jobs', 'cannot verify without hermes');
  } else {
    const cron = checkCronJobs(opts.profile);
    if (cron.ok) pass('cron-jobs', cron.detail);
    else fail('cron-jobs', cron.detail);
  }

  // 19. gateway running
  if (!hasHermes) {
    fail('gateway', 'cannot verify without hermes');
  } else {
    const gw = runCmd('hermes', ['-p', opts.profile, 'gateway', 'status']);
    const combined = `${gw.stdout}\n${gw.stderr}`.trim();
    const isRunning = gw.ok && /\brunning\b/i.test(combined) && !/\b(?:not running|stopped|inactive)\b/i.test(combined);
    if (isRunning) pass('gateway', gw.stdout || 'running');
    else fail('gateway', combined || `gateway is not running (exit ${gw.status})`);
  }

  return results;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`check.mjs: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  const results = runChecks(opts);
  const failed = results.filter((r) => !r.ok);
  if (opts.json) {
    console.log(JSON.stringify({ ok: failed.length === 0, checks: results }, null, 2));
  } else {
    for (const r of results) {
      console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}: ${r.detail}`);
    }
  }
  if (failed.length > 0) process.exitCode = 1;
}

const isEntrypoint =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main();
}

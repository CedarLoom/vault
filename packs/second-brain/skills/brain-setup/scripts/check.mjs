#!/usr/bin/env node
// Standalone setup verification for the cedarloom-second-brain pack.
// Uses only Node.js built-in modules (Node >= 22, zero npm dependencies).
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_GITIGNORE = ['/inbox/', '/archive/', '/skipped.log', '/.obsidian/workspace*.json'];
const REQUIRED_CRON_JOBS = ['brain-check', 'brain-daily', 'brain-morning', 'brain-weekly'];
const PROFILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

const scriptDir = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(scriptDir, '..', '..', '..');
const defaultSkillsDir = resolve(pluginRoot, 'skills');
const hookScript = resolve(pluginRoot, 'hooks', 'hook.mjs');

function expandHome(p) {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

function lstatOrNull(p) {
  try {
    return lstatSync(p);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function safeRealpath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function usage() {
  return [
    'Usage: node check.mjs [options]',
    '',
    'Options:',
    '  --json                 Print machine-readable JSON output',
    '  --profile <name>       Hermes profile name (default: second-brain)',
    '  --hermes-root <path>   Hermes root directory (default: ~/.hermes)',
    '  --cvault-home <path>   cvault config directory (default: $CVAULT_HOME or ~/.config/cvault)',
    '  --skills-dir <path>    Expected skills directory (default: <pluginRoot>/skills)',
    '  --skip-binaries        Skip cvault/hermes CLI, cron, and gateway checks',
    '  -h, --help             Show this help',
  ].join('\n');
}

function parseCliArgs(argv) {
  const envHome = process.env.CVAULT_HOME;
  const opts = {
    json: false,
    profile: 'second-brain',
    hermesRoot: join(homedir(), '.hermes'),
    cvaultHome: envHome && envHome.trim() ? envHome : join(homedir(), '.config', 'cvault'),
    skillsDir: defaultSkillsDir,
    skipBinaries: false,
  };
  const flags = new Map([
    ['--profile', 'profile'],
    ['--hermes-root', 'hermesRoot'],
    ['--cvault-home', 'cvaultHome'],
    ['--skills-dir', 'skillsDir'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { opts.json = true; continue; }
    if (arg === '--skip-binaries') { opts.skipBinaries = true; continue; }
    if (arg === '-h' || arg === '--help') { console.log(usage()); process.exit(0); }
    const field = flags.get(arg);
    if (!field) throw new Error(`unknown argument: ${arg}`);
    if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
    opts[field] = argv[i + 1];
    i += 1;
  }
  if (!PROFILE_RE.test(opts.profile)) throw new Error(`invalid --profile: ${opts.profile}`);
  opts.hermesRoot = resolve(expandHome(opts.hermesRoot));
  opts.cvaultHome = resolve(expandHome(opts.cvaultHome));
  opts.skillsDir = resolve(expandHome(opts.skillsDir));
  return opts;
}

// --- Minimal strict YAML 1.2 subset parser (zero dependencies) ---

function stripComment(text) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (quote === '"') {
      if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") i += 1;
      else if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
      return text.slice(0, i).trimEnd();
    }
  }
  if (quote !== null) throw new Error('unterminated quoted string');
  return text.trimEnd();
}

function findMappingColon(text) {
  let quote = null;
  let escaped = false;
  let sq = 0;
  let cu = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (quote === '"') {
      if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") i += 1;
      else if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[') sq += 1;
    else if (ch === ']') sq -= 1;
    else if (ch === '{') cu += 1;
    else if (ch === '}') cu -= 1;
    if (ch === ':' && sq === 0 && cu === 0 && (i + 1 === text.length || text[i + 1] === ' ' || text[i + 1] === '\t')) {
      return i;
    }
  }
  return -1;
}

function splitFlow(inner, sep) {
  const parts = [];
  let buf = '';
  let quote = null;
  let escaped = false;
  let sq = 0;
  let cu = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (escaped) { buf += ch; escaped = false; continue; }
    if (quote === '"') {
      buf += ch;
      if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      buf += ch;
      if (ch === "'" && inner[i + 1] === "'") { buf += "'"; i += 1; }
      else if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '[') sq += 1;
    else if (ch === ']') sq -= 1;
    else if (ch === '{') cu += 1;
    else if (ch === '}') cu -= 1;
    if (sq < 0 || cu < 0) throw new Error('unbalanced bracket in flow expression');
    if (ch === sep && sq === 0 && cu === 0) {
      parts.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (quote !== null || escaped || sq !== 0 || cu !== 0) {
    throw new Error('unterminated flow expression');
  }
  parts.push(buf);
  return parts;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~' || s === 'Null' || s === 'NULL') return null;
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) throw new Error(`unterminated double-quoted string: ${s}`);
    return JSON.parse(s);
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) throw new Error(`unterminated single-quoted string: ${s}`);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[+-]?\d+$/.test(s)) return Number.parseInt(s, 10);
  if (/^[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return Number.parseFloat(s);
  return s;
}

function parseFlowValue(raw) {
  const s = raw.trim();
  if (s.startsWith('[')) {
    if (!s.endsWith(']')) throw new Error('unterminated flow sequence');
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const parts = splitFlow(inner, ',');
    if (parts[parts.length - 1].trim() === '') parts.pop();
    return parts.map((p) => parseFlowValue(p));
  }
  if (s.startsWith('{')) {
    if (!s.endsWith('}')) throw new Error('unterminated flow mapping');
    const inner = s.slice(1, -1).trim();
    const obj = {};
    if (!inner) return obj;
    const parts = splitFlow(inner, ',');
    if (parts[parts.length - 1].trim() === '') parts.pop();
    for (const part of parts) {
      const idx = findMappingColon(part);
      if (idx === -1) throw new Error(`invalid flow mapping entry: ${part.trim()}`);
      const key = String(parseScalar(part.slice(0, idx)));
      if (Object.hasOwn(obj, key)) throw new Error(`duplicate key "${key}"`);
      obj[key] = parseFlowValue(part.slice(idx + 1));
    }
    return obj;
  }
  return parseScalar(s);
}

export function parseYaml(source) {
  const rawLines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  const lines = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    if (/^\s*$/.test(raw)) continue;
    const leading = raw.match(/^[ \t]*/)[0];
    if (leading.includes('\t')) throw new Error(`line ${i + 1}: tab indentation is not allowed in YAML`);
    const cleaned = stripComment(raw.slice(leading.length));
    if (cleaned === '') continue;
    lines.push({ indent: leading.length, text: cleaned, raw: raw.slice(leading.length), lineNo: i + 1 });
  }
  if (lines.length === 0) return {};
  let pos = 0;
  if (lines[0].indent === 0 && lines[0].text === '---') pos = 1;
  if (pos >= lines.length || (lines[pos].indent === 0 && lines[pos].text === '...')) return {};

  function skipBlockScalar(parentIndent) {
    const chunks = [];
    while (pos < lines.length && lines[pos].indent > parentIndent) {
      chunks.push(lines[pos].raw);
      pos += 1;
    }
    return chunks.join('\n');
  }

  function isSeqLine(line) {
    return line.text === '-' || line.text.startsWith('- ');
  }

  function parseSeq(seqIndent) {
    const arr = [];
    while (pos < lines.length && lines[pos].indent === seqIndent && isSeqLine(lines[pos])) {
      const line = lines[pos];
      const rest = line.text.slice(1).trim();
      pos += 1;
      if (rest === '') {
        if (pos < lines.length && lines[pos].indent > seqIndent) {
          arr.push(parseNode(lines[pos].indent));
        } else {
          arr.push(null);
        }
        continue;
      }
      if (/^[|>][+-]?\d*$/.test(rest)) {
        arr.push(skipBlockScalar(seqIndent));
        continue;
      }
      const colon = findMappingColon(rest);
      if (colon !== -1) {
        const key = String(parseScalar(rest.slice(0, colon)));
        const valText = rest.slice(colon + 1).trim();
        const item = {};
        if (valText === '') {
          if (pos < lines.length && lines[pos].indent > seqIndent) {
            item[key] = parseNode(lines[pos].indent);
          } else {
            item[key] = null;
          }
        } else {
          item[key] = parseFlowValue(valText);
        }
        const entryIndent = seqIndent + 2;
        if (pos < lines.length && lines[pos].indent === entryIndent && !isSeqLine(lines[pos])) {
          const extra = parseMap(entryIndent);
          Object.assign(item, extra);
        }
        arr.push(item);
      } else {
        arr.push(parseFlowValue(rest));
      }
    }
    return arr;
  }

  function parseMap(mapIndent) {
    const obj = {};
    while (pos < lines.length && lines[pos].indent === mapIndent) {
      const line = lines[pos];
      if (mapIndent === 0 && line.text === '...') { pos += 1; break; }
      if (isSeqLine(line)) throw new Error(`line ${line.lineNo}: unexpected sequence item inside mapping`);
      const colon = findMappingColon(line.text);
      if (colon === -1) throw new Error(`line ${line.lineNo}: expected "key: value" mapping entry`);
      const key = String(parseScalar(line.text.slice(0, colon)));
      if (Object.hasOwn(obj, key)) throw new Error(`line ${line.lineNo}: duplicate key "${key}"`);
      const rest = line.text.slice(colon + 1).trim();
      pos += 1;
      if (rest === '') {
        if (pos < lines.length && (lines[pos].indent > mapIndent || (lines[pos].indent === mapIndent && isSeqLine(lines[pos])))) {
          obj[key] = parseNode(lines[pos].indent);
        } else {
          obj[key] = null;
        }
      } else if (/^[|>][+-]?\d*$/.test(rest)) {
        obj[key] = skipBlockScalar(mapIndent);
      } else {
        obj[key] = parseFlowValue(rest);
      }
    }
    return obj;
  }

  function parseNode(indent) {
    return isSeqLine(lines[pos]) ? parseSeq(indent) : parseMap(indent);
  }

  const root = parseNode(lines[pos].indent);
  if (pos < lines.length && !(lines[pos].indent === 0 && lines[pos].text === '...')) {
    throw new Error(`line ${lines[pos].lineNo}: unexpected indentation`);
  }
  return root;
}

// --- Helpers ---

function parseEnvFile(text) {
  const vars = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(stripped);
    if (!match) continue;
    const key = match[1];
    let val = match[2].trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
    } else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      val = val.slice(1, -1);
    } else {
      val = stripComment(val).trim();
    }
    vars.set(key, val);
  }
  return vars;
}

function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    error: res.error ? res.error.message : '',
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  };
}

function containsToken(text, token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).test(text);
}

// --- Main checks ---

export function runChecks(opts) {
  const results = [];
  const add = (id, status, detail) => results.push({ id, status, detail });

  if (opts.skipBinaries) {
    add('cvault-binary', 'skip', 'skipped via --skip-binaries');
  } else {
    const r = runCmd('cvault', ['--version']);
    add('cvault-binary', r.ok ? 'pass' : 'fail', r.ok ? r.stdout : (r.error || r.stderr || 'cvault not found'));
  }

  const configPath = join(opts.cvaultHome, 'config.json');
  let vault = null;
  try {
    const stat = lstatOrNull(configPath);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
      add('config-json', 'fail', `missing or not a regular file: ${configPath}`);
    } else {
      const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
        add('config-json', 'fail', 'config.json must be a JSON object');
      } else if (cfg.mode !== 'personal') {
        add('config-json', 'fail', `expected mode "personal", got ${JSON.stringify(cfg.mode)}`);
      } else if (typeof cfg.vault !== 'string' || !cfg.vault.trim()) {
        add('config-json', 'fail', 'config.json missing valid vault path');
      } else {
        vault = resolve(expandHome(cfg.vault));
        add('config-json', 'pass', `${configPath} (personal)`);
      }
    }
  } catch (err) {
    add('config-json', 'fail', `invalid JSON in ${configPath}: ${err.message}`);
  }

  let vaultOk = false;
  if (!vault) {
    add('vault-dir', 'fail', 'skipped because config.json is invalid');
  } else {
    const stat = lstatOrNull(vault);
    if (stat && !stat.isSymbolicLink() && stat.isDirectory()) {
      vaultOk = true;
      add('vault-dir', 'pass', vault);
    } else {
      add('vault-dir', 'fail', `missing or not a directory: ${vault}`);
    }
  }

  let gitOk = false;
  if (!vaultOk) {
    add('vault-git', 'fail', 'vault directory unavailable');
    add('git-identity', 'fail', 'vault directory unavailable');
    add('vault-gitignore', 'fail', 'vault directory unavailable');
    add('pre-commit-hook', 'fail', 'vault directory unavailable');
  } else {
    const dotGit = join(vault, '.git');
    if (existsSync(dotGit)) {
      gitOk = true;
      add('vault-git', 'pass', dotGit);
    } else {
      add('vault-git', 'fail', `missing ${dotGit}`);
    }

    if (!gitOk) {
      add('git-identity', 'fail', 'git repository not initialized');
    } else {
      const name = runCmd('git', ['config', 'user.name'], { cwd: vault });
      const email = runCmd('git', ['config', 'user.email'], { cwd: vault });
      if (name.ok && name.stdout && email.ok && email.stdout) {
        add('git-identity', 'pass', `${name.stdout} <${email.stdout}>`);
      } else {
        add('git-identity', 'fail', 'git user.name and user.email must be set');
      }
    }

    const giPath = join(vault, '.gitignore');
    const giStat = lstatOrNull(giPath);
    if (!giStat || !giStat.isFile()) {
      add('vault-gitignore', 'fail', `missing ${giPath}`);
    } else {
      const lines = new Set(readFileSync(giPath, 'utf8').split(/\r?\n/).map((l) => l.trim()));
      const missing = REQUIRED_GITIGNORE.filter((e) => !lines.has(e));
      if (missing.length === 0) add('vault-gitignore', 'pass', 'all required entries present');
      else add('vault-gitignore', 'fail', `missing entries: ${missing.join(', ')}`);
    }

    let preCommit = join(vault, '.git', 'hooks', 'pre-commit');
    if (gitOk) {
      const gp = runCmd('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd: vault });
      if (gp.ok && gp.stdout) preCommit = resolve(vault, gp.stdout);
    }
    const pcStat = lstatOrNull(preCommit);
    if (!pcStat || pcStat.isSymbolicLink() || !pcStat.isFile()) {
      add('pre-commit-hook', 'fail', `missing or not a regular file: ${preCommit}`);
    } else if ((pcStat.mode & 0o111) === 0) {
      add('pre-commit-hook', 'fail', `not executable: ${preCommit}`);
    } else if (!readFileSync(preCommit, 'utf8').includes('cvault check --staged')) {
      add('pre-commit-hook', 'fail', `does not invoke cvault check --staged: ${preCommit}`);
    } else {
      add('pre-commit-hook', 'pass', preCommit);
    }
  }

  if (opts.skipBinaries) {
    add('hermes-binary', 'skip', 'skipped via --skip-binaries');
  } else {
    const r = runCmd('hermes', ['--version']);
    add('hermes-binary', r.ok ? 'pass' : 'fail', r.ok ? r.stdout : (r.error || r.stderr || 'hermes not found'));
  }

  const profileDir = join(opts.hermesRoot, 'profiles', opts.profile);
  const pStat = lstatOrNull(profileDir);
  if (pStat && !pStat.isSymbolicLink() && pStat.isDirectory()) {
    add('hermes-profile-dir', 'pass', profileDir);
  } else {
    add('hermes-profile-dir', 'fail', `missing profile directory: ${profileDir}`);
  }

  const envPath = join(profileDir, '.env');
  const envStat = lstatOrNull(envPath);
  if (!envStat || !envStat.isFile()) {
    add('hermes-env', 'fail', `missing ${envPath}`);
  } else {
    try {
      const vars = parseEnvFile(readFileSync(envPath, 'utf8'));
      const val = vars.get('CVAULT_HOME');
      if (!val) {
        add('hermes-env', 'fail', 'CVAULT_HOME is not set in .env');
      } else if (safeRealpath(expandHome(val)) !== safeRealpath(opts.cvaultHome)) {
        add('hermes-env', 'fail', `CVAULT_HOME mismatch: .env has ${val}, expected ${opts.cvaultHome}`);
      } else {
        add('hermes-env', 'pass', 'CVAULT_HOME matches');
      }
    } catch (err) {
      add('hermes-env', 'fail', `failed to parse ${envPath}: ${err.message}`);
    }
  }

  const guardYaml = join(profileDir, 'plugins', 'cedarloom-guard', 'plugin.yaml');
  const guardPy = join(profileDir, 'plugins', 'cedarloom-guard', '__init__.py');
  const gyStat = lstatOrNull(guardYaml);
  const gpStat = lstatOrNull(guardPy);
  if (gyStat?.isFile() && !gyStat.isSymbolicLink() && gpStat?.isFile() && !gpStat.isSymbolicLink()) {
    add('hermes-guard-plugin', 'pass', 'plugin.yaml and __init__.py present');
  } else {
    add('hermes-guard-plugin', 'fail', 'missing cedarloom-guard plugin.yaml or __init__.py');
  }

  const checkSh = join(profileDir, 'scripts', 'vault-check.sh');
  const csStat = lstatOrNull(checkSh);
  if (!csStat || csStat.isSymbolicLink() || !csStat.isFile()) {
    add('hermes-vault-check-script', 'fail', `missing ${checkSh}`);
  } else if ((csStat.mode & 0o111) === 0) {
    add('hermes-vault-check-script', 'fail', `not executable: ${checkSh}`);
  } else {
    add('hermes-vault-check-script', 'pass', checkSh);
  }

  const yamlPath = join(profileDir, 'config.yaml');
  const yStat = lstatOrNull(yamlPath);
  if (!yStat || !yStat.isFile()) {
    add('hermes-config-yaml', 'fail', `missing ${yamlPath}`);
  } else {
    try {
      const cfg = parseYaml(readFileSync(yamlPath, 'utf8'));
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
        throw new Error('config.yaml root must be a mapping');
      }
      const issues = [];
      const extDirs = cfg.skills?.external_dirs;
      const expectedSkills = safeRealpath(opts.skillsDir);
      if (!Array.isArray(extDirs) || !extDirs.every((d) => typeof d === 'string') || extDirs.length === 0) {
        issues.push('skills.external_dirs must be a non-empty list of strings');
      } else if (!extDirs.some((d) => safeRealpath(expandHome(d)) === expectedSkills)) {
        issues.push(`skills.external_dirs does not include ${opts.skillsDir}`);
      }
      if (cfg.skills?.write_approval !== true) {
        issues.push('skills.write_approval must be true');
      }
      const enabled = cfg.plugins?.enabled;
      const disabled = cfg.plugins?.disabled;
      if (!Array.isArray(enabled) || !enabled.includes('cedarloom-guard')) {
        issues.push('plugins.enabled must contain cedarloom-guard');
      }
      if (Array.isArray(disabled) && disabled.includes('cedarloom-guard')) {
        issues.push('plugins.disabled must not contain cedarloom-guard');
      }
      const passthrough = cfg.terminal?.env_passthrough;
      if (!Array.isArray(passthrough) || !passthrough.includes('CVAULT_HOME')) {
        issues.push('terminal.env_passthrough must contain CVAULT_HOME');
      }
      if (issues.length === 0) add('hermes-config-yaml', 'pass', yamlPath);
      else add('hermes-config-yaml', 'fail', issues.join('; '));
    } catch (err) {
      add('hermes-config-yaml', 'fail', `invalid config.yaml: ${err.message}`);
    }
  }

  if (opts.skipBinaries) {
    add('hermes-cron-jobs', 'skip', 'skipped via --skip-binaries');
    add('hermes-gateway', 'skip', 'skipped via --skip-binaries');
  } else {
    const cron = runCmd('hermes', ['-p', opts.profile, 'cron', 'list']);
    if (!cron.ok) {
      add('hermes-cron-jobs', 'fail', cron.error || cron.stderr || 'hermes cron list failed');
    } else {
      const missing = REQUIRED_CRON_JOBS.filter((name) => !containsToken(cron.stdout, name));
      if (missing.length === 0) add('hermes-cron-jobs', 'pass', REQUIRED_CRON_JOBS.join(', '));
      else add('hermes-cron-jobs', 'fail', `missing cron jobs: ${missing.join(', ')}`);
    }

    const gw = runCmd('hermes', ['-p', opts.profile, 'gateway', 'status']);
    const combined = `${gw.stdout}\n${gw.stderr}`.trim();
    const running = gw.ok && /\brunning\b/i.test(combined) && !/\bnot running\b|\bstopped\b/i.test(combined);
    add('hermes-gateway', running ? 'pass' : 'fail', combined || gw.error || 'gateway not running');
  }

  const hook = runCmd(process.execPath, [hookScript, '--host', 'claude-code', 'start'], {
    env: { ...process.env, CVAULT_HOME: opts.cvaultHome },
  });
  if (!hook.ok || hook.stderr) {
    add('hook-start', 'fail', hook.error || hook.stderr || `exit ${hook.status}`);
  } else {
    try {
      const parsed = JSON.parse(hook.stdout);
      const hso = parsed?.hookSpecificOutput;
      if (hso?.hookEventName === 'SessionStart' && typeof hso.additionalContext === 'string' && hso.additionalContext.length > 0) {
        add('hook-start', 'pass', 'valid SessionStart JSON');
      } else {
        add('hook-start', 'fail', 'unexpected JSON shape from hook.mjs');
      }
    } catch (err) {
      add('hook-start', 'fail', `invalid JSON from hook.mjs: ${err.message}`);
    }
  }

  const ok = results.every((r) => r.status !== 'fail');
  return { ok, results };
}

function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`check.mjs: ${err.message}\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  const report = runChecks(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const r of report.results) {
      const tag = r.status.toUpperCase().padEnd(4);
      console.log(`[${tag}] ${r.id}: ${r.detail}`);
    }
  }
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && safeRealpath(process.argv[1]) === safeRealpath(fileURLToPath(import.meta.url))) {
  main();
}

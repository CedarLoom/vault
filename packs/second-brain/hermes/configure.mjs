#!/usr/bin/env node
// Idempotently configures a Hermes Agent profile for a CedarLoom knowledge vault.
// Standalone: uses only Node.js built-in modules (Node >= 22, zero npm dependencies).
// Usage:
//   node configure.mjs --profile <name> --vault <path> --cvault-home <path> \
//     --skills-dir <path> --pack second-brain|wiki [--hermes-root <path>] [--json]

import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROFILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const VALID_PACKS = new Set(['second-brain', 'wiki']);
const YAML_KEY_RE = /^([A-Za-z0-9_.-]+)[ \t]*:(.*)$/;
const PLAIN_YAML_STRING_RE = /^[A-Za-z0-9_./@-]+$/;
const YAML_RESERVED_WORDS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off', '~']);
const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$|^0x[0-9a-fA-F]+$|^0o[0-7]+$/;
const PLAIN_ENV_RE = /^[A-Za-z0-9_./:@+-]+$/;

const VAULT_CHECK_SCRIPT = [
  '#!/usr/bin/env bash',
  'set -euo pipefail',
  'out=$(cvault check 2>&1) && exit 0',
  'printf \'%s\\n\' "$out"',
  '',
].join('\n');

const GUARD_FILES = ['plugin.yaml', '__init__.py'];

class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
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

function refuseSymlink(targetPath, label) {
  const stat = lstatOrNull(targetPath);
  if (stat && stat.isSymbolicLink()) {
    throw new ConfigError(`${label} must not be a symlink: ${targetPath}`);
  }
  return stat;
}

function expandHome(rawPath) {
  if (rawPath === '~') return homedir();
  if (rawPath.startsWith('~/')) return join(homedir(), rawPath.slice(2));
  return rawPath;
}

function usage() {
  return (
    'Usage: node configure.mjs --profile <name> --vault <path> --cvault-home <path> ' +
    '--skills-dir <path> --pack second-brain|wiki [--hermes-root <path>] [--json]'
  );
}

function parseArgs(argv) {
  const opts = {
    profile: '',
    vault: '',
    cvaultHome: '',
    skillsDir: '',
    pack: '',
    hermesRoot: join(homedir(), '.hermes'),
    json: false,
  };
  const valueFlags = new Map([
    ['--profile', 'profile'],
    ['--vault', 'vault'],
    ['--cvault-home', 'cvaultHome'],
    ['--skills-dir', 'skillsDir'],
    ['--pack', 'pack'],
    ['--hermes-root', 'hermesRoot'],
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
      throw new ConfigError(`unknown argument: ${arg}\n${usage()}`);
    }
    if (i + 1 >= argv.length) {
      throw new ConfigError(`missing value for ${arg}\n${usage()}`);
    }
    opts[field] = argv[i + 1];
    i += 1;
  }

  for (const [flag, field] of valueFlags) {
    if (flag === '--hermes-root') continue;
    if (!opts[field] || !opts[field].trim()) {
      throw new ConfigError(`missing required option: ${flag}\n${usage()}`);
    }
  }
  if (!PROFILE_RE.test(opts.profile)) {
    throw new ConfigError(
      `invalid --profile ${JSON.stringify(opts.profile)}: must match ${PROFILE_RE.source}`,
    );
  }
  if (!VALID_PACKS.has(opts.pack)) {
    throw new ConfigError(`invalid --pack ${JSON.stringify(opts.pack)}: must be second-brain or wiki`);
  }
  for (const [flag, field] of valueFlags) {
    if (opts[field].includes('\0')) {
      throw new ConfigError(`invalid ${flag}: contains NUL byte`);
    }
  }

  return {
    profile: opts.profile,
    pack: opts.pack,
    vault: resolve(expandHome(opts.vault)),
    cvaultHome: resolve(expandHome(opts.cvaultHome)),
    skillsDir: resolve(expandHome(opts.skillsDir)),
    hermesRoot: resolve(expandHome(opts.hermesRoot)),
    json: opts.json,
  };
}

function formatEnvValue(value) {
  if (PLAIN_ENV_RE.test(value)) return value;
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`');
  return `"${escaped}"`;
}

function updateEnvFile(envPath, cvaultHome) {
  const existingStat = refuseSymlink(envPath, '.env');
  const existing = existingStat ? readFileSync(envPath, 'utf8') : '';
  const normalized = existing.replace(/\r\n/g, '\n');
  const rawLines = normalized === '' ? [] : normalized.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const targetLine = `CVAULT_HOME=${formatEnvValue(cvaultHome)}`;
  const keyRe = /^[ \t]*(?:export[ \t]+)?CVAULT_HOME[ \t]*=/;
  const nextLines = [];
  let replaced = false;

  for (const line of rawLines) {
    if (keyRe.test(line)) {
      if (!replaced) {
        nextLines.push(targetLine);
        replaced = true;
      }
      continue;
    }
    nextLines.push(line);
  }
  if (!replaced) {
    nextLines.push(targetLine);
  }

  const nextContent = `${nextLines.join('\n')}\n`;
  const changed = !existingStat || existing !== nextContent;
  if (changed) {
    writeFileSync(envPath, nextContent, { mode: 0o600 });
  }
  chmodSync(envPath, 0o600);
  return changed;
}

function syncGuardFiles(guardDestDir) {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const guardSrcDir = join(scriptDir, 'guard');
  let changed = false;

  for (const fileName of GUARD_FILES) {
    const srcPath = join(guardSrcDir, fileName);
    const dstPath = join(guardDestDir, fileName);
    const srcStat = refuseSymlink(srcPath, `guard/${fileName}`);
    if (!srcStat || !srcStat.isFile()) {
      throw new ConfigError(`missing guard source file: ${srcPath}`);
    }
    const srcBytes = readFileSync(srcPath);
    const dstStat = lstatOrNull(dstPath);
    if (dstStat && dstStat.isSymbolicLink()) {
      unlinkSync(dstPath);
      writeFileSync(dstPath, srcBytes);
      changed = true;
      continue;
    }
    if (!dstStat || !dstStat.isFile() || Buffer.compare(readFileSync(dstPath), srcBytes) !== 0) {
      writeFileSync(dstPath, srcBytes);
      changed = true;
    }
  }
  return changed;
}

function countLeadingSpaces(line) {
  let count = 0;
  while (count < line.length && line[count] === ' ') count += 1;
  return count;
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
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || text[i - 1] === ' ' || text[i - 1] === '\t')) {
      return text.slice(0, i).trim();
    }
  }
  return text.trim();
}

function unquoteYamlString(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1).replace(/\\(.)/g, '$1');
    }
  }
  if (trimmed.length >= 2 && trimmed[0] === "'" && trimmed[trimmed.length - 1] === "'") {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function formatYamlString(value) {
  const lower = value.toLowerCase();
  if (
    PLAIN_YAML_STRING_RE.test(value) &&
    !value.startsWith('-') &&
    !YAML_RESERVED_WORDS.has(lower) &&
    !NUMERIC_RE.test(value)
  ) {
    return value;
  }
  return JSON.stringify(value);
}

function formatYamlScalar(value) {
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  return formatYamlString(String(value));
}

function splitFlowTopLevel(inner, delimiter) {
  const parts = [];
  let buf = '';
  let quote = null;
  let escaped = false;
  let depthSquare = 0;
  let depthCurly = 0;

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
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '[') depthSquare += 1;
    else if (ch === ']') depthSquare -= 1;
    else if (ch === '{') depthCurly += 1;
    else if (ch === '}') depthCurly -= 1;
    if (depthSquare < 0 || depthCurly < 0) {
      throw new ConfigError('unbalanced brackets in YAML flow expression');
    }
    if (ch === delimiter && depthSquare === 0 && depthCurly === 0) {
      parts.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }

  if (quote !== null || escaped || depthSquare !== 0 || depthCurly !== 0) {
    throw new ConfigError('unterminated quote or bracket in YAML flow expression');
  }
  parts.push(buf);
  return parts;
}

function parseFlowList(text, contextLabel) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new ConfigError(`expected YAML list for ${contextLabel}`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (inner === '') return [];
  const rawItems = splitFlowTopLevel(inner, ',');
  const items = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i].trim();
    if (item === '') {
      if (i === rawItems.length - 1) continue;
      throw new ConfigError(`empty element in YAML list for ${contextLabel}`);
    }
    if (item.startsWith('{') || item.startsWith('[')) {
      throw new ConfigError(`unsupported nested flow value in YAML list for ${contextLabel}`);
    }
    items.push(unquoteYamlString(item));
  }
  return items;
}

function parseFlowMapping(text, sectionName) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    throw new ConfigError(`unsupported multi-line or malformed flow mapping for section '${sectionName}'`);
  }
  const inner = trimmed.slice(1, -1).trim();
  const entries = [];
  const seen = new Set();
  if (inner === '') return entries;

  const rawPairs = splitFlowTopLevel(inner, ',');
  for (let i = 0; i < rawPairs.length; i += 1) {
    const pair = rawPairs[i].trim();
    if (pair === '') {
      if (i === rawPairs.length - 1) continue;
      throw new ConfigError(`empty entry in flow mapping for section '${sectionName}'`);
    }
    const colonParts = splitFlowTopLevel(pair, ':');
    if (colonParts.length < 2) {
      throw new ConfigError(`malformed entry in flow mapping for section '${sectionName}'`);
    }
    const key = unquoteYamlString(colonParts[0]);
    const rawValue = colonParts.slice(1).join(':').trim();
    if (!key) {
      throw new ConfigError(`empty key in flow mapping for section '${sectionName}'`);
    }
    if (seen.has(key)) {
      throw new ConfigError(`duplicate key '${key}' in section '${sectionName}'`);
    }
    seen.add(key);
    entries.push({ key, rawValue });
  }
  return entries;
}

function renderNewSection(sectionName, specs) {
  const lines = [`${sectionName}:`];
  for (const [key, spec] of Object.entries(specs)) {
    if (spec.type === 'list') {
      lines.push(`  ${key}:`);
      lines.push(`    - ${formatYamlString(spec.value)}`);
    } else {
      lines.push(`  ${key}: ${formatYamlScalar(spec.value)}`);
    }
  }
  return lines;
}

function mergeFlowSection(sectionName, headerRest, bodyLines, specs) {
  for (const line of bodyLines) {
    if (line.trim() !== '' && !line.trim().startsWith('#')) {
      throw new ConfigError(`unexpected indented line after flow mapping in section '${sectionName}'`);
    }
  }
  const entries = parseFlowMapping(headerRest, sectionName);
  const out = [`${sectionName}:`];
  const handled = new Set();

  for (const entry of entries) {
    if (entry.key === '<<') {
      throw new ConfigError(`unsupported YAML merge key in section '${sectionName}'`);
    }
    const spec = specs[entry.key];
    if (!spec) {
      out.push(entry.rawValue === '' ? `  ${entry.key}:` : `  ${entry.key}: ${entry.rawValue}`);
      continue;
    }
    handled.add(entry.key);
    if (spec.type === 'scalar') {
      out.push(`  ${entry.key}: ${formatYamlScalar(spec.value)}`);
    } else {
      const cleaned = entry.rawValue.trim();
      let items;
      if (cleaned === '' || cleaned === 'null' || cleaned === '~') {
        items = [];
      } else {
        items = parseFlowList(cleaned, `${sectionName}.${entry.key}`);
      }
      if (!items.includes(spec.value)) {
        items.push(spec.value);
      }
      out.push(`  ${entry.key}:`);
      for (const item of items) {
        out.push(`    - ${formatYamlString(item)}`);
      }
    }
  }

  for (const [key, spec] of Object.entries(specs)) {
    if (handled.has(key)) continue;
    if (spec.type === 'list') {
      out.push(`  ${key}:`);
      out.push(`    - ${formatYamlString(spec.value)}`);
    } else {
      out.push(`  ${key}: ${formatYamlScalar(spec.value)}`);
    }
  }

  return out;
}

function mergeBlockSection(sectionName, headerLine, bodyLines, specs) {
  // Trim trailing blank lines so new keys stay attached to the section.
  let effectiveEnd = bodyLines.length;
  while (effectiveEnd > 0 && bodyLines[effectiveEnd - 1].trim() === '') {
    effectiveEnd -= 1;
  }
  const activeBody = bodyLines.slice(0, effectiveEnd);
  const trailingBlanks = bodyLines.slice(effectiveEnd);

  for (const line of activeBody) {
    if (/^\t/.test(line) || /^ +\t/.test(line)) {
      throw new ConfigError(`tab indentation is not supported in section '${sectionName}'`);
    }
  }

  let childIndent = null;
  for (const line of activeBody) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    childIndent = countLeadingSpaces(line);
    break;
  }
  if (childIndent === null) {
    return [...renderNewSection(sectionName, specs), ...trailingBlanks];
  }

  const indentStr = ' '.repeat(childIndent);
  const children = [];
  const seen = new Set();

  let idx = 0;
  while (idx < activeBody.length) {
    const line = activeBody[idx];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      children.push({ type: 'raw', lines: [line] });
      idx += 1;
      continue;
    }
    const indent = countLeadingSpaces(line);
    if (indent < childIndent) {
      throw new ConfigError(`inconsistent indentation in section '${sectionName}'`);
    }
    if (indent > childIndent) {
      throw new ConfigError(`unexpected indented line in section '${sectionName}'`);
    }
    if (trimmed.startsWith('<<:') || trimmed.startsWith('<< :')) {
      throw new ConfigError(`unsupported YAML merge key in section '${sectionName}'`);
    }
    const match = YAML_KEY_RE.exec(line.slice(childIndent));
    if (!match) {
      throw new ConfigError(`expected key-value mapping entry in section '${sectionName}'`);
    }
    const key = match[1];
    const rest = stripInlineComment(match[2]);
    if (seen.has(key)) {
      throw new ConfigError(`duplicate key '${key}' in section '${sectionName}'`);
    }
    seen.add(key);

    const start = idx;
    idx += 1;
    while (idx < activeBody.length) {
      const nextLine = activeBody[idx];
      const nextTrimmed = nextLine.trim();
      if (nextTrimmed === '' || nextTrimmed.startsWith('#')) {
        idx += 1;
        continue;
      }
      const nextIndent = countLeadingSpaces(nextLine);
      // Allow YAML indentless sequences directly under a key with empty value.
      if (nextIndent === childIndent && rest === '' && (nextTrimmed === '-' || nextTrimmed.startsWith('- '))) {
        idx += 1;
        continue;
      }
      if (nextIndent <= childIndent) break;
      idx += 1;
    }
    children.push({ type: 'entry', key, rest, lines: activeBody.slice(start, idx) });
  }

  const handled = new Set();
  const rebuilt = [];

  for (const child of children) {
    if (child.type === 'raw') {
      rebuilt.push(...child.lines);
      continue;
    }
    const spec = specs[child.key];
    if (!spec) {
      rebuilt.push(...child.lines);
      continue;
    }
    handled.add(child.key);

    if (spec.type === 'scalar') {
      const desired = `${indentStr}${child.key}: ${formatYamlScalar(spec.value)}`;
      if (child.lines.length === 1 && child.lines[0] === desired) {
        rebuilt.push(child.lines[0]);
      } else {
        rebuilt.push(desired);
      }
      continue;
    }

    // List spec.
    const rest = child.rest;
    if (rest.startsWith('[')) {
      for (const extra of child.lines.slice(1)) {
        if (extra.trim() !== '' && !extra.trim().startsWith('#')) {
          throw new ConfigError(`unexpected line after flow list for '${sectionName}.${child.key}'`);
        }
      }
      const items = parseFlowList(rest, `${sectionName}.${child.key}`);
      if (items.includes(spec.value)) {
        rebuilt.push(...child.lines);
      } else {
        items.push(spec.value);
        rebuilt.push(`${indentStr}${child.key}:`);
        for (const item of items) {
          rebuilt.push(`${indentStr}  - ${formatYamlString(item)}`);
        }
      }
      continue;
    }

    if (rest === 'null' || rest === '~') {
      rebuilt.push(`${indentStr}${child.key}:`);
      rebuilt.push(`${indentStr}  - ${formatYamlString(spec.value)}`);
      continue;
    }

    if (rest !== '') {
      throw new ConfigError(`expected list for '${sectionName}.${child.key}'`);
    }

    // Block list.
    const items = [];
    let lastItemIdx = 0;
    let itemIndentStr = `${indentStr}  `;

    for (let j = 1; j < child.lines.length; j += 1) {
      const entryLine = child.lines[j];
      const entryTrimmed = entryLine.trim();
      if (entryTrimmed === '' || entryTrimmed.startsWith('#')) continue;
      if (!entryTrimmed.startsWith('- ') && entryTrimmed !== '-') {
        throw new ConfigError(`expected list item under '${sectionName}.${child.key}'`);
      }
      itemIndentStr = ' '.repeat(countLeadingSpaces(entryLine));
      const rawItem = stripInlineComment(entryTrimmed.slice(1));
      items.push(unquoteYamlString(rawItem));
      lastItemIdx = j;
    }

    if (items.includes(spec.value)) {
      rebuilt.push(...child.lines);
    } else {
      const updated = [...child.lines];
      updated.splice(lastItemIdx + 1, 0, `${itemIndentStr}- ${formatYamlString(spec.value)}`);
      rebuilt.push(...updated);
    }
  }

  for (const [key, spec] of Object.entries(specs)) {
    if (handled.has(key)) continue;
    if (spec.type === 'list') {
      rebuilt.push(`${indentStr}${key}:`);
      rebuilt.push(`${indentStr}  - ${formatYamlString(spec.value)}`);
    } else {
      rebuilt.push(`${indentStr}${key}: ${formatYamlScalar(spec.value)}`);
    }
  }

  const normalizedHeader = stripInlineComment(headerLine.slice(sectionName.length + 1)) === ''
    ? headerLine
    : `${sectionName}:`;

  return [normalizedHeader, ...rebuilt, ...trailingBlanks];
}

export function mergeConfigYaml(existingText, { skillsDir }) {
  const targetSections = {
    skills: {
      external_dirs: { type: 'list', value: skillsDir },
      write_approval: { type: 'scalar', value: true },
    },
    plugins: {
      enabled: { type: 'list', value: 'cedarloom-guard' },
      hook_callback_timeout: { type: 'scalar', value: 5 },
    },
    terminal: {
      env_passthrough: { type: 'list', value: 'CVAULT_HOME' },
    },
  };

  const normalized = existingText.replace(/\r\n/g, '\n');
  if (normalized.trim() === '') {
    const blocks = Object.entries(targetSections).map(([name, specs]) =>
      renderNewSection(name, specs).join('\n'),
    );
    return `${blocks.join('\n\n')}\n`;
  }

  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const blocks = [];
  const seenTop = new Set();
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#') || (idx === 0 && trimmed === '---')) {
      blocks.push({ type: 'raw', lines: [line] });
      idx += 1;
      continue;
    }
    if (/^\t/.test(line)) {
      throw new ConfigError('tab indentation is not supported at top level of config.yaml');
    }
    if (trimmed === '---' || trimmed === '...') {
      throw new ConfigError('multi-document YAML is not supported in config.yaml');
    }
    const indent = countLeadingSpaces(line);
    if (indent !== 0) {
      throw new ConfigError(`unexpected indented line at top level of config.yaml (line ${idx + 1})`);
    }
    const match = YAML_KEY_RE.exec(line);
    if (!match) {
      throw new ConfigError(`config.yaml root must be a YAML mapping (line ${idx + 1})`);
    }
    const key = match[1];
    const rest = stripInlineComment(match[2]);
    if (seenTop.has(key)) {
      throw new ConfigError(`duplicate top-level section '${key}' in config.yaml`);
    }
    seenTop.add(key);

    const start = idx;
    idx += 1;
    while (idx < lines.length) {
      const nextLine = lines[idx];
      const nextTrimmed = nextLine.trim();
      if (nextTrimmed === '' || nextTrimmed.startsWith('#')) {
        idx += 1;
        continue;
      }
      const nextIndent = countLeadingSpaces(nextLine);
      if (nextIndent === 0 && nextTrimmed !== '---' && nextTrimmed !== '...') {
        // Keep top-level indentless sequences attached to their parent key (when not a mapping).
        if (rest === '' && (nextTrimmed === '-' || nextTrimmed.startsWith('- '))) {
          idx += 1;
          continue;
        }
        break;
      }
      if (nextIndent === 0) break;
      idx += 1;
    }
    blocks.push({ type: 'section', key, rest, lines: lines.slice(start, idx) });
  }

  const outLines = [];
  const handledSections = new Set();

  for (const block of blocks) {
    if (block.type === 'raw') {
      outLines.push(...block.lines);
      continue;
    }
    const specs = targetSections[block.key];
    if (!specs) {
      outLines.push(...block.lines);
      continue;
    }
    handledSections.add(block.key);
    const headerLine = block.lines[0];
    const bodyLines = block.lines.slice(1);
    const rest = block.rest;

    if (rest.startsWith('&') || rest.startsWith('*')) {
      throw new ConfigError(`unsupported YAML anchor/alias on section '${block.key}'`);
    }
    if (rest.startsWith('{')) {
      let trailingCount = 0;
      while (trailingCount < bodyLines.length && bodyLines[bodyLines.length - 1 - trailingCount].trim() === '') {
        trailingCount += 1;
      }
      const activeBody = bodyLines.slice(0, bodyLines.length - trailingCount);
      const trailingBlanks = bodyLines.slice(bodyLines.length - trailingCount);
      outLines.push(...mergeFlowSection(block.key, rest, activeBody, specs), ...trailingBlanks);
    } else if (rest === '' || rest === 'null' || rest === '~') {
      outLines.push(...mergeBlockSection(block.key, headerLine, bodyLines, specs));
    } else {
      throw new ConfigError(`cannot safely merge non-mapping section '${block.key}' in config.yaml`);
    }
  }

  for (const [sectionName, specs] of Object.entries(targetSections)) {
    if (handledSections.has(sectionName)) continue;
    if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
      outLines.push('');
    }
    outLines.push(...renderNewSection(sectionName, specs));
  }

  while (outLines.length > 0 && outLines[outLines.length - 1] === '') {
    outLines.pop();
  }
  return `${outLines.join('\n')}\n`;
}

function updateConfigFile(configPath, skillsDir) {
  const existingStat = refuseSymlink(configPath, 'config.yaml');
  const existing = existingStat ? readFileSync(configPath, 'utf8') : '';
  const nextContent = mergeConfigYaml(existing, { skillsDir });
  const changed = !existingStat || existing !== nextContent;
  if (changed) {
    writeFileSync(configPath, nextContent, 'utf8');
  }
  return changed;
}

function updateVaultCheckScript(scriptPath) {
  const existingStat = refuseSymlink(scriptPath, 'scripts/vault-check.sh');
  const existing = existingStat ? readFileSync(scriptPath, 'utf8') : '';
  const changed = !existingStat || existing !== VAULT_CHECK_SCRIPT;
  if (changed) {
    writeFileSync(scriptPath, VAULT_CHECK_SCRIPT, { mode: 0o755 });
  }
  chmodSync(scriptPath, 0o755);
  return changed;
}

export function configureProfile(options) {
  const profileDir = join(options.hermesRoot, 'profiles', options.profile);
  const guardDir = join(profileDir, 'plugins', 'cedarloom-guard');
  const scriptsDir = join(profileDir, 'scripts');
  const envPath = join(profileDir, '.env');
  const configPath = join(profileDir, 'config.yaml');
  const scriptPath = join(scriptsDir, 'vault-check.sh');

  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  chmodSync(profileDir, 0o700);
  mkdirSync(guardDir, { recursive: true });
  mkdirSync(scriptsDir, { recursive: true });

  const envChanged = updateEnvFile(envPath, options.cvaultHome);
  const guardChanged = syncGuardFiles(guardDir);
  const configChanged = updateConfigFile(configPath, options.skillsDir);
  const scriptChanged = updateVaultCheckScript(scriptPath);

  return {
    profile: options.profile,
    pack: options.pack,
    profileDir,
    vault: options.vault,
    cvaultHome: options.cvaultHome,
    skillsDir: options.skillsDir,
    changed: {
      env: envChanged,
      guard: guardChanged,
      config: configChanged,
      script: scriptChanged,
    },
  };
}

function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = configureProfile(options);
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const status = (flag) => (flag ? 'updated' : 'unchanged');
    console.log(`Configured Hermes profile '${result.profile}' (${result.pack}) at ${result.profileDir}`);
    console.log(`  .env: ${status(result.changed.env)}`);
    console.log(`  plugins/cedarloom-guard: ${status(result.changed.guard)}`);
    console.log(`  config.yaml: ${status(result.changed.config)}`);
    console.log(`  scripts/vault-check.sh: ${status(result.changed.script)}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`configure.mjs: ${message}`);
    process.exitCode = error instanceof ConfigError ? 2 : 1;
  }
}

const isEntrypoint =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main();
}

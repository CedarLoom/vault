// Generates the three root marketplace catalogs, per-pack host manifests, and SessionStart hook files
// from hosts/plugins.json, and syncs hermes/ into each pack as real files (no symlinks).
// Usage: `pnpm manifests` (or `--write`) writes files; `pnpm manifests --check` exits 1 on drift or symlinks.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOURCE_PATH = 'hosts/plugins.json';

const HOOK_FILES = {
  claude: 'hooks/hooks.json',
  codex: 'hooks/codex.json',
  antigravity: 'hooks.json',
  copilot: 'hooks/copilot.json',
};

const formatJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

function requireString(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${SOURCE_PATH}: ${field} must be a non-empty string`);
  }
  return value;
}

function requireRelativePackPath(value, field) {
  requireString(value, field);
  if (value.startsWith('/') || value.includes('\\')) {
    throw new Error(`${SOURCE_PATH}: ${field} must be a relative POSIX path`);
  }
  const normalized = posix.normalize(value);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized !== value) {
    throw new Error(`${SOURCE_PATH}: ${field} must be normalized and stay inside the repository`);
  }
  return value;
}

function toPosix(relPath) {
  return relPath.split('\\').join('/');
}

function lstatOrNull(fullPath) {
  try {
    return lstatSync(fullPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export function loadSource(root) {
  const source = JSON.parse(readFileSync(join(root, SOURCE_PATH), 'utf8'));
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error(`${SOURCE_PATH}: root must be an object`);
  }
  requireString(source.version, 'version');
  requireString(source.marketplace, 'marketplace');
  requireString(source.displayName, 'displayName');
  requireString(source.description, 'description');
  requireString(source.author?.name, 'author.name');
  requireString(source.author?.url, 'author.url');
  requireString(source.homepage, 'homepage');
  requireString(source.repository, 'repository');
  requireString(source.license, 'license');
  if (!Array.isArray(source.plugins) || source.plugins.length === 0) {
    throw new Error(`${SOURCE_PATH}: plugins must be a non-empty array`);
  }
  for (const [index, plugin] of source.plugins.entries()) {
    const prefix = `plugins[${index}]`;
    requireString(plugin?.name, `${prefix}.name`);
    requireRelativePackPath(plugin?.path, `${prefix}.path`);
    requireString(plugin?.description, `${prefix}.description`);
    requireString(plugin?.category, `${prefix}.category`);
    requireString(plugin?.codexCategory, `${prefix}.codexCategory`);
    requireString(plugin?.policy?.installation, `${prefix}.policy.installation`);
    requireString(plugin?.policy?.authentication, `${prefix}.policy.authentication`);
    requireString(plugin?.skills, `${prefix}.skills`);
    if (typeof plugin?.hasHooks !== 'boolean') {
      throw new Error(`${SOURCE_PATH}: ${prefix}.hasHooks must be a boolean`);
    }
    if (plugin.hasHooks) {
      requireRelativePackPath(plugin.hookScript, `${prefix}.hookScript`);
    }
  }
  return source;
}

function hookCommand(scriptPath, host) {
  return `node ${scriptPath} --host ${host} start`;
}

function claudeShapeStartHook(scriptPath, host) {
  return {
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: hookCommand(scriptPath, host) }] }],
    },
  };
}

export function generateManifests(source) {
  const author = { name: source.author.name, url: source.author.url };
  const files = {
    '.claude-plugin/marketplace.json': {
      name: source.marketplace,
      owner: author,
      description: source.description,
      plugins: source.plugins.map((plugin) => ({
        name: plugin.name,
        source: `./${plugin.path}`,
        description: plugin.description,
        category: plugin.category,
      })),
    },
    '.agents/plugins/marketplace.json': {
      name: source.marketplace,
      interface: {
        displayName: source.displayName,
      },
      plugins: source.plugins.map((plugin) => ({
        name: plugin.name,
        source: {
          source: 'local',
          path: `./${plugin.path}`,
        },
        policy: {
          installation: plugin.policy.installation,
          authentication: plugin.policy.authentication,
        },
        category: plugin.codexCategory,
      })),
    },
    '.github/plugin/marketplace.json': {
      name: source.marketplace,
      owner: author,
      metadata: {
        description: source.description,
      },
      plugins: source.plugins.map((plugin) => ({
        name: plugin.name,
        description: plugin.description,
        version: source.version,
        source: `./${plugin.path}`,
      })),
    },
  };

  for (const plugin of source.plugins) {
    const base = plugin.path;
    const codexManifest = {
      name: plugin.name,
      version: source.version,
      description: plugin.description,
      author,
      license: source.license,
      skills: plugin.skills,
    };
    const copilotManifest = {
      name: plugin.name,
      version: source.version,
      description: plugin.description,
      author,
      homepage: source.homepage,
      repository: source.repository,
      license: source.license,
    };

    if (plugin.hasHooks) {
      codexManifest.hooks = `./${HOOK_FILES.codex}`;
      copilotManifest.hooks = `./${HOOK_FILES.copilot}`;
      files[`${base}/${HOOK_FILES.claude}`] = claudeShapeStartHook(
        `"\${CLAUDE_PLUGIN_ROOT}/${plugin.hookScript}"`,
        'claude-code',
      );
      files[`${base}/${HOOK_FILES.codex}`] = claudeShapeStartHook(
        `"$PLUGIN_ROOT/${plugin.hookScript}"`,
        'codex',
      );
      files[`${base}/${HOOK_FILES.antigravity}`] = {
        [plugin.name]: {
          SessionStart: [{ type: 'command', command: hookCommand(`./${plugin.hookScript}`, 'antigravity') }],
        },
      };
      files[`${base}/${HOOK_FILES.copilot}`] = {
        version: 1,
        hooks: {
          sessionStart: [{ type: 'command', bash: hookCommand(`"$PLUGIN_ROOT/${plugin.hookScript}"`, 'copilot') }],
        },
      };
    }

    files[`${base}/.antigravity-plugin/plugin.json`] = {
      name: plugin.name,
      displayName: plugin.name,
      version: source.version,
      description: plugin.description,
    };
    files[`${base}/.claude-plugin/plugin.json`] = {
      name: plugin.name,
      version: source.version,
      description: plugin.description,
      author,
      homepage: source.homepage,
      repository: source.repository,
      license: source.license,
    };
    files[`${base}/.codex-plugin/plugin.json`] = codexManifest;
    files[`${base}/.github/plugin/plugin.json`] = copilotManifest;
  }

  return Object.fromEntries(Object.entries(files).map(([relPath, data]) => [relPath, formatJson(data)]));
}

function isIgnoredHermesEntry(name) {
  return name === '__pycache__' || name.endsWith('.pyc') || name === '.DS_Store';
}

function walkTree(baseDir, relPrefix, { ignoreHermes = false } = {}) {
  const files = [];
  const symlinks = [];
  const dirs = [];

  function visit(currentDir, currentRel) {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (ignoreHermes && isIgnoredHermesEntry(entry.name)) continue;
      const fullPath = join(currentDir, entry.name);
      const relPath = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        symlinks.push(relPath);
      } else if (stat.isDirectory()) {
        dirs.push(relPath);
        visit(fullPath, relPath);
      } else if (stat.isFile()) {
        files.push({ relPath, fullPath, mode: stat.mode });
      }
    }
  }

  const rootStat = lstatOrNull(baseDir);
  if (!rootStat) return { exists: false, files, symlinks, dirs };
  if (rootStat.isSymbolicLink()) {
    return { exists: true, files, symlinks: [relPrefix], dirs };
  }
  if (rootStat.isDirectory()) {
    visit(baseDir, '');
  }
  return { exists: true, files, symlinks, dirs };
}

function writeRealFile(fullPath, data, executable = false) {
  mkdirSync(dirname(fullPath), { recursive: true });
  const existing = lstatOrNull(fullPath);
  if (existing?.isSymbolicLink()) {
    unlinkSync(fullPath);
  }
  writeFileSync(fullPath, data);
  if (executable) {
    chmodSync(fullPath, 0o755);
  }
}

function pruneEmptyDirs(rootDir) {
  const stat = lstatOrNull(rootDir);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return;
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      pruneEmptyDirs(join(rootDir, entry.name));
    }
  }
  if (readdirSync(rootDir).length === 0) {
    rmdirSync(rootDir);
  }
}

function syncHermesToPack(root, pluginPath, hermesTree) {
  const targetDir = join(root, pluginPath, 'hermes');
  const expectedSet = new Set(hermesTree.files.map((file) => file.relPath));

  const targetStat = lstatOrNull(targetDir);
  if (targetStat?.isSymbolicLink()) {
    unlinkSync(targetDir);
  }

  if (!hermesTree.exists) {
    const existingTree = walkTree(targetDir, `${pluginPath}/hermes`);
    for (const file of existingTree.files) unlinkSync(file.fullPath);
    for (const link of existingTree.symlinks) {
      if (link !== `${pluginPath}/hermes`) unlinkSync(join(targetDir, link));
    }
    pruneEmptyDirs(targetDir);
    return;
  }

  const existingTree = walkTree(targetDir, `${pluginPath}/hermes`);
  for (const file of existingTree.files) {
    if (!expectedSet.has(file.relPath)) {
      unlinkSync(file.fullPath);
    }
  }
  for (const link of existingTree.symlinks) {
    if (link !== `${pluginPath}/hermes`) {
      unlinkSync(join(targetDir, link));
    }
  }

  for (const file of hermesTree.files) {
    const content = readFileSync(file.fullPath);
    const isExecutable = (file.mode & 0o111) !== 0;
    writeRealFile(join(targetDir, file.relPath), content, isExecutable);
  }

  pruneEmptyDirs(targetDir);
}

export function writeManifests(root) {
  const source = loadSource(root);
  const files = generateManifests(source);
  for (const [relPath, content] of Object.entries(files)) {
    writeRealFile(join(root, relPath), content);
  }

  const hermesTree = walkTree(join(root, 'hermes'), 'hermes', { ignoreHermes: true });
  if (hermesTree.symlinks.length > 0) {
    const joined = hermesTree.symlinks.map((entry) => (entry === 'hermes' ? entry : `hermes/${entry}`)).join(', ');
    throw new Error(`hermes/ must not contain symlinks: ${joined}`);
  }
  for (const plugin of source.plugins) {
    syncHermesToPack(root, plugin.path, hermesTree);
  }
  return Object.keys(files);
}

export function checkManifests(root) {
  const source = loadSource(root);
  const files = generateManifests(source);
  const issues = new Set();

  for (const [relPath, expected] of Object.entries(files)) {
    const fullPath = join(root, relPath);
    const stat = lstatOrNull(fullPath);
    if (!stat) {
      issues.add(`missing: ${relPath}`);
      continue;
    }
    if (stat.isSymbolicLink()) {
      issues.add(`symlink: ${relPath}`);
      continue;
    }
    if (!stat.isFile() || readFileSync(fullPath, 'utf8') !== expected) {
      issues.add(`drift: ${relPath}`);
    }
  }

  const hermesTree = walkTree(join(root, 'hermes'), 'hermes', { ignoreHermes: true });
  for (const link of hermesTree.symlinks) {
    issues.add(`symlink: ${link === 'hermes' ? link : `hermes/${link}`}`);
  }

  for (const plugin of source.plugins) {
    const targetRel = `${plugin.path}/hermes`;
    const targetDir = join(root, targetRel);
    const targetTree = walkTree(targetDir, targetRel);

    for (const link of targetTree.symlinks) {
      issues.add(`symlink: ${link === targetRel ? link : `${targetRel}/${link}`}`);
    }

    if (!hermesTree.exists) {
      for (const file of targetTree.files) {
        issues.add(`stale: ${targetRel}/${toPosix(file.relPath)}`);
      }
      continue;
    }

    const expectedMap = new Map(hermesTree.files.map((file) => [file.relPath, file]));
    for (const file of targetTree.files) {
      if (!expectedMap.has(file.relPath)) {
        issues.add(`stale: ${targetRel}/${toPosix(file.relPath)}`);
      }
    }

    for (const [relPath, srcFile] of expectedMap) {
      const dstRel = `${targetRel}/${toPosix(relPath)}`;
      const dstPath = join(targetDir, relPath);
      const dstStat = lstatOrNull(dstPath);
      if (!dstStat) {
        issues.add(`missing: ${dstRel}`);
        continue;
      }
      if (dstStat.isSymbolicLink()) {
        issues.add(`symlink: ${dstRel}`);
        continue;
      }
      const srcBytes = readFileSync(srcFile.fullPath);
      const dstBytes = readFileSync(dstPath);
      const srcExec = (srcFile.mode & 0o111) !== 0;
      const dstExec = (dstStat.mode & 0o111) !== 0;
      if (!dstStat.isFile() || Buffer.compare(srcBytes, dstBytes) !== 0 || srcExec !== dstExec) {
        issues.add(`drift: ${dstRel}`);
      }
    }
  }

  const packsTree = walkTree(join(root, 'packs'), 'packs');
  for (const link of packsTree.symlinks) {
    issues.add(`symlink: ${link === 'packs' ? link : `packs/${link}`}`);
  }

  return [...issues].sort();
}

function main() {
  const args = process.argv.slice(2);
  const mode = args[0] ?? '--write';
  if (args.length > 1 || (mode !== '--check' && mode !== '--write')) {
    console.error('usage: pnpm manifests [--write | --check]');
    process.exitCode = 2;
    return;
  }
  const root = fileURLToPath(new URL('..', import.meta.url));
  if (mode === '--check') {
    const issues = checkManifests(root);
    if (issues.length > 0) {
      for (const issue of issues) console.error(`manifest check failed: ${issue}`);
      console.error('Run "pnpm manifests" to regenerate.');
      process.exitCode = 1;
    }
    return;
  }
  writeManifests(root);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}

import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const requireFromCli = createRequire(new URL('../../cli/package.json', import.meta.url));
const YAML = requireFromCli('yaml');

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const configureScript = join(repoRoot, 'hermes', 'configure.mjs');

const tempDirs = [];

function makeTemp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runConfigure(scriptPath, args) {
  return execFileSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function readFileWithStat(filePath, flags = constants.O_RDONLY) {
  const fd = openSync(filePath, flags);
  try {
    return { stat: fstatSync(fd), content: readFileSync(fd, 'utf8') };
  } finally {
    closeSync(fd);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('hermes/configure.mjs', () => {
  it('configures a fresh hermesRoot with .env, real guard files, config.yaml, and vault-check.sh', () => {
    const scratch = makeTemp('hermes-cfg-fresh-');
    const hermesRoot = join(scratch, 'hermes-root');
    const vault = join(scratch, 'vault');
    const cvaultHome = join(scratch, 'cvault-home');
    const skillsDir = join(scratch, 'skills');

    const stdout = runConfigure(configureScript, [
      '--profile',
      'brain',
      '--vault',
      vault,
      '--cvault-home',
      cvaultHome,
      '--skills-dir',
      skillsDir,
      '--pack',
      'second-brain',
      '--hermes-root',
      hermesRoot,
      '--json',
    ]);

    const summary = JSON.parse(stdout);
    const profileDir = join(hermesRoot, 'profiles', 'brain');
    expect(summary.profileDir).toBe(profileDir);
    expect(summary.changed).toEqual({ env: true, guard: true, config: true, script: true });

    expect(statSync(profileDir).mode & 0o777).toBe(0o700);

    const envPath = join(profileDir, '.env');
    expect(readFileSync(envPath, 'utf8')).toBe(`CVAULT_HOME=${cvaultHome}\n`);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);

    for (const fileName of ['plugin.yaml', '__init__.py']) {
      const dst = join(profileDir, 'plugins', 'cedarloom-guard', fileName);
      const src = join(repoRoot, 'hermes', 'guard', fileName);
      const { stat, content } = readFileWithStat(dst, constants.O_RDONLY | constants.O_NOFOLLOW);
      expect(stat.isFile()).toBe(true);
      expect(content).toBe(readFileSync(src, 'utf8'));
    }

    const parsed = YAML.parse(readFileSync(join(profileDir, 'config.yaml'), 'utf8'));
    expect(parsed).toEqual({
      skills: {
        external_dirs: [skillsDir],
        write_approval: true,
      },
      plugins: {
        enabled: ['cedarloom-guard'],
        hook_callback_timeout: 5,
      },
      terminal: {
        env_passthrough: ['CVAULT_HOME'],
      },
    });

    const script = readFileWithStat(join(profileDir, 'scripts', 'vault-check.sh'));
    expect(script.stat.mode & 0o777).toBe(0o755);
    expect(script.content).toBe(
      "#!/usr/bin/env bash\nset -euo pipefail\nout=$(cvault check 2>&1) && exit 0\nprintf '%s\\n' \"$out\"\n",
    );
  });

  it('merges existing config.yaml without losing unrelated keys and stays idempotent', () => {
    const scratch = makeTemp('hermes-cfg-merge-');
    const hermesRoot = join(scratch, 'hermes-root');
    const profileDir = join(hermesRoot, 'profiles', 'wiki_team');
    const vault = join(scratch, 'vault');
    const cvaultHome = join(scratch, 'cvault-home');
    const skillsDir = join(scratch, 'skills');

    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, '.env'), 'EXISTING=keep\nCVAULT_HOME=/old\n', 'utf8');
    writeFileSync(
      join(profileDir, 'config.yaml'),
      [
        '# User config',
        'model: foo',
        'skills: { external_dirs: ["/other"], custom: 1 }',
        'plugins:',
        '  enabled:',
        '    - user-plugin',
        '  custom_flag: false',
        'terminal:',
        '  env_passthrough: ["LANG"]',
        '',
      ].join('\n'),
      'utf8',
    );

    const args = [
      '--profile',
      'wiki_team',
      '--vault',
      vault,
      '--cvault-home',
      cvaultHome,
      '--skills-dir',
      skillsDir,
      '--pack',
      'wiki',
      '--hermes-root',
      hermesRoot,
      '--json',
    ];

    runConfigure(configureScript, args);

    const firstEnv = readFileSync(join(profileDir, '.env'), 'utf8');
    const firstConfig = readFileSync(join(profileDir, 'config.yaml'), 'utf8');
    const firstScript = readFileSync(join(profileDir, 'scripts', 'vault-check.sh'), 'utf8');

    expect(firstEnv).toBe(`EXISTING=keep\nCVAULT_HOME=${cvaultHome}\n`);
    expect(YAML.parse(firstConfig)).toEqual({
      model: 'foo',
      skills: {
        external_dirs: ['/other', skillsDir],
        custom: 1,
        write_approval: true,
      },
      plugins: {
        enabled: ['user-plugin', 'cedarloom-guard'],
        custom_flag: false,
        hook_callback_timeout: 5,
      },
      terminal: {
        env_passthrough: ['LANG', 'CVAULT_HOME'],
      },
    });

    const secondOut = JSON.parse(runConfigure(configureScript, args));
    expect(secondOut.changed).toEqual({ env: false, guard: false, config: false, script: false });
    expect(readFileSync(join(profileDir, '.env'), 'utf8')).toBe(firstEnv);
    expect(readFileSync(join(profileDir, 'config.yaml'), 'utf8')).toBe(firstConfig);
    expect(readFileSync(join(profileDir, 'scripts', 'vault-check.sh'), 'utf8')).toBe(firstScript);
  });

  it('rejects invalid --profile, invalid --pack, and duplicate top-level YAML sections', () => {
    const scratch = makeTemp('hermes-cfg-bad-');
    const base = [
      '--vault',
      join(scratch, 'vault'),
      '--cvault-home',
      join(scratch, 'cvault'),
      '--skills-dir',
      join(scratch, 'skills'),
      '--hermes-root',
      join(scratch, 'hermes'),
    ];

    expect(() =>
      runConfigure(configureScript, [...base, '--profile', '../evil', '--pack', 'second-brain']),
    ).toThrow();

    expect(() =>
      runConfigure(configureScript, [...base, '--profile', 'brain', '--pack', 'other']),
    ).toThrow();

    const profileDir = join(scratch, 'hermes', 'profiles', 'dup');
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, 'config.yaml'), 'skills:\n  custom: 1\nskills:\n  custom: 2\n', 'utf8');
    expect(() =>
      runConfigure(configureScript, [...base, '--profile', 'dup', '--pack', 'second-brain']),
    ).toThrow();
  });

  it('runs standalone when copied to a temp directory with no node_modules', () => {
    const scratch = makeTemp('hermes-cfg-standalone-');
    const isolatedHermes = join(scratch, 'isolated', 'hermes');
    const hermesRoot = join(scratch, 'hermes-root');
    const skillsDir = join(scratch, 'my skills');

    cpSync(join(repoRoot, 'hermes'), isolatedHermes, { recursive: true });
    expect(existsSync(join(scratch, 'node_modules'))).toBe(false);
    expect(existsSync(join(scratch, 'isolated', 'node_modules'))).toBe(false);

    const out = runConfigure(join(isolatedHermes, 'configure.mjs'), [
      '--profile',
      'solo',
      '--vault',
      join(scratch, 'vault'),
      '--cvault-home',
      join(scratch, 'cvault'),
      '--skills-dir',
      skillsDir,
      '--pack',
      'second-brain',
      '--hermes-root',
      hermesRoot,
    ]);
    expect(out).toContain("Configured Hermes profile 'solo'");

    const parsed = YAML.parse(
      readFileSync(join(hermesRoot, 'profiles', 'solo', 'config.yaml'), 'utf8'),
    );
    expect(parsed.skills.external_dirs).toEqual([skillsDir]);
    expect(parsed.plugins.enabled).toEqual(['cedarloom-guard']);
  });
});

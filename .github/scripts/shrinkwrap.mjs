// Updates cli/npm-shrinkwrap.json from cli/package.json in a scratch folder, where npm sees no workspace node_modules.
// The file goes in and out as package-lock.json, which npm writes on every version; both files share one format.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../cli/', import.meta.url));
const shrinkwrap = join(cli, 'npm-shrinkwrap.json');
const scratch = mkdtempSync(join(tmpdir(), 'cvault-shrinkwrap-'));
try {
  copyFileSync(join(cli, 'package.json'), join(scratch, 'package.json'));
  // The committed file keeps the versions it pins unless package.json asks for others.
  if (existsSync(shrinkwrap)) copyFileSync(shrinkwrap, join(scratch, 'package-lock.json'));
  execFileSync(
    'npm',
    ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/'],
    { cwd: scratch, stdio: 'inherit' },
  );
  copyFileSync(join(scratch, 'package-lock.json'), shrinkwrap);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

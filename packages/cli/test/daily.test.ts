import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const sb = fileURLToPath(new URL('../src/sb.ts', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const golden = join(repo, 'test/golden/daily');
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const files = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name))).sort();

// A scratch HOME and config folder with the golden vault before the run, DATE as today and every file last changed on
// 2020-01-01, as the script's golden output was captured.
function vaultOf() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sb-daily-')));
  scratch.push(home);
  const vault = join(home, 'vault');
  mkdirSync(join(home, 'config'));
  writeFileSync(join(home, 'config/config.json'), JSON.stringify({ vault, ...JSON.parse(readFileSync(join(golden, 'config.json'), 'utf8')) }));
  const old = new Date(2020, 0, 1, 12);
  for (const file of files(join(golden, 'before'))) {
    const to = join(vault, file.replaceAll('DATE', today()));
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, readFileSync(join(golden, 'before', file), 'utf8').replaceAll('DATE', today()));
    utimesSync(to, old, old);
  }
  const env = { PATH: process.env.PATH, HOME: home, SECOND_BRAIN_HOME: join(home, 'config'), ...(process.env.TZ && { TZ: process.env.TZ }) };
  const run = (...args: string[]) => spawnSync(process.execPath, [sb, ...args], { env, encoding: 'utf8' });
  return { home, vault, run };
}

test('daily apply golden: sb daily apply on the golden plan writes what the script wrote, each record line with a block id', () => {
  const { vault, run } = vaultOf();
  const r = run('daily', 'apply', join(golden, 'plan.json'), '--dir', repo);
  expect(r.status, r.stderr).toBe(0);
  const ids = /( \^[a-z][0-9a-z]{6})$/gm;
  const got = Object.fromEntries(files(vault).map((file) => [file.replaceAll(today(), 'DATE'), readFileSync(join(vault, file), 'utf8').replaceAll(today(), 'DATE')]));
  const want = Object.fromEntries(files(join(golden, 'after')).map((file) => [file, readFileSync(join(golden, 'after', file), 'utf8')]));
  expect(Object.keys(got)).toEqual(Object.keys(want));
  for (const file of Object.keys(want)) expect(got[file].replace(ids, ''), file).toBe(want[file]);
});

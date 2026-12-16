import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { withSchema } from '../../core/test/shipped.ts';

const cvault = fileURLToPath(new URL('../src/cvault.ts', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const golden = join(repo, 'test/golden/daily');
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const scratch: string[] = [];
afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const files = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name))).sort();

// A scratch HOME and config folder with the golden vault before the run, DATE as today and every file last changed on
// 2020-01-01, as the script's golden output was captured.
function vaultOf() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cvault-daily-')));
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
  withSchema(vault);
  const env = { PATH: process.env.PATH, HOME: home, SECOND_BRAIN_HOME: join(home, 'config'), ...(process.env.TZ && { TZ: process.env.TZ }) };
  const run = (...args: string[]) => spawnSync(process.execPath, [cvault, ...args], { env, encoding: 'utf8' });
  return { home, vault, run };
}

test('daily apply golden: cvault daily apply on the golden plan writes what the script wrote, each record line with a block id', () => {
  const { vault, run } = vaultOf();
  const r = run('daily', 'apply', join(golden, 'plan.json'), '--dir', join(repo, 'test/fixtures/product'));
  expect(r.status, r.stderr).toBe(0);
  const ids = /( \^[a-z][0-9a-z]{6})$/gm;
  const got = Object.fromEntries(files(vault).filter((file) => file !== 'schema.json').map((file) => [file.replaceAll(today(), 'DATE'), readFileSync(join(vault, file), 'utf8').replaceAll(today(), 'DATE')]));
  const want = Object.fromEntries(files(join(golden, 'after')).map((file) => [file, readFileSync(join(golden, 'after', file), 'utf8')]));
  expect(Object.keys(got)).toEqual(Object.keys(want));
  for (const file of Object.keys(want)) expect(got[file].replace(ids, ''), file).toBe(want[file]);
});

test('daily msg prints the UTF-16LE text of an inbox .msg; another file, a path out of inbox/ and a link are refused', () => {
  const { vault, run } = vaultOf();
  mkdirSync(join(vault, 'inbox/web-shop'), { recursive: true });
  writeFileSync(join(vault, 'inbox/web-shop/mail.msg'), Buffer.concat([Buffer.from([0xd0, 0xcf]), Buffer.from('From: Sam\nSubject: Plan', 'utf16le')]));
  writeFileSync(join(vault, 'inbox/note.txt'), 'text');
  writeFileSync(join(vault, 'secret.msg'), Buffer.from('secret', 'utf16le'));
  symlinkSync(join(vault, 'secret.msg'), join(vault, 'inbox/link.msg'));
  const read = run('daily', 'msg', 'web-shop/mail.msg');
  expect([read.stdout, read.stderr, read.status]).toEqual(['\ucfd0From: Sam\nSubject: Plan\n', '', 0]);
  for (const file of ['note.txt', '../secret.msg', 'link.msg', 'missing.msg']) {
    const refused = run('daily', 'msg', file);
    expect([refused.stdout, refused.stderr, refused.status]).toEqual(['', `cvault daily: no .msg file of inbox/ or one of its folders: ${file}\n`, 2]);
  }
  expect(run('daily', 'msg').status).toBe(2);
  renameSync(join(vault, 'inbox'), join(vault, 'elsewhere'));
  symlinkSync(join(vault, 'elsewhere'), join(vault, 'inbox'));
  const linked = run('daily', 'msg', 'web-shop/mail.msg');
  expect([linked.stdout, linked.stderr, linked.status]).toEqual(['', 'cvault daily: no .msg file of inbox/ or one of its folders: web-shop/mail.msg\n', 2]);
});

test('unknown daily subcommands exit 2 with usage', () => {
  const { run } = vaultOf();
  for (const args of [['today'], ['weekly', 'plan.json']]) {
    const result = run('daily', ...args);
    expect([result.stdout, result.status]).toEqual(['', 2]);
    expect(result.stderr).toMatch(/^usage: cvault daily apply/);
  }
});

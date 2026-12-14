import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ensureVault, fileExports, saveInbox } from '../src/index.ts';

// A scratch HOME per test with the vault at ~/brain and the config folder at ~/.config/second-brain, so ~ and the home
// folder checks never reach the real ones.
let home: string;
let vault: string;
let config: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'inbox-')));
  vi.stubEnv('HOME', home);
  vault = ensureVault(join(home, 'brain'), 'config.json', true);
  config = join(home, '.config/second-brain');
  mkdirSync(config, { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

// The lines and errors of a run, and the error that stopped it.
function run(results: () => Iterable<string | Error>) {
  const out: string[] = [];
  const errors: string[] = [];
  try {
    for (const result of results()) {
      if (result instanceof Error) errors.push(result.message);
      else out.push(result);
    }
  } catch (error) {
    return { out, errors, stopped: (error as Error).message };
  }
  return { out, errors, stopped: undefined };
}
const inbox = (folder: string, items: string[] | { text: () => Buffer }) => run(() => saveInbox(vault, folder, items));
const exportsRun = (raw = '~/exports') => run(() => fileExports(vault, raw, config));
const notes = (...names: string[]) => names.forEach((name) => writeFileSync(join(vault, 'projects', `${name}.md`), `# ${name}\n`));

// Writes the file with a modification time an hour ago, so the exports run takes it as settled.
function exported(path: string, text: string) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  const old = new Date(Date.now() - 3600000);
  utimesSync(path, old, old);
}

test('on macOS the exports folder is refused under ~/Documents, and inside the vault in another letter case', { skip: process.platform !== 'darwin' }, () => {
  for (const [path, message, dir] of [['~/Documents/exports', /macOS privacy protection/, 'Documents/exports'], ['~/BRAIN/exports', /may not hold the vault/, 'brain/exports']] as const) {
    mkdirSync(join(home, 'Documents/exports'), { recursive: true });
    mkdirSync(join(home, 'brain/exports'), { recursive: true });
    const r = exportsRun(path);
    expect(r.stopped, path).toMatch(message);
    expect(existsSync(join(home, dir, 'topics.txt')), path).toBe(false);
  }
});

test('inbox copies a handed-over item into its project folder or general/, never over a file, and makes no folder without a note', () => {
  notes('web-shop', 'linked', 'General');
  const mail = join(home, 'mail.eml');
  writeFileSync(mail, 'Subject: Checkout\n');
  utimesSync(mail, new Date('2026-12-01T10:00:00Z'), new Date('2026-12-01T10:00:00Z'));

  expect(inbox('web-shop', [mail])).toEqual({ out: [join(vault, 'inbox/web-shop/mail.eml')], errors: [], stopped: undefined });
  expect(inbox('web-shop', [mail]).out).toEqual([join(vault, 'inbox/web-shop/mail-1.eml')]);
  expect(readFileSync(mail, 'utf8')).toBe('Subject: Checkout\n');
  expect(readFileSync(join(vault, 'inbox/web-shop/mail.eml'), 'utf8')).toBe('Subject: Checkout\n');
  expect(statSync(join(vault, 'inbox/web-shop/mail.eml')).mtime.toISOString()).toBe('2026-12-01T10:00:00.000Z');

  const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  expect(inbox('general', { text: () => Buffer.from('first paste') }).out).toEqual([join(vault, `inbox/general/${day}.md`)]);
  expect(inbox('general', { text: () => Buffer.from('second paste') }).out).toEqual([join(vault, `inbox/general/${day}-1.md`)]);
  expect(readFileSync(join(vault, `inbox/general/${day}.md`), 'utf8')).toBe('first paste');

  // No note, the skipped folder in any case, a path, a dot-name, General.md as a second general folder, a file already
  // in the vault, a symbolic link as inbox folder, no text.
  const outside = join(home, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(vault, 'inbox/linked'));
  for (const [folder, items] of [['billing', [mail]], ['skipped', [mail]], ['Skipped', [mail]], ['../x', [mail]], ['a/b', [mail]],
    ['.x', [mail]], ['General', [mail]], ['general', [join(vault, 'inbox/web-shop/mail.eml')]], ['linked', [mail]],
    ['general', { text: () => Buffer.from('') }]] as const) {
    const r = inbox(folder, items as string[] | { text: () => Buffer });
    expect(r.out, folder).toEqual([]);
    expect(r.errors.length + (r.stopped ? 1 : 0), folder).toBe(1);
  }
  expect(readdirSync(join(vault, 'inbox')).sort()).toEqual(['general', 'linked', 'web-shop']);
  expect(readdirSync(join(vault, 'inbox/general')).sort()).toEqual([`${day}-1.md`, `${day}.md`]);
  expect(readdirSync(join(vault, 'inbox/web-shop')).sort()).toEqual(['mail-1.eml', 'mail.eml']);
  expect(readdirSync(outside)).toEqual([]);
});

test('inbox saves several files and the files of a folder in one call, and a bad item stops none of the others', () => {
  notes('web-shop', 'api');
  const items = join(home, 'items');
  mkdirSync(join(items, 'export/sub'), { recursive: true });
  for (const [name, text] of [['b.eml', 'b'], ['a.txt', 'a'], ['export/zeta.md', 'zeta'], ['export/alpha.md', 'alpha'], ['export/mid.json', 'mid'],
    ['export/locked.txt', 'locked'], ['export/.DS_Store', 'x'], ['export/sub/deep.txt', 'deep'], ['other/alpha.md', 'other alpha'], ['secret.txt', 'secret']]) {
    mkdirSync(join(items, name, '..'), { recursive: true });
    writeFileSync(join(items, name), text);
  }
  utimesSync(join(items, 'b.eml'), new Date('2026-12-01T10:00:00Z'), new Date('2026-12-01T10:00:00Z'));
  symlinkSync(join(items, 'secret.txt'), join(items, 'export/link.txt'));
  chmodSync(join(items, 'export/locked.txt'), 0o000);
  mkdirSync(join(items, 'empty/sub'), { recursive: true });
  writeFileSync(join(items, 'empty/.hidden'), 'x');
  const at = (name: string) => join(vault, 'inbox/web-shop', name);

  expect(inbox('general', [join(items, 'b.eml'), join(items, 'a.txt')]))
    .toEqual({ out: [join(vault, 'inbox/general/b.eml'), join(vault, 'inbox/general/a.txt')], errors: [], stopped: undefined });

  try {
    const r = inbox('web-shop', [join(items, 'b.eml'), join(items, 'a.txt'), join(items, 'missing.txt'), join(items, 'export'),
      join(items, 'other/alpha.md'), join(items, 'empty'), join(vault, 'goals.md')]);
    // In the order handed over, a folder's files by name; the same name from two folders gets -1.
    expect(r.out).toEqual([at('b.eml'), at('a.txt'), at('alpha.md'), at('mid.json'), at('zeta.md'), at('alpha-1.md')]);
    expect(r.errors.map((e) => e.replace(/^(EACCES: permission denied, copyfile '[^']*').*/, '$1'))).toEqual([
      `no such file or folder: ${join(items, 'missing.txt')}`, `EACCES: permission denied, copyfile '${join(items, 'export/locked.txt')}'`,
      `no files in folder: ${join(items, 'empty')}`, `already in the vault: ${join(vault, 'goals.md')}`,
    ]);
  } finally {
    chmodSync(join(items, 'export/locked.txt'), 0o600);
  }
  expect(readdirSync(join(vault, 'inbox/web-shop')).sort()).toEqual(['a.txt', 'alpha-1.md', 'alpha.md', 'b.eml', 'mid.json', 'zeta.md']);
  expect(readFileSync(at('alpha.md'), 'utf8')).toBe('alpha');
  expect(readFileSync(at('alpha-1.md'), 'utf8')).toBe('other alpha');
  expect(statSync(at('b.eml')).mtime.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  expect(readFileSync(join(items, 'export/zeta.md'), 'utf8')).toBe('zeta');

  // A bad inbox folder fails before any copy; a call whose every item fails makes no folder; a vault path in another
  // letter case is still in the vault (macOS volumes fold case; elsewhere the path does not exist).
  for (const [folder, ...paths] of [['billing', join(items, 'a.txt'), join(items, 'export')], ['api', join(items, 'missing.txt')],
    ['api', join(home, 'BRAIN/projects'), join(home, 'Brain/goals.md')]]) {
    const r = inbox(folder, paths);
    expect(r.out, folder).toEqual([]);
    expect(r.errors.length + (r.stopped ? 1 : 0), folder).toBeGreaterThan(0);
  }
  expect(readdirSync(join(vault, 'inbox')).sort()).toEqual(['general', 'web-shop']);
});

test('exports files each topic into its project folder or general/, moves the original to _done/ and lists the project names', () => {
  notes('web-shop', 'billing');
  const ex = join(home, 'exports');
  exported(join(ex, 'web-shop/2026-12-10-cart.md'), 'Cart limits\n');
  exported(join(ex, 'unknown/2026-12-10-b.TXT'), 'B\n');
  exported(join(ex, 'general/c.md'), 'C\n');
  exported(join(ex, 'Skipped/d.md'), 'D\n');
  exported(join(ex, 'web-shop/scan.pdf'), 'pdf');
  exported(join(ex, 'web-shop/.hidden.md'), 'hidden');
  exported(join(ex, 'top.md'), 'top');
  exported(join(ex, '_done/old/e.md'), 'E');
  exported(join(home, 'outside/f.md'), 'outside');
  symlinkSync(join(home, 'outside/f.md'), join(ex, 'web-shop/link.md'));
  symlinkSync(join(home, 'outside'), join(ex, 'linked'));
  writeFileSync(join(ex, 'web-shop/fresh.md'), 'still being written');
  chmodSync(join(ex, 'web-shop/2026-12-10-cart.md'), 0o777);
  exported(join(ex, 'x\ny/g.md'), 'G');
  // The daily plan trims a leading space, so it could not name the copy in inbox/ api/.
  writeFileSync(join(vault, 'projects/ api.md'), '# api\n');
  exported(join(ex, ' api/h.md'), 'H');

  const r = exportsRun();
  const line = (src: string, dest: string, done: string) =>
    `copied "${join(ex, src)}" to "${join(vault, 'inbox', dest)}", moved it to "${join(ex, '_done', done)}"`;
  expect(r).toEqual({
    out: [
      `left "${join(ex, ' api')}"`,
      line('Skipped/d.md', 'general/d.md', 'Skipped/d.md'),
      line('general/c.md', 'general/c.md', 'general/c.md'),
      line('unknown/2026-12-10-b.TXT', 'general/2026-12-10-b.TXT', 'unknown/2026-12-10-b.TXT'),
      line('web-shop/2026-12-10-cart.md', 'web-shop/2026-12-10-cart.md', 'web-shop/2026-12-10-cart.md'),
      `left "${join(ex, 'web-shop/fresh.md')}": changed within the last minute`,
      `left "${join(ex, 'web-shop/link.md')}"`,
      `left "${join(ex, 'web-shop/scan.pdf')}"`,
      `left ${JSON.stringify(join(ex, 'x\ny'))}`,
      `wrote "${join(ex, 'topics.txt')}"`,
    ],
    errors: [],
    stopped: undefined,
  });
  expect(readFileSync(join(vault, 'inbox/web-shop/2026-12-10-cart.md'), 'utf8')).toBe('Cart limits\n');
  // The plugin's mode, not the writer's.
  expect(statSync(join(vault, 'inbox/web-shop/2026-12-10-cart.md')).mode & 0o777).toBe(0o600);
  expect(readdirSync(join(vault, 'inbox')).sort()).toEqual(['general', 'web-shop']);
  expect(readdirSync(join(vault, 'inbox/general')).sort()).toEqual(['2026-12-10-b.TXT', 'c.md', 'd.md']);
  expect(readdirSync(join(ex, 'web-shop')).sort()).toEqual(['.hidden.md', 'fresh.md', 'link.md', 'scan.pdf']);
  expect(readdirSync(join(ex, 'unknown'))).toEqual([]);
  expect(readdirSync(join(ex, 'x\ny'))).toEqual(['g.md']);
  expect(readdirSync(join(ex, ' api'))).toEqual(['h.md']);
  expect(readFileSync(join(ex, '_done/web-shop/2026-12-10-cart.md'), 'utf8')).toBe('Cart limits\n');
  expect(readdirSync(join(ex, '_done')).sort()).toEqual(['Skipped', 'general', 'old', 'unknown', 'web-shop']);
  expect(readFileSync(join(ex, '_done/old/e.md'), 'utf8')).toBe('E');
  expect(readFileSync(join(ex, 'top.md'), 'utf8')).toBe('top');
  expect(readdirSync(join(home, 'outside'))).toEqual(['f.md']);
  expect(readFileSync(join(ex, 'topics.txt'), 'utf8')).toBe('billing\nweb-shop\n');
});

test('an exported file filed before is copied under a free name; topics.txt follows the notes', () => {
  notes('web-shop', 'billing');
  const ex = join(home, 'exports');
  exported(join(ex, 'web-shop/a.md'), 'Same\n');
  expect(exportsRun().errors).toEqual([]);
  exported(join(ex, 'web-shop/a.md'), 'Same\n');
  notes('api', '_done');
  expect(exportsRun().errors).toEqual([]);
  expect(readdirSync(join(vault, 'inbox/web-shop')).sort()).toEqual(['a-1.md', 'a.md']);
  expect(readdirSync(join(ex, '_done/web-shop')).sort()).toEqual(['a-1.md', 'a.md']);
  expect(readFileSync(join(ex, 'topics.txt'), 'utf8')).toBe('api\nbilling\nweb-shop\n');
});

test('an exports file that cannot be copied stays where it is, and a symlinked _done/ moves nothing', () => {
  notes('web-shop', 'billing');
  const ex = join(home, 'exports');
  exported(join(ex, 'web-shop/a.md'), 'A');
  exported(join(ex, 'web-shop/locked.md'), 'L');
  chmodSync(join(ex, 'web-shop/locked.md'), 0);
  // A second link to a vault note would show the note to the writer through its copy in _done/.
  linkSync(join(vault, 'goals.md'), join(ex, 'web-shop/goals.md'));
  utimesSync(join(ex, 'web-shop/goals.md'), new Date(Date.now() - 3600000), new Date(Date.now() - 3600000));
  try {
    const r = exportsRun();
    expect(r.errors.join('\n')).toMatch(/locked\.md" stays: EACCES/);
    expect(r.errors.join('\n')).toMatch(/goals\.md" stays: not a regular file with one link/);
  } finally {
    chmodSync(join(ex, 'web-shop/locked.md'), 0o600);
  }
  rmSync(join(ex, 'web-shop/goals.md'));
  expect(readdirSync(join(ex, 'web-shop'))).toEqual(['locked.md']);
  expect(readdirSync(join(ex, '_done/web-shop'))).toEqual(['a.md']);
  expect(readdirSync(join(vault, 'inbox/web-shop'))).toEqual(['a.md']);

  rmSync(join(ex, '_done'), { recursive: true });
  symlinkSync(join(vault, 'projects'), join(ex, '_done'));
  const r = exportsRun();
  expect(r.errors.join('\n')).toMatch(/locked\.md" stays: not a folder: _done/);
  expect(readdirSync(join(ex, 'web-shop'))).toEqual(['locked.md']);
  expect(readdirSync(join(vault, 'projects')).sort()).toEqual(['billing.md', 'web-shop.md']);
  expect(readdirSync(join(vault, 'inbox/web-shop'))).toEqual(['a.md']);
});

test('an exports folder that holds or lies in the vault or the config folder, is the home folder through a symlink, or is missing, changes nothing', () => {
  symlinkSync(home, join(home, 'home-link'));
  exported(join(vault, 'exports/web-shop/a.md'), 'A');
  for (const [path, message] of [['~/brain/exports', /may not hold the vault/], ['~/brain', /may not hold the vault/], ['~/.config', /may not hold the vault/],
    ['~', /a folder of its own/], ['~/home-link', /a folder of its own/], ['exports', /must be absolute/], ['~/missing', /is missing or not a folder/]] as const) {
    const r = exportsRun(path);
    expect(r.stopped, path).toMatch(message);
    expect(r.out, path).toEqual([]);
    expect(existsSync(join(home, 'missing')), path).toBe(false);
    expect(readdirSync(join(vault, 'inbox')), path).toEqual([]);
    expect(existsSync(join(vault, 'exports/topics.txt')), path).toBe(false);
  }
});

test('a folder project takes inbox items and exports like a flat one, and topics.txt lists it once', () => {
  notes('flat');
  mkdirSync(join(vault, 'projects/big/designs'), { recursive: true });
  writeFileSync(join(vault, 'projects/big/big.md'), '# big\n');
  writeFileSync(join(vault, 'projects/big/designs/cart.md'), '# cart\n');
  // A folder without its project note is no project.
  mkdirSync(join(vault, 'projects/loose'));
  writeFileSync(join(vault, 'projects/loose/notes.md'), '# notes\n');
  writeFileSync(join(home, 'a.txt'), 'A\n');

  for (const project of ['big', 'flat']) {
    expect(inbox(project, [join(home, 'a.txt')]).out).toEqual([join(vault, 'inbox', project, 'a.txt')]);
  }
  for (const project of ['loose', 'cart', 'designs']) {
    expect(inbox(project, [join(home, 'a.txt')]).stopped).toBe(`no project note projects/${project}.md or projects/${project}/${project}.md: save into general instead`);
  }

  const ex = join(home, 'exports');
  exported(join(ex, 'big/b.md'), 'B\n');
  exported(join(ex, 'loose/c.md'), 'C\n');
  expect(exportsRun().errors).toEqual([]);
  expect(readFileSync(join(vault, 'inbox/big/b.md'), 'utf8')).toBe('B\n');
  expect(readFileSync(join(vault, 'inbox/general/c.md'), 'utf8')).toBe('C\n');
  expect(readFileSync(join(ex, 'topics.txt'), 'utf8')).toBe('big\nflat\n');
});

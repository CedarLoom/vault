import {
  chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { saveInbox } from '../../src/core/index.ts';
import { newVault } from './shipped.ts';

// A scratch HOME per test with the vault at ~/brain, so ~ and the home folder checks never reach the real ones.
let home: string;
let vault: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'inbox-')));
  vi.stubEnv('HOME', home);
  vault = newVault(join(home, 'brain'));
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
const notes = (...names: string[]) => names.forEach((name) => writeFileSync(join(vault, 'projects', `${name}.md`), `# ${name}\n`));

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

test('a folder project takes inbox items like a flat one', () => {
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
});

// `cvault forget`: forgets a person of a note in the forgettable folder of the vault's schema.json, people/ in
// second-brain's, by `## People notes` of templates/core.md and the owner's rules of CedarLoom/second-brain#178 and #327. The plan reads the vault and lists where the person is mentioned: each row of
// another note that names the person by the note name, an alias or a link, and, marked unsure, each row that names
// them only by the first name or by a name another person note shares; and the files whose path, or for inbox/ and
// archive/ whose text, names them. The forget deletes only the person note, under the vault lock and only while it is
// still the note read; no mention is edited, so the user removes them by hand.
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { forget as forgetBatch, type Options, outsideVault, read } from './gateway.ts';
import { ShapeError } from './ops.ts';
import { notePaths } from './paths.ts';
import { decode, key, personNotes, words } from './people.ts';
import { loadSchema } from './schema.ts';

// A row of a note that names the person: its path, 1-based line number and text without its line ending; `unsure`
// when it names them only by the first name or a shared name.
export type Mention = { note: string; line: number; text: string; unsure?: true };
// What a forget deletes and lists: the person note, the rows that mention the person, the other files that name them
// and what stays outside the vault's notes.
export type ForgetPreview = { person: string; names: string[]; delete: string; mentions: Mention[]; files: string[]; stays: string[] };

// What the forget leaves outside the notes; the preview names it.
const stays = [
  'git history keeps the note as last committed',
  'daily-plan.json in the config folder until the next daily run',
  'index.sqlite in the config folder until its next sync, and its freed pages until SQLite reuses them',
  'dashboard.html in the config folder, left by an earlier version, until the user deletes it',
];

// The matchers of the person: certain by a name or alias no other person note has, unsure by the first name or a
// shared name. Each tests a text as people.ts compares names: percent escapes decoded, in NFC, as whole words in any
// case.
function matchers(root: string, folder: string, person: string) {
  const notes = personNotes(root, folder);
  const own = notes.find((entry) => entry.path === person);
  if (!own) throw new ShapeError(`${person} is no person note of ${folder}/`);
  const others = new Set(notes.filter((entry) => entry.path !== person).flatMap((entry) => entry.names));
  const stem = person.slice(0, -'.md'.length).split('/').at(-1) ?? '';
  const parts = key(stem).split(' ');
  const firstName = parts[0];
  const first = parts.length > 1 && firstName !== undefined && !own.names.includes(firstName) ? [firstName] : [];
  const test = (names: string[]) => {
    if (names.length === 0) return () => false;
    const regex = words(names, 'iu');
    return (text: string) => regex.test(decode(text).normalize('NFC'));
  };
  return {
    names: own.names,
    sure: test(own.names.filter((name) => !others.has(name))),
    maybe: test([...own.names.filter((name) => others.has(name)), ...first]),
  };
}

// The plan of the forget, read from the vault now: its preview, the snapshot of the person note and the vault's schema.
// Throws ShapeError for a call the forget refuses, such as for a note outside the forgettable folder, and an error for a
// note it cannot read.
function plan(home: string, vault: string, person: string) {
  const root = outsideVault(home, vault);
  const schema = loadSchema(vault);
  const folder = schema.forgettable;
  if (folder === undefined) throw new ShapeError(`the vault's schema.json names no forgettable folder: ${person}`);
  const escaped = folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`^${escaped}/(?:[^/]+/)?[^/]+\\.md$`).test(person)) throw new ShapeError(`a forget takes a person note of ${folder}/: ${person}`);
  const snapshot = read(vault, person);
  // The person note by its file: on a volume that ignores case, notePaths may list it as People/<name>.md.
  const self = statSync(join(root, person), { bigint: true });
  const isSelf = (path: string) => {
    const stat = lstatSync(join(root, path), { bigint: true });
    return stat.ino === self.ino && stat.dev === self.dev;
  };
  const { names, sure, maybe } = matchers(root, folder, person);
  const named = (text: string) => sure(text) || maybe(text);
  const mentions: Mention[] = [];
  for (const note of notePaths(root)) {
    if (isSelf(note)) continue;
    // A lossy read: the text only feeds the list.
    readFileSync(join(root, note), 'utf8').split('\n').forEach((line, k) => {
      const text = line.replace(/\r$/, '');
      if (sure(text)) mentions.push({ note, line: k + 1, text });
      else if (maybe(text)) mentions.push({ note, line: k + 1, text, unsure: true });
    });
  }
  const preview: ForgetPreview = { person, names, delete: person, mentions, files: files(root, named, isSelf), stays };
  return { preview, snapshot, schema };
}

// The files whose path names the person, surely or not, the person note aside, and the files of inbox/ and archive/
// whose text does: regular files only, no link followed, no dot entry. A text is read as UTF-8 and as UTF-16LE, as a
// .msg holds it.
function files(root: string, names: (text: string) => boolean, isSelf: (path: string) => boolean) {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        if (isSelf(path)) continue;
        const raw = path.startsWith('inbox/') || path.startsWith('archive/');
        if (names(path)) found.push(path);
        else if (raw) {
          const bytes = readFileSync(join(root, path));
          if (names(bytes.toString('utf8')) || names(bytes.toString('utf16le'))) found.push(path);
        }
      }
    }
  };
  walk('');
  return found.sort();
}

// `cvault forget <person>` without `--yes`: the preview of the forget (plan), after a dry run of its batch, so the
// gateway's checks run first. It writes nothing.
export async function previewForget(home: string, vault: string, person: string, options: Options) {
  const { preview, snapshot, schema } = plan(home, vault, person);
  await forgetBatch(schema, home, vault, snapshot, { ...options, dryRun: true });
  return preview;
}

// `cvault forget <person> --yes`: deletes the person note, which under the vault lock must still be the note read; else
// ConflictError, and nothing is written. Returns the preview, whose mentions were read before the lock.
export async function forgetPerson(home: string, vault: string, person: string, options: Options) {
  const { preview, snapshot, schema } = plan(home, vault, person);
  await forgetBatch(schema, home, vault, snapshot, options);
  return preview;
}

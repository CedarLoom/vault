// The people policy of the write gateway, by People modes in templates/core.md and the crm pack: a people note takes
// lines only with the user's crm consent and records its date, and in roles mode a new line names a group label where
// it would name a person of a people/ note. scripts/vault.mjs keeps its own copy of the labels until it moves into the
// core.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Config } from '@second-brain/schema';
import { parse } from './note.ts';
import { noteKind, notePaths } from './paths.ts';

// The group labels that stand for people in roles mode.
export const labels = ['team', 'management', 'customer side', 'other org'];
// The label of a person by the `relation` of their note, where one label fits.
const relationLabels = new Map([['manager', 'management'], ['report', 'team'], ['peer', 'team']]);

// Roles mode, and the date of the crm consent while the crm pack is on.
export type Policy = { roles: boolean; consent?: string };
// A refusal by the people policy. Neither names a person nor a note.
export const refusals = {
  consent: {
    rule: 'people: no crm consent',
    reason: 'refused: a people note takes lines only while the crm pack is on and config.json holds its consent date',
  },
  roles: { rule: 'people: roles mode', reason: 'refused: in roles mode a people note is a group label\'s, such as people/team.md' },
  label: { rule: 'people: no group label', reason: 'refused: a line names a person whose people note gives no group label' },
  name: {
    rule: 'people: a name',
    reason: 'refused: a line names a person of a people note in a form roles mode cannot rewrite',
  },
};

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// The policy of config.json in the config folder. Without one: names and no consent. A config that is no JSON or that
// packages/schema refuses is an error, so a typo never turns names or consent on.
export function policy(home: string): Policy {
  const file = join(home, 'config.json');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (code(error) === 'ENOENT') return { roles: false };
    throw error;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
  const config = Config.safeParse(data);
  if (!config.success) {
    const [issue] = config.error.issues;
    throw new Error(`${file}: ${issue.path.join('.') || 'the config'}: ${issue.message}`);
  }
  const { people, templates = [], consent } = config.data;
  return { roles: people === 'roles', consent: templates.includes('crm') ? consent?.crm : undefined };
}

// A note's path with its top folder in lowercase: on a volume that ignores case, People/ is the people folder whether
// the caller typed it or the volume stores it so.
const folded = (path: string) => path.replace(/^[^/]*\//, (top) => top.toLowerCase());
// Whether a note is a people note by any of its paths, such as the one its caller typed and the one its volume stores.
const isPerson = (path: string) => noteKind(folded(path)) === 'person';
export const personNote = (paths: string[]) => paths.some(isPerson);

// The refusal of a write to the note at `paths`, undefined when the policy allows it.
export function noteRefusal(paths: string[], { roles, consent }: Policy) {
  if (!personNote(paths)) return undefined;
  if (consent === undefined) return refusals.consent;
  // Each path that is a people note's, as the real path of a people/ reached through a symbolic link is not.
  if (roles && !paths.filter(isPerson).every((path) => labels.some((label) => folded(path) === `people/${label}.md`))) {
    return refusals.roles;
  }
  return undefined;
}

// What stands between the parts of a name: blanks, underscores and the %20 of a link target, as in a no-break space,
// Riya_Patel or people/Riya%20Patel.md.
const blanks = String.raw`(?:[\s_]|%20)+`;
// A name as it is compared: in Unicode NFC, lowercase, with each run of blanks as one space and none around it.
const key = (name: string) => name.normalize('NFC').toLowerCase().replace(new RegExp(blanks, 'g'), ' ').trim();
// The names as whole words, longest first, so a full name wins over an alias inside it.
const words = (names: string[], flags: string) => {
  const sorted = [...names].sort((a, b) => b.length - a.length);
  const escaped = sorted.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', blanks));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{N}])`, flags);
};
// The text with each run of percent escapes decoded, as in a link target such as people/Riya%20Patel.md.
const decode = (text: string) => text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
  try {
    return decodeURIComponent(run);
  } catch {
    return run;
  }
});

// Each name and alias of the person notes in people/, folded, with its person's label: the group folder when it is a
// label, else the label of the note's relation. Null where no label fits, or where two persons of one name differ. The
// notes of the labels at the top of people/ are no persons.
function persons(root: string) {
  let paths;
  try {
    paths = notePaths(root, 'people');
  } catch (error) {
    if (code(error) === 'ENOENT') return new Map<string, string | null>();
    throw error;
  }
  const found = new Map<string, string | null>();
  for (const path of paths) {
    const parts = path.slice(0, -'.md'.length).split('/');
    const name = parts.at(-1)!;
    if (parts.length === 2 && labels.includes(name)) continue;
    const front = parse(readFileSync(join(root, path), 'utf8')).front;
    // Its aliases are unknown, so one of them could reach the vault. The path could name the person.
    if (front && 'error' in front) throw new Error('a note in people/ has broken front matter: run sb validate');
    const data = front?.data ?? {};
    const label = parts.length === 3 && labels.includes(parts[1]) ? parts[1] : relationLabels.get(String(data.relation));
    const aliases = [data.aliases].flat().filter((alias): alias is string => typeof alias === 'string');
    for (const each of [name, ...aliases].map(key)) {
      if (each.trim() === '' || labels.includes(each)) continue;
      found.set(each, !found.has(each) || found.get(each) === (label ?? null) ? (label ?? null) : null);
    }
  }
  return found;
}

// The texts with each name and alias of a person note in people/ replaced by the person's label, as a whole word in any
// case, and each [[link]] to such a note by a link to the label, in one pass, so a label is never read as a name. A text
// that names no one stays as it is; one that does is in Unicode NFC. The refusal when a named person has no label, or
// when a name stays in a rewritten text, compared as `key` folds it and with its percent escapes decoded: a case that
// the regex folds otherwise, such as \u0130, or a link target with an escaped letter. With `eol`, the texts are adjacent
// lines of one note, which the check also reads joined by it: a name can wrap across a line ending.
export function rewrite(root: string, texts: string[], eol?: string): string[] | typeof refusals.label {
  const byKey = persons(root);
  if (byKey.size === 0) return texts;
  const word = words([...byKey.keys()], 'giu');
  const left = words([...byKey.keys()], 'u');
  // A [[link]] and its target, up to a `|` or `#`; the classes do not overlap, so an unclosed [[ costs linear time.
  const link = String.raw`\[\[([^[\]|#]*)(?:[|#][^[\]]*)?\]\]`;
  const either = new RegExp(`${link}|${word.source}`, 'giu');
  let unlabeled = false;
  const label = (name: string) => {
    // A name the regex matched in a case that toLowerCase folds otherwise finds no label either.
    const found = byKey.get(key(name));
    if (!found) unlabeled = true;
    return found ?? '';
  };
  const rewritten = texts.map((text) => {
    const nfc = text.normalize('NFC');
    let changed = false;
    const named = (name: string) => {
      changed = true;
      return label(name);
    };
    const result = nfc.replace(either, (whole, target: string | undefined) => {
      if (target === undefined) return named(whole);
      const name = target.split('/').at(-1)!.replace(/\.md$/i, '');
      // A link to another note keeps its target, with each name in it replaced.
      return byKey.has(key(name)) ? `[[${named(name)}]]` : whole.replace(word, named);
    });
    return changed ? result : text;
  });
  if (unlabeled) return refusals.label;
  const checked = eol === undefined ? rewritten : [...rewritten, rewritten.join(eol)];
  if (checked.some((text) => left.test(key(decode(text))))) return refusals.name;
  return rewritten;
}

// The lines of a note's text, each with its line ending, for `rewrite` with `eol` '': each line is rewritten alone, so
// no line ending is replaced, and the name check reads them joined.
export const noteLines = (text: string) => text.split(/(?<=\n)/);

// The texts as a batch writes them by the policy of config.json in the config folder `home`: rewritten in roles mode,
// or the rewrite's refusal. `eol` is rewrite's.
export const asWritten = (home: string, root: string, texts: string[], eol?: string) =>
  (policy(home).roles ? rewrite(root, texts, eol) : texts);

// The note's text with `consent: <date>` as the last key of its front matter, or as a front matter of its own when it
// has none. A note with a consent key keeps it. Throws, so nothing is written, when the key would change another value.
export function withConsent(text: string, path: string, date: string) {
  const eol = /\r?\n/.exec(text)?.[0] ?? '\n';
  const line = `consent: ${date}${eol}`;
  const front = parse(text).front;
  let updated;
  if (!front) {
    // After a byte order mark, which only the first line may hold.
    const bom = text.startsWith('﻿') ? '﻿' : '';
    updated = `${bom}---${eol}${line}---${eol}${text.slice(bom.length)}`;
  } else {
    if ('error' in front) throw new Error(`${path}: its front matter is broken: ${front.error}`);
    if (Object.hasOwn(front.data, 'consent')) return text;
    const block = front.lines.join('');
    updated = [...front.lines.slice(0, -1), line, front.lines.at(-1)!].join('') + text.slice(block.length);
  }
  const after = parse(updated).front;
  const before = front && 'data' in front ? front.data : {};
  if (!after || !('data' in after) || !isDeepStrictEqual(after.data, { ...before, consent: date })) {
    throw new Error(`${path}: its front matter takes no consent key: add consent: ${date} to it`);
  }
  return updated;
}

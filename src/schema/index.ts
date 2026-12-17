// The shapes cvault reads from files: the config folder's config.json and the vault's schema.json. The shapes of the
// vault's notes and line records come from schema.json alone (src/core schema.ts).
import { z } from 'zod';

export const IsoDate = z.iso.date();

// $CVAULT_HOME/config.json, with the keys cvault reads. A path is absolute or starts with ~/; where it may
// lie is checked where it is used.
const path = z.string().regex(/^(\/|~\/|~$)/);
// Who uses the vault: one person, a few people on one vault, or a team with review. A missing key means personal.
// Setup writes it; a shared vault's batches, and a team vault's on a review branch, pull and push (src/core
// git.ts).
export const Profile = z.enum(['personal', 'shared', 'team']);
export const Config = z.looseObject({
  vault: path,
  profile: Profile.optional(),
  sessions: z.union([z.literal('off'), z.strictObject({ allow: z.array(path) })]).optional(),
});
export type Config = z.infer<typeof Config>;

// The front matter types of Obsidian's properties (https://obsidian.md/help/properties).
export const PropertyType = z.enum(['text', 'list', 'number', 'checkbox', 'date', 'datetime']);
export type PropertyType = z.infer<typeof PropertyType>;
// The value of an inline field `[field:: value]` of a record kind: one text, one date, a list of texts (a field the
// line may repeat), or one of the listed values.
const FieldType = z.union([z.enum(['text', 'date', 'list']), z.array(z.string().min(1)).min(1)]);
// A file at the vault's root, by its name: no slash, no dot part, no control character.
const rootFile = z.string().regex(/^(?!\.)[^/\\\0-\x1f\x7f]+$/, 'a file at the vault root: no slash, no leading dot');
const name = z.string().min(1);
const regex = z.string();

// <vault>/schema.json, version 2: everything the core knows of the vault's folders, files, notes and records. Each
// regex is a string, compiled without flags.
// - folders: the top-level folders cvault init and ensure create, with their rules: refuse takes no note write, only
//   the new files `cvault source add` adds, forgettable holds the person notes `cvault forget` deletes, noSymlink
//   refuses the folder as a symbolic link.
// - files: root files created with their text when missing. context: the root files a session starts with, in order.
// - properties: one type per front matter key, vault-wide.
// - notes: note kinds by a regex over the vault-relative path, the first match wins: their required properties, the
//   values a property may take, the days without a commit after which a note is stale, and whether another note must
//   link to it.
// - kinds: the record kinds: a line form, or the meeting kind's meeting; per kind its inline fields and the fields a
//   line needs, a nested list naming fields of which one is enough.
// - views: lines placed without block ids: at a note's end, under a fixed heading path, or under a `## ` heading that
//   each write names (`cvault note append`), whose text has the form `title`. noPersonalData: the vault keeps no person notes and no contact
//   detail.
export const VaultSchema = z.strictObject({
  type: z.string(),
  version: z.literal(2),
  folders: z.record(z.string().regex(/^(?!\.)[^/\\\0-\x1f\x7f]+$/, 'a top-level folder: no slash, no leading dot'), z.strictObject({
    refuse: z.boolean().optional(), forgettable: z.boolean().optional(), noSymlink: z.boolean().optional(),
  })).default({}),
  files: z.record(rootFile, z.string()).default({}),
  context: z.array(rootFile).default([]),
  properties: z.record(name, PropertyType).default({}),
  notes: z.record(name, z.strictObject({
    path: regex,
    required: z.array(name).optional(),
    values: z.record(name, z.array(z.string()).min(1)).optional(),
    staleDays: z.int().positive().optional(),
    linked: z.boolean().optional(),
  })).default({}),
  kinds: z.record(name, z.union([
    z.strictObject({
      prefix: z.string(), heading: z.string(), form: z.enum(['checkbox', 'dated', 'optionally dated', 'fields']),
      fields: z.record(z.string().regex(/^[\w-]+$/), FieldType).default({}),
      required: z.array(z.union([name, z.array(name).min(2)])).default([]),
    }),
    z.strictObject({
      prefix: z.string(), heading: z.string(),
      meeting: z.strictObject({ level: z.int(), folder: z.string(), title: regex, form: z.string(), read: regex }),
    }),
  ])),
  views: z.record(z.string(), z.strictObject({
    notes: z.strictObject({ path: regex, date: z.boolean().optional(), label: z.string() }),
    line: regex,
    place: z.union([
      z.strictObject({ at: z.literal('end') }),
      z.strictObject({ at: z.literal('heading'), title: regex }),
      z.strictObject({
        under: z.array(z.string()), empty: z.string().optional(),
        max: z.strictObject({ lines: z.int().positive(), why: z.string() }).optional(),
      }),
    ], { error: 'a place is { "at": "end" }, { "at": "heading", "title": "<regex>" } or { "under": [...] }' }),
  })).default({}),
  noPersonalData: z.boolean().optional(),
});
export type VaultSchema = z.infer<typeof VaultSchema>;

// A schema issue as one text: what failed, the path of the failing part and the message.
export function issueText(what: string, issue: { path: PropertyKey[]; message: string }) {
  const where = [what, issue.path.map(String).join('.')].filter(Boolean).join(' ');
  return where === '' ? issue.message : `${where}: ${issue.message}`;
}

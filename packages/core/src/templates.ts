// The templates folder of the plugin: templates/core.md, whose table names the front matter fields, and a pack file per
// pack, with its id, title, summary and setup in its front matter.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Pack = { id: string; title?: string; summary?: string; setup?: string };

// The pack files of the templates folder `dir` but core.md, each with the keys of its front matter, by id.
export function packs(dir: string): Pack[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md') && file !== 'core.md')
    .sort()
    .map((file) => {
      const front = readFileSync(join(dir, file), 'utf8').match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
      const keys = Object.fromEntries([...front.matchAll(/^([\w-]+):(.*)$/gm)].map(([, key, value]) => [key, value.trim()]));
      return { ...keys, id: file.slice(0, -'.md'.length) };
    });
}

// A front matter field of core.md: its name, whether every note needs it, the folder it belongs to (null for every
// note, undefined for another place), whether it holds a date, and its listed values.
export type Field = { name: string; folder: string | null | undefined; every: boolean; date: boolean; list: string[] | null };

// The front matter fields of core.md in the templates folder `dir`.
export function coreFields(dir: string): Field[] {
  const text = readFileSync(join(dir, 'core.md'), 'utf8');
  const fields: Field[] = [];
  for (const [, name, where, values] of text.matchAll(/^\| `(\w+)` \| front matter, ([^|]+?) \| ([^|]+) \|$/gm)) {
    const folder = where === 'every note' ? null : where.startsWith('project') ? 'projects' : where.startsWith('person') ? 'people' : undefined;
    const list = /^(`[^`]+`(, )?)+$/.test(values.trim()) ? [...values.matchAll(/`([^`]+)`/g)].map((m) => m[1]) : null;
    const date = list?.join() === 'YYYY-MM-DD';
    fields.push({ name, folder, every: where === 'every note', date, list: date ? null : list });
  }
  return fields;
}

// The templates folder of the plugin: templates/core.md, whose table names the front matter fields.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A front matter field of core.md: its name, whether every note needs it, the folder it belongs to (null for every
// note, undefined for another place), whether it holds a date, and its listed values.
export type Field = { name: string; folder: string | null | undefined; every: boolean; date: boolean; list: string[] | null };

// The front matter fields of core.md in the templates folder `dir`.
export function coreFields(dir: string): Field[] {
  const text = readFileSync(join(dir, 'core.md'), 'utf8');
  const fields: Field[] = [];
  for (const [, name, where, values] of text.matchAll(/^\| `(\w+)` \| front matter, ([^|]+?) \| ([^|]+) \|$/gm)) {
    if (name === undefined || where === undefined || values === undefined) continue;
    const folder = where === 'every note' ? null : where.startsWith('project') ? 'projects' : where.startsWith('person') ? 'people' : undefined;
    const list = /^(`[^`]+`(, )?)+$/.test(values.trim())
      ? [...values.matchAll(/`([^`]+)`/g)].flatMap((m) => (m[1] === undefined ? [] : [m[1]]))
      : null;
    const date = list?.join() === 'YYYY-MM-DD';
    fields.push({ name, folder, every: where === 'every note', date, list: date ? null : list });
  }
  return fields;
}

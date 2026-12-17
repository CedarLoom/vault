export type Mode = 'personal' | 'team';

export interface Preset {
  readonly mode: Mode;
  readonly folders: readonly string[];
  readonly refused: readonly string[];
  readonly rootViews: readonly string[];
  readonly noPersonalData: boolean;
  readonly rulesRequired: boolean;
  readonly allowedFields: ReadonlySet<string>;
  readonly statusValues: ReadonlySet<string>;
  readonly confidenceValues: ReadonlySet<string>;
}

const CONFIDENCE = new Set(['high', 'medium', 'low']);
const LIST_FIELDS = new Set(['tags', 'aliases', 'repos', 'refs']);
const DATE_FIELDS = new Set(['created', 'updated', 'reviewed', 'date']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const PRESETS: Readonly<Record<Mode, Preset>> = {
  personal: {
    mode: 'personal',
    folders: ['topics', 'hubs', 'decisions', 'research', 'daily'],
    refused: [],
    rootViews: ['Home.md', 'Brain.base'],
    noPersonalData: false,
    rulesRequired: false,
    allowedFields: new Set([
      'title', 'status', 'created', 'updated', 'reviewed',
      'confidence', 'tags', 'aliases', 'source', 'repos', 'refs',
    ]),
    statusValues: new Set(['active', 'paused', 'done', 'accepted', 'superseded', 'contested']),
    confidenceValues: CONFIDENCE,
  },
  team: {
    mode: 'team',
    folders: ['topics', 'hubs', 'decisions', 'research', 'views'],
    refused: ['sources'],
    rootViews: ['Home.md', 'index.md', 'log.md'],
    noPersonalData: true,
    rulesRequired: true,
    allowedFields: new Set([
      'title', 'category', 'status', 'created', 'updated',
      'confidence', 'tags', 'aliases',
    ]),
    statusValues: new Set(['active', 'draft', 'contested', 'archived']),
    confidenceValues: CONFIDENCE,
  },
};

export function isMode(value: unknown): value is Mode {
  return value === 'personal' || value === 'team';
}

export function getPreset(mode: Mode): Preset {
  return PRESETS[mode];
}

export function isWritableNotePath(
  preset: Preset,
  rel: string,
  allowRootViews = false,
): { ok: true } | { ok: false; reason: string; code: 1 | 2 } {
  if (!rel.endsWith('.md')) {
    return { ok: false, reason: `${rel}: note must be a .md file`, code: 1 };
  }
  const slash = rel.indexOf('/');
  if (slash === -1) {
    if (allowRootViews && preset.rootViews.includes(rel)) return { ok: true };
    return { ok: false, reason: `${rel}: not inside a writable note folder`, code: 1 };
  }
  const top = rel.slice(0, slash);
  if (preset.refused.includes(top)) {
    return { ok: false, reason: `${rel}: ${top}/ is add-only; use cvault source add`, code: 1 };
  }
  if (!preset.folders.includes(top)) {
    return { ok: false, reason: `${rel}: ${top}/ is not a writable folder in ${preset.mode} mode`, code: 1 };
  }
  return { ok: true };
}

/** True for vault notes subject to rules.md Skip: terms (excludes repo meta files like AGENTS.md and .github/). */
export function isNotePath(preset: Preset, rel: string): boolean {
  if (!rel.endsWith('.md')) return false;
  const slash = rel.indexOf('/');
  if (slash === -1) return preset.rootViews.includes(rel);
  const top = rel.slice(0, slash);
  return preset.folders.includes(top) || preset.refused.includes(top);
}

/** True for editable Markdown notes checked for front matter, wikilinks, staleness, and orphans. */
export function isManagedNote(preset: Preset, rel: string): boolean {
  if (!rel.endsWith('.md')) return false;
  const slash = rel.indexOf('/');
  if (slash === -1) return preset.rootViews.includes(rel);
  return preset.folders.includes(rel.slice(0, slash));
}

export function validateFrontMatter(preset: Preset, data: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (!preset.allowedFields.has(key)) {
      errors.push(`unknown front matter field "${key}" for ${preset.mode} mode`);
      continue;
    }
    if (value === null || value === undefined) continue;
    if (key === 'status' && (typeof value !== 'string' || !preset.statusValues.has(value))) {
      errors.push(`invalid status value`);
    } else if (key === 'confidence' && (typeof value !== 'string' || !preset.confidenceValues.has(value))) {
      errors.push(`invalid confidence value`);
    } else if (LIST_FIELDS.has(key)) {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        errors.push(`field "${key}" must be a list of strings`);
      }
    } else if (DATE_FIELDS.has(key)) {
      const str = value instanceof Date ? value.toISOString().slice(0, 10) : value;
      if (typeof str !== 'string' || !ISO_DATE.test(str)) {
        errors.push(`field "${key}" must be a YYYY-MM-DD date`);
      }
    } else if (typeof value !== 'string') {
      errors.push(`field "${key}" must be a string`);
    }
  }
  return errors;
}

// `cvault check --dir <plugin folder> [--json]`: checks the configured vault by the templates of the plugin
// folder and changes nothing. It prints, one line each: what the core cannot read (parse) and what packages/schema
// rejects (schema) in the notes of projects/, people/, orgs/, research/ and daily/, as `<note>:<line> <kind> <message>`
// (goals.md and rules.md are not checked); each finding of the health check (packages/core health.ts) as `<path> <check>
// <detail>`; `Not checked: <reasons>` when the check left something out; the check's summary; and `Uncommitted: <n>
// (<paths>)` when the vault's git tree has uncommitted changes, or `Uncommitted: not checked: <reason>` when it has no
// repository (omitted on a clean tree). `--json` prints one object: { validate, health, uncommitted }. Exit 1 with a
// validate or health finding, 0 without, 2 on a bad call or an error.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  check as health, ConflictError, keepsNoPersonalData, loadSchema, noteKind, notePaths, parse, read, records, summary, uncommitted, type VaultRules,
} from '@vault/core';
import { DailyFront, issueText, LineRecord, OrganizationFront, PersonFront, ProjectFront, ResearchFront } from '@vault/schema';
import { configFile, loadConfig } from './config.ts';

type Finding = { kind: 'parse' | 'schema'; note: string; line: number; message: string };

type Schema = { safeParse(data: unknown): { error?: { issues: { path: PropertyKey[]; message: string }[] } } };

// The folders whose notes packages/schema checks, and the front matter schema of each note kind there. Another note
// there, such as a design note in a project folder, takes the front matter all notes share, that of a daily note.
const checked = new Set(['projects', 'people', 'orgs', 'research', 'daily']);
const fronts = new Map<string, Schema>([
  ['project', ProjectFront], ['person', PersonFront], ['organization', OrganizationFront], ['research', ResearchFront],
  ['daily', DailyFront],
]);
const usage = 'usage: cvault check --dir <plugin folder> [--json]';

// One line, so each finding stays one line of the text output.
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim();
const at = (path: PropertyKey[]) => path.map(String).join('.');

function validate(rules: VaultRules, vault: string, path: string): Finding[] {
  const findings: Finding[] = [];
  const add = (kind: Finding['kind'], line: number, message: string) =>
    findings.push({ kind, note: path, line, message: oneLine(message) });
  let text;
  try {
    ({ text } = read(vault, path));
  } catch (error) {
    // A note that changed while it was read, or a file system error, is no finding: the run fails.
    if (error instanceof ConflictError || (error as NodeJS.ErrnoException).code !== undefined) throw error;
    add('parse', 1, (error as Error).message);
    return findings;
  }
  const note = parse(text);
  const front = note.front;
  if (front !== undefined && 'error' in front) add('parse', 1, `front matter: ${front.error}`);
  const inScope = checked.has(path.split('/')[0] ?? '');
  const schema = inScope ? fronts.get(noteKind(path)) ?? DailyFront : undefined;
  if (front !== undefined && 'data' in front && schema !== undefined) {
    for (const issue of schema.safeParse(front.data).error?.issues ?? []) {
      // The line of the key, else the opening ---.
      const key = String(issue.path[0] ?? '');
      const line = front.lines.findIndex((l) => key !== '' && l.startsWith(`${key}:`)) + 1 || 1;
      add('schema', line, issueText('front matter', issue));
    }
  }
  for (const { kind, line, record, error } of records(rules, note, path)) {
    if (error !== undefined) {
      add('parse', line, error);
      continue;
    }
    if (!inScope) continue;
    for (const issue of LineRecord.safeParse(record).error?.issues ?? []) {
      // A line without a source is the user's, not a broken one (templates/core.md).
      if (record.source === undefined && at(issue.path) === 'source') continue;
      add('schema', line, issueText(kind, issue));
    }
  }
  return findings;
}

// A control character in a name would split its line.
const printable = (text: string) => text.replace(/[\0-\x1f\x7f]/g, '?');

export function checkCommand(args: string[]): number {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { dir: { type: 'string' }, json: { type: 'boolean' } } }));
  } catch {
    values = undefined;
  }
  if (values?.dir === undefined) {
    console.error(usage);
    return 2;
  }
  let out: string[];
  let found: boolean;
  try {
    const config = loadConfig();
    if (config === null) throw new Error(`no config at ${configFile()}; run: cvault init --vault <path>`);
    const { vault } = config;
    if (!existsSync(vault)) throw new Error(`the vault folder ${vault} is missing`);
    const schema = loadSchema(vault);
    const findings = notePaths(vault).filter((path) => path !== 'goals.md' && path !== 'rules.md').flatMap((path) => validate(schema, vault, path));
    // Sorted by note in code unit order, then by line; a stable sort keeps the order of one line's findings.
    findings.sort((a, b) => (a.note < b.note ? -1 : a.note > b.note ? 1 : a.line - b.line));
    // Every check, whatever the cadence: an on-demand report lists what the daily run counted on any day.
    const report = health(vault, join(values.dir, 'templates'), {
      all: true, noPersonal: keepsNoPersonalData(schema, config.profile ?? 'personal'), profile: config.profile,
    });
    const dirty = uncommitted(vault);
    found = findings.length > 0 || report.findings.length > 0;
    const dirtyLines = !dirty.ok
      ? [`Uncommitted: not checked: ${printable(dirty.reason)}`]
      : dirty.paths.length > 0
        ? [`Uncommitted: ${dirty.paths.length} (${dirty.paths.map(printable).join(', ')})`]
        : [];
    out = values.json ? [JSON.stringify({ validate: findings, health: report, uncommitted: dirty }, null, 2)] : [
      ...findings.map((f) => `${f.note}:${f.line} ${f.kind} ${f.message}`),
      ...report.findings.map((f) => printable(`${f.path} ${f.check}${f.detail ? ` ${f.detail}` : ''}`)),
      ...(report.unreadable.length || report.notChecked.length ? [`Not checked: ${[...report.unreadable, ...report.notChecked].join('; ')}`] : []),
      summary(report),
      ...dirtyLines,
    ];
  } catch (error) {
    console.error(`cvault check: ${(error as Error).message}`);
    return 2;
  }
  for (const line of out) console.log(line);
  return found ? 1 : 0;
}

// `sb validate [<folder>] [--json]`: reads every note of a vault through packages/core and reports what the core cannot
// read (parse) and what packages/schema rejects (schema) in the notes of projects/, people/, orgs/, research/ and daily/.
// goals.md and rules.md are not checked. It writes nothing. Exit 1 with findings, 0 without, 2 on an error.
import { resolve } from 'node:path';
import { ConflictError, noteKind, notePaths, parse, read, records } from '@second-brain/core';
import { DailyFront, LineRecord, OrganizationFront, PersonFront, ProjectFront, ResearchFront } from '@second-brain/schema';
import { configuredVault, issueText } from './config.ts';

type Finding = { kind: 'parse' | 'schema'; note: string; line: number; message: string };

type Schema = { safeParse(data: unknown): { error?: { issues: { path: PropertyKey[]; message: string }[] } } };

// The folders whose notes packages/schema checks, and the front matter schema of each note kind there. Another note
// there, such as a design note in a project folder, takes the front matter all notes share, that of a daily note.
const checked = new Set(['projects', 'people', 'orgs', 'research', 'daily']);
const fronts = new Map<string, Schema>([
  ['project', ProjectFront], ['person', PersonFront], ['organization', OrganizationFront], ['research', ResearchFront],
  ['daily', DailyFront],
]);
const usage = 'usage: sb validate [<folder>] [--json]';

// One line, so each finding stays one line of the text output.
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim();
const at = (path: PropertyKey[]) => path.map(String).join('.');

function check(vault: string, path: string): Finding[] {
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
  const inScope = checked.has(path.split('/')[0]);
  const schema = inScope ? fronts.get(noteKind(path)) ?? DailyFront : undefined;
  if (front !== undefined && 'data' in front && schema !== undefined) {
    for (const issue of schema.safeParse(front.data).error?.issues ?? []) {
      // The line of the key, else the opening ---.
      const key = String(issue.path[0] ?? '');
      const line = front.lines.findIndex((l) => key !== '' && l.startsWith(`${key}:`)) + 1 || 1;
      add('schema', line, issueText('front matter', issue));
    }
  }
  for (const { kind, line, record, error } of records(note, path)) {
    if (error !== undefined) {
      add('parse', line, error);
      continue;
    }
    if (!inScope) continue;
    for (const issue of LineRecord.safeParse(record).error?.issues ?? []) {
      // A line without a source is the user's, not a broken one (data-model.md §2).
      if (record.source === undefined && at(issue.path) === 'source') continue;
      add('schema', line, issueText(kind, issue));
    }
  }
  return findings;
}

export function validate(args: string[]): number {
  const json = args.includes('--json');
  const rest = args.filter((arg) => arg !== '--json');
  if (rest.length > 1 || rest.some((arg) => arg.startsWith('-'))) {
    console.error(usage);
    return 2;
  }
  let findings: Finding[];
  try {
    const vault = resolve(rest[0] ?? configuredVault());
    findings = notePaths(vault).filter((path) => path !== 'goals.md' && path !== 'rules.md')
      .flatMap((path) => check(vault, path));
  } catch (error) {
    console.error(`sb validate: ${(error as Error).message}`);
    return 2;
  }
  // Sorted by note in code unit order, then by line; a stable sort keeps the order of one line's findings.
  findings.sort((a, b) => (a.note < b.note ? -1 : a.note > b.note ? 1 : a.line - b.line));
  if (json) console.log(JSON.stringify(findings, null, 2));
  else for (const f of findings) console.log(`${f.note}:${f.line} ${f.kind} ${f.message}`);
  return findings.length > 0 ? 1 : 0;
}

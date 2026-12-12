// `sb validate [<folder>] [--json]`: reads every note of a vault through packages/core and reports what the core cannot
// read (parse) and what packages/schema rejects (schema) in the notes of projects/, people/, orgs/, research/ and daily/.
// goals.md and rules.md are not checked. It writes nothing. Exit 1 with findings, 0 without, 2 on an error.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { ConflictError, noteKind, notePaths, parse, read, records } from '@second-brain/core';
import { Config, DailyFront, LineRecord, OrganizationFront, PersonFront, ProjectFront, ResearchFront } from '@second-brain/schema';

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
function issueText(what: string, issue: { path: PropertyKey[]; message: string }) {
  const where = [what, at(issue.path)].filter(Boolean).join(' ');
  return where === '' ? issue.message : `${where}: ${issue.message}`;
}

// The vault that $SECOND_BRAIN_HOME/config.json names.
// It refuses what scripts/vault.mjs refuses: a relative config folder, and the home folder or one above it as the vault.
function configuredVault() {
  const home = process.env.SECOND_BRAIN_HOME || join(homedir(), '.config', 'second-brain');
  if (!isAbsolute(home)) throw new Error(`SECOND_BRAIN_HOME must be an absolute path: ${home}`);
  const file = join(home, 'config.json');
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
  const config = Config.safeParse(data);
  if (!config.success) throw new Error(`${file}: ${issueText('', config.error.issues[0])}`);
  const raw = config.data.vault;
  const vault = resolve(raw === '~' || raw.startsWith('~/') ? join(homedir(), raw.slice(1)) : raw);
  const up = relative(vault, homedir());
  if (!up.startsWith('..') && !isAbsolute(up)) {
    throw new Error(`${file}: the vault must be a folder of its own, not your home folder or one above it: ${raw}`);
  }
  return vault;
}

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

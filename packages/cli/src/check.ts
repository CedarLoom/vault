// `sb check --dir <plugin folder> [--json]`: checks the configured vault by the templates and tools.json of the plugin
// folder and changes nothing. It prints, one line each: what the core cannot read (parse) and what packages/schema
// rejects (schema) in the notes of projects/, people/, orgs/, research/ and daily/, as `<note>:<line> <kind> <message>`
// (goals.md and rules.md are not checked); each finding of the health check (packages/core health.ts) as `<path> <check>
// <detail>`; `Not checked: <reasons>` when the check left something out; the check's summary; each optional tool of
// tools.json, present or missing, as information only; and `Scheduler: ` with the crontab line that runs the daily
// command, or `Scheduler: not available: <why>` for a folder a crontab line cannot hold. On macOS, a vault under
// ~/Desktop or ~/Documents gets the privacy warning on stderr before the Scheduler line, and as scheduler.warning in
// `--json`, which prints one object: { validate, health, tools, scheduler }. Exit 1 with a validate or health
// finding, 0 without, 2 on a bad call or an error.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { brain, check as health, ConflictError, noteKind, notePaths, parse, privacyWarning, read, readManifest, records, summary, tools } from '@second-brain/core';
import { DailyFront, LineRecord, OrganizationFront, PersonFront, ProjectFront, ResearchFront } from '@second-brain/schema';
import { configFile, configHome, issueText, loadConfig } from './config.ts';

type Finding = { kind: 'parse' | 'schema'; note: string; line: number; message: string };

type Schema = { safeParse(data: unknown): { error?: { issues: { path: PropertyKey[]; message: string }[] } } };

// The folders whose notes packages/schema checks, and the front matter schema of each note kind there. Another note
// there, such as a design note in a project folder, takes the front matter all notes share, that of a daily note.
const checked = new Set(['projects', 'people', 'orgs', 'research', 'daily']);
const fronts = new Map<string, Schema>([
  ['project', ProjectFront], ['person', PersonFront], ['organization', OrganizationFront], ['research', ResearchFront],
  ['daily', DailyFront],
]);
const usage = 'usage: sb check --dir <plugin folder> [--json]';

// One line, so each finding stays one line of the text output.
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim();
const at = (path: PropertyKey[]) => path.map(String).join('.');

function validate(vault: string, path: string): Finding[] {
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
  for (const { kind, line, record, error } of records(brain, note, path)) {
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

// A folder as a double-quoted shell word. A `%` would end the command in a crontab line and a line break the line.
function quoted(folder: string) {
  if (/[%\r\n]/.test(folder)) throw new Error(`a crontab line cannot hold this folder: ${JSON.stringify(folder)}`);
  const below = relative(homedir(), folder);
  const escaped = (text: string) => text.replace(/[\\"$`]/g, '\\$&');
  const home = below !== '' && !below.startsWith('..') && !isAbsolute(below);
  return home ? `"$HOME/${escaped(below)}"` : `"${escaped(folder)}"`;
}

// The crontab line that runs the daily command headless at 7:00 in the vault, with the config folder as
// SECOND_BRAIN_HOME and as an added folder, as cron passes no SECOND_BRAIN_HOME, and `Bash(sb *)` as the only shell
// commands it allows. A vault or config folder below the home folder is written as `$HOME/...`.
function scheduler(vault: string) {
  const config = quoted(configHome());
  return `0 7 * * * cd ${quoted(vault)} && PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" ` +
    `SECOND_BRAIN_HOME=${config} claude -p "/second-brain:daily" --permission-mode acceptEdits --add-dir ${config} ` +
    '--allowedTools "Bash(sb *)" Read >> /tmp/second-brain-daily.log 2>&1';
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
  let warning: string | undefined;
  try {
    const config = loadConfig();
    if (config === null) throw new Error(`no config at ${configFile()}; run: sb init --vault <path>`);
    const { vault } = config;
    if (!existsSync(vault)) throw new Error(`the vault folder ${vault} is missing`);
    const findings = notePaths(vault).filter((path) => path !== 'goals.md' && path !== 'rules.md').flatMap((path) => validate(vault, path));
    // Sorted by note in code unit order, then by line; a stable sort keeps the order of one line's findings.
    findings.sort((a, b) => (a.note < b.note ? -1 : a.note > b.note ? 1 : a.line - b.line));
    // Every check, whatever the cadence: an on-demand report lists what the daily run counted on any day.
    const report = health(vault, config, join(values.dir, 'templates'), { all: true });
    const optional = tools(readManifest(values.dir));
    let line: string | null = null;
    let error: string | undefined;
    try {
      line = scheduler(vault);
    } catch (cause) {
      error = (cause as Error).message;
    }
    warning = privacyWarning(vault);
    found = findings.length > 0 || report.findings.length > 0;
    const plan = line === null ? { line, error } : { line };
    out = values.json ? [JSON.stringify({ validate: findings, health: report, tools: optional, scheduler: warning ? { ...plan, warning } : plan }, null, 2)] : [
      ...findings.map((f) => `${f.note}:${f.line} ${f.kind} ${f.message}`),
      ...report.findings.map((f) => printable(`${f.path} ${f.check}${f.detail ? ` ${f.detail}` : ''}`)),
      ...(report.unreadable.length || report.notChecked.length ? [`Not checked: ${[...report.unreadable, ...report.notChecked].join('; ')}`] : []),
      summary(report),
      ...optional.map((t) => `Optional tool: ${t.name} ${t.present ? 'present' : `missing, install: ${t.install}`}`),
      `Scheduler: ${line ?? `not available: ${error}`}`,
    ];
  } catch (error) {
    console.error(`sb check: ${(error as Error).message}`);
    return 2;
  }
  // The last line is the Scheduler line, or the whole JSON object.
  for (const line of out.slice(0, -1)) console.log(line);
  if (warning && !values.json) console.error(warning);
  console.log(out.at(-1));
  return found ? 1 : 0;
}

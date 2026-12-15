// `sb import track-record [--home <dir>] [--dry-run]`: imports a track-record folder into the vault through
// packages/core, by docs/architecture/migration-plan.md §3 M2 to M5. It only reads the track-record folder; each part
// of it is optional.
// - wins/*.md: each win as an achievement line under `## Wins` of the daily note of its date. A win whose date and title
//   an achievement line of the vault already holds stays out.
// - criteria.md: the review criteria into `## Review criteria` of goals.md. When that section already holds lines, such
//   as the employer skill wrote, nothing is merged: each item is listed as in the vault, in conflict or not imported.
// - digests/, case/ and brag/: each Markdown file as a derived note in career/digests/, career/cases/ and career/brag/
//   with `derived_from: track-record import`; mode 0600 and no commit for a case prep file and for a file group and
//   others cannot both read.
// - no-review-nudge: `reminders.review` false in config.json, after a copy of it to config.json.m5.bak.
// A second run imports nothing. With --dry-run it prints what it would write and writes nothing; it checks the lines
// and the notes, not write access such as the vault lock, the audit log or a read-only note. Exit 1 when an item was
// not imported, 0 when each is imported or in the vault, 2 on an error. An error that is not the item's own, such as a
// held lock, a broken note or a line written without its commit, ends the run: the items before it stay as reported.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  type AchievementInput, addAchievement, addDerived, ConflictError, notePaths, outsideFields, parse, read, records,
  type ReviewCriteria, RuleError, setReviewCriteria, ShapeError,
} from '@second-brain/core';
import { configHome, configuredVault, updateConfig } from './config.ts';

const usage = 'usage: sb import track-record [--home <dir>] [--dry-run]';
// The writer the commits, audit lines and events name, so the import's commits can be found and reverted.
const client = 'track-record-import';

// An entry of a month file: `### YYYY-MM-DD Title`, then one `Key: value` line per field. `at` is its file and line;
// `problem` says why it cannot be imported.
type Entry = { at: string; date?: string; title?: string; values: Map<string, string>; problem?: string };

const entryHeading = /^### (\d{4}-\d{2}-\d{2}) (\S.*?)\s*$/;
const keyValue = /^([A-Za-z][A-Za-z ]*?):[ \t]*(.*?)\s*$/;
// The keys a win line takes, by data-model.md §2: Type→type, Kind→kind, Result→effect, My part→part, Seen by→seen,
// Criteria→criterion, Source→(source: …). Said, Asked and Answer belong to praise and ask lines, which the core does not
// write yet.
const known = new Set(['Type', 'Kind', 'Result', 'My part', 'Seen by', 'Criteria', 'Source']);

function entries(file: string, text: string) {
  const found: Entry[] = [];
  let current: Entry | undefined;
  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((line, i) => {
    const at = `wins/${file}:${i + 1}`;
    const head = entryHeading.exec(line);
    if (head) {
      current = { at, date: head[1], title: head[2], values: new Map() };
      found.push(current);
    } else if (line.startsWith('#')) {
      // A month file's own `#` or `##` title before its first entry.
      if (current === undefined && /^#{1,2} /.test(line)) return;
      current = { at, values: new Map(), problem: 'a heading that is no "### YYYY-MM-DD Title" entry' };
      found.push(current);
    } else if (line.trim() !== '') {
      if (current === undefined) {
        current = { at, values: new Map(), problem: 'text outside an entry' };
        found.push(current);
        return;
      }
      const field = keyValue.exec(line);
      if (!field) current.problem ??= `line ${i + 1} is no "Key: value" line`;
      else if (current.values.has(field[1])) current.problem ??= `${field[1]} appears twice`;
      else if (field[2] !== '') current.values.set(field[1], field[2]);
    }
  });
  return found;
}

// The achievement of an entry, or why it cannot be one.
function achievement(file: string, { date, title, values, problem }: Entry): AchievementInput | string {
  if (problem !== undefined) return problem;
  const type = values.get('Type') ?? 'win';
  if (type !== 'win') return `Type ${type}: the import writes win lines only`;
  const other = [...values.keys()].filter((key) => !known.has(key));
  if (other.length > 0) return `the import cannot write ${other.join(', ')}`;
  const kind = values.get('Kind');
  if (kind === undefined) return 'no Kind';
  const list = (key: string) => values.get(key)?.split(',').map((one) => one.trim()).filter(Boolean);
  // A Source URL stays first, as data-model.md §2 requires; the month file follows as provenance (migration-plan.md M2).
  const given = values.get('Source');
  const provenance = `track-record import wins/${file}`;
  return {
    date: date!, text: title!, kind, effect: values.get('Result'), part: values.get('My part'), seen: list('Seen by'),
    criteria: list('Criteria'),
    source: given !== undefined && /^https?:\/\/\S+$/.test(given) ? `${given}, ${provenance}` : provenance,
  };
}

// A win's date and title, the title outside its fields, with runs of blanks as one and in lower case.
const winKey = (date: string, title: string) => `${date} ${outsideFields(title).replace(/\s+/g, ' ').trim().toLowerCase()}`;

// Where each achievement line of the vault stands, by its date and title.
function vaultWins(vault: string) {
  const wins = new Map<string, string>();
  for (const path of notePaths(vault)) {
    for (const { kind, line, record } of records(parse(read(vault, path).text), path)) {
      if (kind !== 'achievement' || record.date === undefined || record.text === undefined) continue;
      const key = winKey(record.date, record.text);
      if (!wins.has(key)) wins.set(key, `${path}:${line}`);
    }
  }
  return wins;
}

function options(args: string[]) {
  const [what, ...rest] = args;
  if (what !== 'track-record') return undefined;
  let home: string | undefined;
  let dryRun = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--dry-run' && !dryRun) dryRun = true;
    else if (rest[i] === '--home' && home === undefined && rest[i + 1] !== undefined) home = rest[++i];
    else return undefined;
  }
  return { home: resolve(home ?? (process.env.TRACK_RECORD_HOME || join(homedir(), 'track-record'))), dryRun };
}

// The review criteria of a criteria.md in the format of track-record's criteria template: `# Review criteria`, then
// `## Levels` (`Current: …`, `Target: …`), `## Scale` (steps split by commas), `## Review dates`
// (`- YYYY-MM-DD: label`), `## Criteria` (`### <name>`, `- Current level: …`, `- Target level: …`,
// `Source section: …`), `## Sources` (`- <title>: <where>`) and `## Last checked` (`YYYY-MM-DD`), which each source
// takes as its read date. Or why it cannot be imported.
function reviewCriteria(text: string): ReviewCriteria | string {
  const known = ['Levels', 'Scale', 'Review dates', 'Criteria', 'Sources', 'Last checked'];
  const found: ReviewCriteria = { levels: {}, scale: [], reviewDates: [], criteria: [], sources: [] };
  const seen = new Set<string>();
  let section: string | undefined;
  let checked: string | undefined;
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    const at = `line ${i + 1}`;
    if (line === '') continue;
    const head = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
    if (head?.[1] === '#' && section === undefined && seen.size === 0) continue;
    if (head?.[1] === '##') {
      if (!known.includes(head[2]) || seen.has(head[2])) return `${at}: the section "${head[2]}" is not one of ${known.join(', ')}, once each`;
      section = head[2];
      seen.add(section);
      continue;
    }
    const criterion = found.criteria.at(-1);
    if (head?.[1] === '###' && section === 'Criteria') {
      found.criteria.push({ name: head[2] });
      continue;
    }
    if (head) return `${at}: the heading "${line}" has no place in criteria.md`;
    let match;
    if (section === 'Levels' && (match = /^(Current|Target):\s*(.*)$/.exec(line))) {
      if (match[2] !== '') found.levels[match[1] === 'Current' ? 'current' : 'target'] = match[2];
    } else if (section === 'Scale') {
      found.scale.push(...line.replace(/^[-*] /, '').split(',').map((step) => step.trim()).filter(Boolean));
    } else if (section === 'Review dates' && (match = /^(?:[-*] )?(\d{4}-\d\d-\d\d)(?::\s*(.*))?$/.exec(line))) {
      found.reviewDates.push({ date: match[1], ...(match[2] && { text: match[2] }) });
    } else if (section === 'Criteria' && criterion && (match = /^[-*] (Current|Target) level:\s*(.*)$/.exec(line))) {
      if (match[2] !== '') criterion[match[1] === 'Current' ? 'current' : 'target'] = match[2];
    } else if (section === 'Criteria' && criterion && (match = /^Source section:\s*(.*)$/.exec(line))) {
      if (match[1] !== '') criterion.source = match[1];
    } else if (section === 'Sources' && (match = /^[-*] (.+)$/.exec(line))) {
      found.sources.push(match[1]);
    } else if (section === 'Last checked' && checked === undefined && /^\d{4}-\d\d-\d\d$/.test(line)) {
      checked = line;
    } else {
      return `${at} is no line of ${section === undefined ? 'a section' : `## ${section}`}`;
    }
  }
  if (checked !== undefined) found.sources = found.sources.map((source) => `${source}, read ${checked}`);
  return found;
}

// The bytes of a file, such as one of the track-record folder, as text, and its mode: a regular file only, read from
// one open file that follows no symbolic link, and valid UTF-8 only. Or why it cannot be read.
const utf8 = new TextDecoder('utf-8', { fatal: true });
export function source(file: string): { text: string; mode: number } | string {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ELOOP' ? 'a symbolic link, not a file' : (error as Error).message;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return 'not a regular file';
    try {
      return { text: utf8.decode(readFileSync(fd)), mode: stat.mode & 0o777 };
    } catch {
      return 'not valid UTF-8';
    }
  } finally {
    closeSync(fd);
  }
}

// The folders of derived documents in the track-record folder and where their notes go.
const derived = [['digests', 'career/digests'], ['case', 'career/cases'], ['brag', 'career/brag']] as const;

// The names in a folder of the track-record folder, sorted, or none when the folder is missing.
function listed(folder: string) {
  try {
    return readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

// The errors of an item's own, which write nothing; any other error ends the run.
const own = (error: unknown) => error instanceof ShapeError || error instanceof RuleError || error instanceof ConflictError;

export async function importCommand(args: string[]): Promise<number> {
  const given = options(args);
  if (given === undefined) {
    console.error(usage);
    return 2;
  }
  const { home, dryRun } = given;
  const counts = { done: 0, held: 0, refused: 0 };
  const refuse = (at: string, why: string) => {
    counts.refused++;
    console.log(`${at} not imported: ${why}`);
  };
  try {
    const config = configHome();
    const vault = configuredVault();
    if (!statSync(home).isDirectory()) throw new Error(`${home} is not a folder`);
    const folder = join(home, 'wins');
    const files = listed(folder).filter((entry) => entry.name.endsWith('.md')).map((entry) => entry.name);
    const wins = files.length > 0 ? vaultWins(vault) : new Map<string, string>();
    for (const file of files) {
      const loaded = source(join(folder, file));
      if (typeof loaded === 'string') {
        refuse(`wins/${file}`, loaded);
        continue;
      }
      for (const entry of entries(file, loaded.text)) {
        const input = achievement(file, entry);
        if (typeof input === 'string') {
          refuse(entry.at, input);
          continue;
        }
        const key = winKey(input.date, input.text);
        const held = wins.get(key);
        if (held !== undefined) {
          counts.held++;
          console.log(`${entry.at} in the vault at ${held}`);
          continue;
        }
        const note = `daily/${input.date}.md`;
        let snapshot;
        try {
          snapshot = read(vault, note);
        } catch (error) {
          refuse(entry.at, (error as NodeJS.ErrnoException).code === 'ENOENT' ? `the vault has no note ${note}` : (error as Error).message);
          continue;
        }
        let result;
        try {
          result = await addAchievement(config, snapshot, input, { client, dryRun });
        } catch (error) {
          if (!own(error)) throw error;
          refuse(entry.at, (error as Error).message);
          continue;
        }
        // A later entry of the same date and title stays out, also in a dry run.
        if (result.skipped) {
          counts.held++;
          console.log(`${entry.at} in the vault at ${note}:${result.line}`);
          wins.set(key, `${note}:${result.line}`);
        } else if (result.dryRun) {
          counts.done++;
          console.log(`${entry.at} would import into ${note}: ${result.text}`);
          wins.set(key, `${entry.at} of this import`);
        } else {
          counts.done++;
          console.log(`${entry.at} imported into ${note}:${result.line} ^${result.id}`);
          wins.set(key, `${note}:${result.line}`);
        }
      }
    }

    if (lstatSync(join(home, 'criteria.md'), { throwIfNoEntry: false })) {
      const criteria = source(join(home, 'criteria.md'));
      const parsed = typeof criteria === 'string' ? criteria : reviewCriteria(criteria.text);
      let snapshot;
      try {
        snapshot = typeof parsed === 'string' ? undefined : read(vault, 'goals.md');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (typeof parsed === 'string') refuse('criteria.md', parsed);
      else if (snapshot === undefined) refuse('criteria.md', 'the vault has no note goals.md');
      else {
        let result;
        try {
          result = await setReviewCriteria(config, snapshot, parsed, { client, dryRun });
        } catch (error) {
          if (!own(error)) throw error;
          refuse('criteria.md', (error as Error).message);
        }
        for (const { label, state, line } of result?.items ?? []) {
          const at = `criteria.md ${label}`;
          if (state === 'same') {
            counts.held++;
            console.log(`${at} in the vault at goals.md:${line}`);
          } else if (state === 'conflict') refuse(at, `conflicts with goals.md:${line}`);
          else if (state === 'absent') refuse(at, 'goals.md already holds review criteria');
          else {
            counts.done++;
            console.log(`${at} ${dryRun ? 'would import' : 'imported'} into goals.md:${line}`);
          }
        }
      }
    }

    for (const [from, to] of derived) {
      for (const entry of listed(join(home, from)).filter((one) => one.name.endsWith('.md'))) {
        const at = `${from}/${entry.name}`;
        const file = source(join(home, from, entry.name));
        if (typeof file === 'string') {
          refuse(at, file);
          continue;
        }
        // Private: a case prep file, "the user's private prep" of track-record, and a file group and others cannot both
        // read, so an import never widens who may read it.
        const secret = (from === 'case' && entry.name.endsWith('-prep.md')) || (file.mode & 0o044) !== 0o044;
        const path = `${to}/${entry.name}`;
        let result;
        try {
          result = await addDerived(config, vault, { path, body: file.text, derivedFrom: 'track-record import', private: secret }, { client, dryRun });
        } catch (error) {
          if (!own(error)) throw error;
          refuse(at, (error as Error).message);
          continue;
        }
        if (result.skipped) {
          counts.held++;
          console.log(`${at} in the vault at ${path}`);
        } else {
          counts.done++;
          console.log(`${at} ${dryRun ? 'would import' : 'imported'} into ${path}${secret ? ' (mode 0600)' : ''}`);
        }
      }
    }

    const nudge = lstatSync(join(home, 'no-review-nudge'), { throwIfNoEntry: false });
    if (nudge && !nudge.isFile()) refuse('no-review-nudge', 'not a regular file');
    else if (nudge) {
      const data = JSON.parse(readFileSync(join(config, 'config.json'), 'utf8'));
      if (data.reminders?.review === false) {
        counts.held++;
        console.log('no-review-nudge in the config at reminders.review');
      } else if (data.reminders !== undefined && (data.reminders === null || typeof data.reminders !== 'object' || Array.isArray(data.reminders))) {
        refuse('no-review-nudge', 'reminders in config.json is not an object');
      } else if (lstatSync(join(config, 'config.json.m5.bak'), { throwIfNoEntry: false })) {
        refuse('no-review-nudge', `${join(config, 'config.json.m5.bak')} exists: move it away first`);
      } else {
        if (!dryRun) {
          updateConfig((stored) => {
            stored.reminders = { ...(stored.reminders as object | undefined), review: false };
          }, 'config.json.m5.bak');
        }
        counts.done++;
        console.log(`no-review-nudge ${dryRun ? 'would set' : 'set'} reminders.review to false in config.json`);
      }
    }
  } catch (error) {
    console.error(`sb import track-record: ${(error as Error).message}`);
    return 2;
  }
  console.log(`${dryRun ? 'would import' : 'imported'} ${counts.done}, in the vault ${counts.held}, not imported ${counts.refused}`);
  return counts.refused > 0 ? 1 : 0;
}

// `sb import track-record [--home <dir>] [--dry-run]`: writes each win of a track-record folder, wins/*.md, as an
// achievement line under `## Wins` of the daily note of its date, through packages/core. It only reads the track-record
// folder. A win whose date and title an achievement line of the vault already holds stays out, so a second run imports
// nothing. With --dry-run it prints the lines it would write and writes nothing; it checks the lines and the notes, not
// write access such as the vault lock, the audit log or a read-only note. Exit 1 when an entry was not imported,
// 0 when each is imported or in the vault, 2 on an error. An error that is not the entry's own, such as a held lock, a
// broken daily note or a line written without its commit, ends the run: the entries before it stay as reported.
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  type AchievementInput, addAchievement, ConflictError, notePaths, outsideFields, parse, read, records, RuleError, ShapeError,
} from '@second-brain/core';
import { configHome, configuredVault } from './config.ts';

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

export async function importCommand(args: string[]): Promise<number> {
  const given = options(args);
  if (given === undefined) {
    console.error(usage);
    return 2;
  }
  const { home, dryRun } = given;
  const counts = { done: 0, held: 0, refused: 0 };
  try {
    const config = configHome();
    const vault = configuredVault();
    const folder = join(home, 'wins');
    const files = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name).sort();
    const wins = vaultWins(vault);
    for (const file of files) {
      for (const entry of entries(file, readFileSync(join(folder, file), 'utf8'))) {
        const refuse = (why: string) => {
          counts.refused++;
          console.log(`${entry.at} not imported: ${why}`);
        };
        const input = achievement(file, entry);
        if (typeof input === 'string') {
          refuse(input);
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
          refuse((error as NodeJS.ErrnoException).code === 'ENOENT' ? `the vault has no note ${note}` : (error as Error).message);
          continue;
        }
        let result;
        try {
          result = await addAchievement(config, snapshot, input, { client, dryRun });
        } catch (error) {
          // The entry's own refusals, which write no line; any other error ends the run.
          if (!(error instanceof ShapeError || error instanceof RuleError || error instanceof ConflictError)) throw error;
          refuse((error as Error).message);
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
  } catch (error) {
    console.error(`sb import track-record: ${(error as Error).message}`);
    return 2;
  }
  console.log(`${dryRun ? 'would import' : 'imported'} ${counts.done}, in the vault ${counts.held}, not imported ${counts.refused}`);
  return counts.refused > 0 ? 1 : 0;
}

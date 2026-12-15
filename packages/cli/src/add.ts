// `sb <kind> add --note <path> ... [--json]`: adds one line record to a note of the configured vault through the record
// operations of packages/core, which screen, check and write it. `--note` is the note's path in the vault; the note
// must exist. It prints `added <note>:<line> ^<id>`, or `in the vault at <note>:<line>` for a line whose twin the note
// holds; with --json the core's result as JSON: `id`, `note`, `line` and `text`, plus `skipped` for a twin. An option
// other than --seen and --criterion is given once. Exit 0 when the line was written or its twin is in the note, 1 when
// the core refuses it by its shape or a rule, 2 on a bad call or another error. After an error such as a failed commit
// the line can stand in the note: a second run finds it as the twin. `sb task tick` is tick.ts's, `sb decision supersede`
// supersede.ts's. `sb derived add` below writes a derived note.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  addAchievement, addCommitment, addDecision, addDerived, addLog, addMeeting, addTask, ConflictError, type Options, read,
  type Result, RuleError, ShapeError, type Snapshot,
} from '@second-brain/core';
import { joinDashValues } from './args.ts';
import { configHome, configuredVault } from './config.ts';
import { supersedeCommand } from './supersede.ts';
import { tickCommand } from './tick.ts';

// The writer the commits and events name.
const client = 'sb';

type Values = Record<string, string | string[] | boolean | undefined>;
// A command group: its options besides --note and --json, the required ones, and the core operation it calls.
type Group = {
  options: Record<string, { multiple?: true }>;
  required: string[];
  add: (home: string, snapshot: Snapshot, values: Values, options: Options) => Promise<Result>;
};

// Each option is a string the core checks. Strings and lists are passed as given; the cast only names the input type.
const groups: Record<string, Group> = {
  task: {
    options: { text: {}, source: {}, due: {}, created: {}, ref: {}, reopens: {} },
    required: ['text', 'source'],
    add: (home, snapshot, v, o) => addTask(home, snapshot, v as Parameters<typeof addTask>[2], o),
  },
  commitment: {
    options: { text: {}, source: {}, owe: {}, wait: {}, due: {}, project: {} },
    required: ['text', 'source'],
    add: (home, snapshot, v, o) => addCommitment(home, snapshot, v as Parameters<typeof addCommitment>[2], o),
  },
  decision: {
    options: { date: {}, text: {}, source: {}, ref: {} },
    required: ['date', 'text', 'source'],
    add: (home, snapshot, v, o) => addDecision(home, snapshot, v as Parameters<typeof addDecision>[2], o),
  },
  log: {
    options: { date: {}, text: {}, source: {}, project: {} },
    required: ['date', 'text', 'source'],
    add: (home, snapshot, v, o) => addLog(home, snapshot, v as Parameters<typeof addLog>[2], o),
  },
  achievement: {
    options: {
      date: {}, text: {}, source: {}, kind: {}, effect: {}, part: {}, seen: { multiple: true },
      criterion: { multiple: true }, goal: {}, project: {},
    },
    required: ['date', 'text', 'source', 'kind'],
    add: (home, snapshot, { criterion, ...v }, o) =>
      addAchievement(home, snapshot, { ...v, criteria: criterion } as Parameters<typeof addAchievement>[2], o),
  },
  meeting: {
    options: { time: {}, title: {} },
    required: ['time', 'title'],
    add: (home, snapshot, v, o) => addMeeting(home, snapshot, v as Parameters<typeof addMeeting>[2], o),
  },
};

function usage(kind: string) {
  const { options, required } = groups[kind];
  const flags = Object.entries(options).map(([name, { multiple }]) => {
    const flag = `--${name} <${name}>${multiple ? '...' : ''}`;
    return required.includes(name) ? flag : `[${flag}]`;
  });
  const tick = kind === 'task' ? '\n       sb task tick <id> [--date <YYYY-MM-DD>] [--yes]' : '';
  const supersede = kind === 'decision' ?
    '\n       sb decision supersede <id> --date <date> --text <text> --source <source> [--ref <ref>] [--yes]' : '';
  return `usage: sb ${kind} add --note <path> ${flags.join(' ')} [--json]${tick}${supersede}`;
}

// The command of a group, as `sb` registers it.
function command(kind: string) {
  return async (args: string[]): Promise<number> => {
    if (kind === 'task' && args[0] === 'tick') return tickCommand(args.slice(1));
    if (kind === 'decision' && args[0] === 'supersede') return supersedeCommand(args.slice(1));
    const group = groups[kind];
    let values;
    try {
      const options = Object.fromEntries(Object.entries(group.options).map(([name, { multiple }]) =>
        [name, { type: 'string' as const, ...(multiple && { multiple }) }]));
      const all = { ...options, note: { type: 'string' as const }, json: { type: 'boolean' as const } };
      const strings = new Set(Object.entries(all).flatMap(([name, { type }]) => (type === 'string' ? [`--${name}`] : [])));
      const parsed = parseArgs({ args: joinDashValues(args.slice(1), strings), options: all, tokens: true });
      // parseArgs keeps the last value of an option given twice: refuse it, so no value is lost.
      const names = parsed.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : []));
      if (names.some((name, i) => names.indexOf(name) !== i && !group.options[name]?.multiple)) throw new Error('repeated option');
      values = parsed.values as Values & { note?: string; json?: boolean };
    } catch {
      console.error(usage(kind));
      return 2;
    }
    if (args[0] !== 'add' || values.note === undefined || group.required.some((name) => values[name] === undefined)) {
      console.error(usage(kind));
      return 2;
    }
    const { note, json, ...input } = values;
    let result;
    try {
      const vault = configuredVault();
      result = await group.add(configHome(), read(vault, note), input, { client });
    } catch (error) {
      console.error(`sb ${kind} add: ${(error as Error).message}`);
      return error instanceof ShapeError || error instanceof RuleError ? 1 : 2;
    }
    if (json) console.log(JSON.stringify(result));
    else if (result.skipped) console.log(`in the vault at ${result.note}:${result.line}`);
    else if (!result.dryRun) console.log(`added ${result.note}:${result.line} ^${result.id}`);
    return 0;
  };
}

// The bytes of the --from file as text, and its mode: a regular file only, read from one open file that follows no
// symbolic link, and valid UTF-8 only. Or why it cannot be read.
const utf8 = new TextDecoder('utf-8', { fatal: true });
function source(file: string): { text: string; mode: number } | string {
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

const derivedUsage = 'usage: sb derived add <path> --from <file> --derived-from <name> [--private] [--json]';

// `sb derived add <path> --from <file> --derived-from <name> [--private] [--json]`: writes the text of a file as a new
// derived note at <path> in the vault, under career/ or views/, through the core's addDerived, which checks the path,
// the name and the text. It prints `added <path>`, or `in the vault at <path>` for a note there with the same text;
// with --json the core's result as JSON: `note`, plus `skipped` for that note. --private, or a file group and others
// cannot both read, gives the note mode 0600 and no commit, so the note never widens who may read the text. Exit 0
// when the note was written or is in the vault, 1 when a rule refuses it or another file is at the path, 2 on a bad
// call, a path, name or text the core refuses, or another error.
async function derived(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        from: { type: 'string' }, 'derived-from': { type: 'string' }, private: { type: 'boolean' }, json: { type: 'boolean' },
      },
      allowPositionals: true,
      tokens: true,
    });
    // parseArgs keeps the last value of an option given twice: refuse it, so no value is lost.
    const names = parsed.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : []));
    if (new Set(names).size !== names.length) throw new Error('repeated option');
  } catch {
    console.error(derivedUsage);
    return 2;
  }
  const { positionals: [verb, path, ...rest], values } = parsed;
  const derivedFrom = values['derived-from'];
  if (verb !== 'add' || path === undefined || rest.length > 0 || values.from === undefined || derivedFrom === undefined) {
    console.error(derivedUsage);
    return 2;
  }
  const file = source(values.from);
  if (typeof file === 'string') {
    console.error(`sb derived add: ${values.from}: ${file}`);
    return 2;
  }
  let result;
  try {
    const input = { path, body: file.text, derivedFrom, private: values.private || (file.mode & 0o044) !== 0o044 };
    result = await addDerived(configHome(), configuredVault(), input, { client });
  } catch (error) {
    console.error(`sb derived add: ${(error as Error).message}`);
    return error instanceof RuleError || error instanceof ConflictError ? 1 : 2;
  }
  if (values.json) console.log(JSON.stringify(result));
  else if (result.skipped) console.log(`in the vault at ${result.note}`);
  else console.log(`added ${result.note}`);
  return 0;
}

// The record command groups and derived, by name.
export const recordCommands = [...Object.keys(groups).map((kind) => [kind, command(kind)] as const), ['derived', derived] as const];

// `cvault add achievement --note <path> ... [--json]`: adds one achievement line to a note of the configured vault through
// addAchievement of packages/core, which screens, checks and writes it. `--note` is the note's path in the vault; the
// note must exist. It prints `added <note>:<line> ^<id>`, or `in the vault at <note>:<line>` for a line whose twin the
// note holds; with --json the core's result as JSON: `id`, `note`, `line` and `text`, plus `skipped` for a twin. An
// option other than --seen and --criterion is given once. Exit 0 when the line was written or its twin is in the note, 1
// when the core refuses it by its shape or a rule, 2 on a bad call or another error. After an error such as a failed
// commit the line can stand in the note: a second run finds it as the twin.
import { parseArgs } from 'node:util';
import { addAchievement, type AchievementInput, read, RuleError, ShapeError } from '@vault/core';
import { joinDashValues } from './args.ts';
import { configHome, configuredVault, writer } from './config.ts';

// The options of an achievement besides --note and --json, each a string the core checks.
const options = {
  date: {}, text: {}, source: {}, kind: {}, effect: {}, part: {}, seen: { multiple: true }, scope: {}, evidence: {},
  criterion: { multiple: true }, goal: {}, project: {},
} as Record<string, { multiple?: true }>;
const required = ['date', 'text', 'source', 'kind'];
const usage = 'usage: cvault add achievement --note <path> --date <date> --text <text> --source <source> --kind <kind> ' +
  '[--effect <effect>] [--part <part>] [--seen <seen>...] [--scope <scope>] [--evidence <evidence>] [--criterion <criterion>...] ' +
  '[--goal <goal id or name>] [--project <project>] [--json]';

async function add(args: string[]): Promise<number> {
  let values;
  try {
    const strings = Object.fromEntries(Object.entries(options).map(([name, { multiple }]) =>
      [name, { type: 'string' as const, ...(multiple && { multiple }) }]));
    const all = { ...strings, note: { type: 'string' as const }, json: { type: 'boolean' as const } };
    const flags = new Set(Object.entries(all).flatMap(([name, { type }]) => (type === 'string' ? [`--${name}`] : [])));
    const parsed = parseArgs({ args: joinDashValues(args.slice(1), flags), options: all, tokens: true });
    // parseArgs keeps the last value of an option given twice: refuse it, so no value is lost.
    const names = parsed.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : []));
    if (names.some((name, i) => names.indexOf(name) !== i && !options[name]?.multiple)) throw new Error('repeated option');
    values = parsed.values as Record<string, string | string[] | boolean | undefined>;
  } catch {
    console.error(usage);
    return 2;
  }
  if (args[0] !== 'achievement' || values.note === undefined || required.some((name) => values[name] === undefined)) {
    console.error(usage);
    return 2;
  }
  const { note, json, criterion, ...input } = values;
  let result;
  try {
    const vault = configuredVault();
    // Strings and lists are passed as given; the cast only names the input type.
    result = await addAchievement(configHome(), read(vault, note as string), { ...input, criteria: criterion } as AchievementInput, writer);
  } catch (error) {
    console.error(`cvault add achievement: ${(error as Error).message}`);
    return error instanceof ShapeError || error instanceof RuleError ? 1 : 2;
  }
  if (json) console.log(JSON.stringify(result));
  else if (result.skipped) console.log(`in the vault at ${result.note}:${result.line}`);
  else if (!result.dryRun) console.log(`added ${result.note}:${result.line} ^${result.id}`);
  return 0;
}

// The commands of this file, by name.
export const addCommands = [['add', add]] as const;

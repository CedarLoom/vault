// `cvault note add <path> --from <file|-> [--json]`: creates one new note in the configured vault through addNote of
// src/core, which checks its kind and front matter, screens it and commits it in one batch named `note`. `<path>` is
// the note's vault-relative `.md` path; `--from` names the file of its text, `-` for stdin, which must be UTF-8. It
// prints `created <path>`; with --json the core's result as JSON: `note`, `kind` and `ids`, the block ids the core gave
// the note's records. Exit 0 when the note was written, 1 when the core refuses its kind, text, an existing note or a
// rule, 2 on a bad call, a path the gateway refuses (outside the vault, through a link or into a refused folder) or
// another error.
// `cvault note append --from <file|-> [--json]`: adds the lines of a JSON plan, { "writes": [{ "note", "heading",
// "lines" }] }, under headings of existing notes through appendLines of src/core, in one commit. It prints `added
// <note>:<line> ^<id>` per record and `changed <note>` per other note it changed, or `no new line: the notes hold every
// line`; with --json the core's result. Exit codes as for `note add`; a plan that is no JSON is a bad call.
// `cvault note rewrite --from <file|-> [--yes] [--json]`: in a team vault on its review branch, rewrites existing notes
// in place by a JSON plan, { "writes": [{ "note", "heading", "lines" } | { "note", "heading", "remove": true, "keptIn" } |
// { "note", "property", "value" }] }, through rewriteNotes of src/core. Without --yes it previews: per write
// `<note> ## <heading>`, with `, kept in <note>` for a removed section, or `<note> <property>`, then each
// line before as `- <line>` and after as `+ <line>`, and writes nothing; with --yes it writes them in one commit, pushed,
// and prints the same. With --json the core's result. Exit codes as for `note add`.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { addNote, appendLines, ConflictError, rewriteNotes, RuleError, ShapeError } from '../core/index.ts';
import { configHome, configuredVault, writer } from './config.ts';

const usage = 'usage: cvault note add <path> --from <file|-> [--json] | cvault note append --from <file|-> [--json] |' +
  ' cvault note rewrite --from <file|-> [--yes] [--json]';

async function note(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { from: { type: 'string' }, json: { type: 'boolean' }, yes: { type: 'boolean' } } });
  } catch {
    parsed = undefined;
  }
  const [verb, path, ...rest] = parsed?.positionals ?? [];
  const from = parsed?.values.from;
  const json = parsed?.values.json;
  const yes = parsed?.values.yes;
  const planned = (verb === 'append' || verb === 'rewrite') && path === undefined;
  if (!((verb === 'add' && path !== undefined && rest.length === 0) || planned) || from === undefined || from === '' || (yes && verb !== 'rewrite')) {
    console.error(usage);
    return 2;
  }
  let text;
  try {
    const bytes = readFileSync(from === '-' ? 0 : from);
    try {
      // Fatal: a replacement character would change the text the screen reads. A byte order mark stays, as given.
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new Error(`${from === '-' ? 'stdin' : from} is not valid UTF-8`);
    }
  } catch (error) {
    console.error(`cvault note ${verb}: ${(error as Error).message}`);
    return 2;
  }
  try {
    if (verb === 'add') {
      const result = await addNote(configHome(), configuredVault(), path as string, text, writer);
      console.log(json ? JSON.stringify(result) : `created ${result.note}`);
      return 0;
    }
    let plan;
    try {
      plan = JSON.parse(text) as unknown;
    } catch {
      console.error(`cvault note ${verb}: ${from === '-' ? 'stdin' : from} is no JSON plan`);
      return 2;
    }
    if (verb === 'rewrite') {
      const result = await rewriteNotes(configHome(), configuredVault(), plan, { ...writer, dryRun: !yes });
      if (json) console.log(JSON.stringify(result));
      else {
        for (const change of result.changes) {
          console.log(`${change.note} ${change.heading !== undefined ? `## ${change.heading}` : change.property}${change.keptIn === undefined ? '' : `, kept in ${change.keptIn}`}`);
          for (const line of change.before) console.log(`- ${line}`);
          for (const line of change.after) console.log(`+ ${line}`);
        }
        if (result.changes.length === 0) console.log('no change: the notes hold every write');
        else if (!yes) console.log('preview: nothing written; run it again with --yes to write it');
      }
      return 0;
    }
    const result = await appendLines(configHome(), configuredVault(), plan, writer);
    if (json) console.log(JSON.stringify(result));
    else {
      for (const entry of result.added) console.log(`added ${entry.note}:${entry.line} ^${entry.id}`);
      for (const note of result.changed.filter((each) => !result.added.some((entry) => entry.note === each))) console.log(`changed ${note}`);
      if (result.changed.length === 0) console.log('no new line: the notes hold every line');
    }
    return 0;
  } catch (error) {
    console.error(`cvault note ${verb}: ${(error as Error).message}`);
    return error instanceof ShapeError || error instanceof RuleError || error instanceof ConflictError ? 1 : 2;
  }
}

// The commands of this file, by name.
export const noteCommands = [['note', note]] as const;

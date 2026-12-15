// `sb section add <note> <heading> [--under <subsection>]`: adds the lines of standard input, one per row, blank rows
// left out, under `## <heading>` of the note, or under its `### <subsection>`, through packages/core: `## Employer rules`
// of rules.md or `## Review criteria` of goals.md, the sections the employer skill notes from company documents. A line
// the section holds is not added again. It prints `added to <note>`, or `<note> holds every line`. Exit 0 on success,
// 1 when the core refuses the note, heading or subsection, gets no line or a rule refuses one, 2 on a bad call or
// another error, such as a line not of the section's form or a note without the section's heading.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { addSection, RuleError, ShapeError } from '@second-brain/core';
import { configHome, configuredVault } from './config.ts';

const usage = 'usage: sb section add <note> <heading> [--under <subsection>] < lines';

async function section(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { under: { type: 'string' } } });
  } catch {
    parsed = undefined;
  }
  const [action, note, heading, ...rest] = parsed?.positionals ?? [];
  if (!parsed || action !== 'add' || note === undefined || heading === undefined || rest.length > 0) {
    console.error(usage);
    return 2;
  }
  const { under } = parsed.values;
  try {
    const lines = readFileSync(0, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '');
    const changed = await addSection(configHome(), configuredVault(), { note, heading, lines, ...(under !== undefined && { under }) }, { client: 'sb' });
    console.log(changed ? `added to ${note}` : `${note} holds every line`);
    return 0;
  } catch (error) {
    console.error(`sb section: ${(error as Error).message}`);
    return error instanceof ShapeError || error instanceof RuleError ? 1 : 2;
  }
}

export const sectionCommands: [string, (args: string[]) => Promise<number>][] = [['section', section]];

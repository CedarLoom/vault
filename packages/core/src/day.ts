// What the daily notes of the 7 days up to a date hold for `sb brief` beyond the index's records: the newest review the
// daily run wrote, the questions of its Health block that no answer line answers yet, and the lines under each meeting
// heading. Reads only, each note as the gateway reads one: a link, a path outside the vault or a note that is no valid
// UTF-8 is not read but listed, so the rest of the brief still prints.
import { read } from './gateway.ts';
import { openQuestions, reviews } from './health.ts';
import { parse } from './note.ts';
import { records, unfenced } from './records.ts';
import { rowsOf } from './sections.ts';

export type Day = {
  // The `###` blocks of the review in daily/<date>.md, its Health block left out: the run's plan of the day.
  review: { note: string; blocks: { title: string; lines: string[] }[] } | null;
  // The questions of that review's Health block with no answer in it or in a later note.
  questions: { id: string; text: string }[];
  // The meetings with lines under their heading, a deeper heading and its lines included, oldest first.
  meetings: { note: string; line: number; title: string; lines: string[] }[];
  // Why each daily note of the 7 days that exists was not read.
  unreadable: string[];
};

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

// The text lines of a section, outside code, without blank ones.
const textLines = (lines: string[]) =>
  unfenced(lines).flatMap((line) => line === undefined || !line.trim() ? [] : [line.replace(/\r?\n$/, '')]);

// The day of `vault` up to the ISO date `date`, from daily/<day>.md of that date and the 6 days before it.
export function day(vault: string, date: string): Day {
  const notes: { note: string; text: string }[] = [];
  const unreadable: string[] = [];
  for (let back = 6; back >= 0; back--) {
    const note = `daily/${new Date(Date.parse(`${date}T00:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10)}.md`;
    try {
      notes.push({ note, text: read(vault, note).text });
    } catch (error) {
      if (code(error) !== 'ENOENT') unreadable.push((error as Error).message);
    }
  }
  // The last review of a note that the daily run wrote: it has blocks beside Health, where an answer writes only one.
  const runs = notes.map((n) => reviews(rowsOf(n.text)).filter((r) => r.blocks.length > 0).at(-1));
  const at = runs.findLastIndex((r) => r !== undefined);
  const run = runs[at];
  const meetings = notes.flatMap(({ note, text }) => {
    const parsed = parse(text);
    const found = new Map(records(parsed, note).filter((item) => item.kind === 'meeting').map((item) => [item.line, item]));
    const out: Day['meetings'] = [];
    let current: Day['meetings'][number] | undefined;
    let line = (parsed.front?.lines.length ?? 0) + parsed.lines.length;
    for (const section of parsed.sections) {
      const item = found.get(++line);
      line += section.lines.length;
      if (item) {
        current = { note, line: item.line, title: `${item.record.time} ${item.record.title}`, lines: textLines(section.lines) };
        out.push(current);
      } else if (current && section.level > 3) current.lines.push(section.heading.replace(/\r?\n$/, ''), ...textLines(section.lines));
      else current = undefined;
    }
    return out.filter((m) => m.lines.length > 0);
  });
  return {
    review: run ? { note: notes[at].note, blocks: run.blocks } : null,
    questions: run ? openQuestions(run.health, notes.slice(at).map((n) => rowsOf(n.text))) : [],
    meetings,
    unreadable,
  };
}

// Second-brain's schema (schema.ts), which every write of the core and every read of its records passes.
import { peopleFolder } from './people.ts';
import type { Schema } from './schema.ts';

// The notes of the daily views: daily/<date>.md.
const daily = { path: /^daily\/(\d{4}-\d{2}-\d{2})\.md$/, date: true, label: 'a daily note, daily/<YYYY-MM-DD>.md' };
const viewLine = /^- (?!\[.\]).*\(source: .+\)$/;

export const brain = {
  // The line records by packages/schema and templates/core.md: the block id prefix of each, the level-2 heading its
  // lines go under and the form of its lines. A meeting is a `### HH:MM title` heading of a daily note under `## Meetings`.
  kinds: {
    task: { prefix: 't', heading: 'Tasks', form: 'checkbox' },
    commitment: { prefix: 'c', heading: 'Commitments', form: 'checkbox' },
    decision: { prefix: 'd', heading: 'Decisions', form: 'optionally dated' },
    log: { prefix: 'l', heading: 'Log', form: 'dated' },
    achievement: { prefix: 'a', heading: 'Wins', form: 'dated' },
    claim: { prefix: 'k', heading: 'Claims', form: 'fields' },
    meeting: {
      prefix: 'm', heading: 'Meetings',
      meeting: { level: 3, folder: 'daily', title: /^\d\d:\d\d \S/, form: 'HH:MM title', read: /^(\d{2}:\d{2}) (.*?)(?: \^([A-Za-z0-9-]+))?$/ },
    },
  },
  // The views a batch writes as plain lines without block ids, by their heading: the daily review, the weekly status and
  // the Health block of a daily note, and the `Working with` lines of a people note. A view repeats or sums up what
  // records hold, so it is no record. The review goes at the note's end, after a blank line, as `## Review` with its
  // block of `###` headings, list lines and the health record; the Health block's list lines and record under `### Health`
  // of the first `## Review`; the weekly status and `Working with` list lines that name their source under their
  // heading, once each, the weekly status within the five-minute limit of templates/core.md for the whole section, and
  // "- None" only to start it.
  views: {
    Review: { notes: daily, line: /^(|### [^\s#].*|- .*|<!-- health \{.*\} -->)$/, place: { at: 'end' } },
    'Weekly status': {
      notes: daily, line: viewLine,
      place: { under: ['## Weekly status'], empty: '- None', max: { lines: 20, why: 'so it reads in five minutes' } },
    },
    Health: { notes: daily, line: /^(- .*|<!-- health \{.*\} -->)$/, place: { under: ['## Review', '### Health'] } },
    'Working with': {
      notes: { path: /^people\/(?:[^/]+\/)?[^/]+\.md$/, label: 'a people note' }, line: viewLine,
      place: { under: ['## Working with'] },
    },
  },
  listFields: ['criterion', 'seen'],
  guard: peopleFolder,
} satisfies Schema;
export type Kind = keyof typeof brain.kinds;
export type View = keyof typeof brain.views;

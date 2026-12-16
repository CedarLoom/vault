// The line records by packages/schema and templates/core.md: the block id prefix of each and the level-2 heading its lines go under.
export const kinds = {
  task: { prefix: 't', heading: 'Tasks' },
  commitment: { prefix: 'c', heading: 'Commitments' },
  decision: { prefix: 'd', heading: 'Decisions' },
  log: { prefix: 'l', heading: 'Log' },
  achievement: { prefix: 'a', heading: 'Wins' },
  claim: { prefix: 'k', heading: 'Claims' },
  meeting: { prefix: 'm', heading: 'Meetings' },
} as const;
export type Kind = keyof typeof kinds;
// The views a batch writes as plain lines without block ids, by their heading, each with the folder of the notes it goes
// into: the daily review, the weekly status and the Health block of a daily note, daily/<date>.md, and the
// `Working with` lines of a people note. A view repeats or sums up what records hold, so it is no record.
export const views = {
  Review: 'daily',
  'Weekly status': 'daily',
  Health: 'daily',
  'Working with': 'people',
} as const;
export type View = keyof typeof views;

// The line records by data-model.md §2: the block id prefix of each and the level-2 heading its lines go under.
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
// The views a batch writes as plain lines without block ids, by their heading, each with the folder or note it goes
// into: the daily review, the weekly status and the Health block of a daily note, daily/<date>.md, the
// `Working with` lines of a people note, and the employer rules of rules.md and review criteria of goals.md that the
// employer skill notes from company documents. A view repeats, sums up or notes what lies outside the records, so it is
// no record.
export const views = {
  Review: 'daily',
  'Weekly status': 'daily',
  Health: 'daily',
  'Working with': 'people',
  'Employer rules': 'rules.md',
  'Review criteria': 'goals.md',
} as const;
// The `###` subsections a view's lines may go under, by the employer skill's sections; the other views take none.
export const viewParts: Partial<Record<View, readonly string[]>> = {
  'Employer rules': ['May store', 'May not store', 'How to handle', 'Sources'],
  'Review criteria': ['Levels', 'Scale', 'Review dates', 'Criteria', 'Sources'],
};
export type View = keyof typeof views;

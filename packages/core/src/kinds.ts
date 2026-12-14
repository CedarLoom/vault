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

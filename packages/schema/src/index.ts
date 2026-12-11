// The shapes of the vault's notes, line records, inline fields and config, by docs/architecture/data-model.md and
// templates/core.md.
import { z } from 'zod';

export const IsoDate = z.iso.date();
// A value of one line without surrounding blanks: a line break would write further lines or headings into a note.
// A pattern, not a trim, so the JSON Schema refuses what zod refuses.
const text = z.string().regex(/^\S(?:[^\r\n]*\S)?$/);
// A person as a note writes them: a name, a [[link]] while crm is on, or a group label in roles mode.
export const Person = text;
// A goal's id in goals.md without its caret, such as g-cust.
export const GoalId = z.string().regex(/^g-[0-9a-z-]+$/);
// A line's block id without its caret: the record's prefix and a base36 number. A reference in a field, such as
// [supersedes:: ^d1a2b3], holds the id without its caret too: the parser strips it.
const blockId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}[0-9a-z]+$`));
export const BlockId = blockId('[tcdlakm]');
// What a line's `(source: …)` holds, such as `mail 2026-12-05 "Billing draft"`, `chat` or a URL.
export const Source = text;

const DecisionStatus = z.enum(['accepted', 'superseded']);
const ClaimStatus = z.enum(['hypothesis', 'supported', 'refuted', 'outdated']);

// The known inline fields, `[field:: value]` on a line. Each line record takes the ones its kind allows.
export const InlineFields = z.strictObject({
  due: IsoDate,
  created: IsoDate,
  completion: IsoDate,
  cancelled: IsoDate,
  ref: text,
  owe: Person,
  wait: Person,
  project: text,
  reopens: blockId('t'),
  supersedes: blockId('d'),
  type: z.enum(['win', 'praise', 'ask']),
  kind: z.enum(['delivery', 'collaboration', 'docs', 'company', 'learned']),
  effect: text,
  part: text,
  seen: z.array(Person),
  // Repeatable on a line: one [criterion:: …] per value.
  criterion: z.array(text),
  goal: GoalId,
  claim: text,
  status: z.union([DecisionStatus, ClaimStatus]),
  confidence: z.enum(['low', 'medium', 'high']),
  src: text,
}).partial();

// Every line record carries its source; the core assigns the block id on write.
const record = <K extends string, S extends z.ZodRawShape>(kind: K, prefix: string, shape: S) =>
  z.strictObject({ kind: z.literal(kind), id: blockId(prefix).optional(), source: Source, ...shape });

// The checkbox of a task or commitment line: `- [ ]` open, `- [/]` doing, `- [x]` done, `- [-]` cancelled.
const TaskState = z.enum(['open', 'doing', 'done', 'cancelled']);

export const Task = record('task', 't', {
  state: TaskState,
  text,
  fields: InlineFields.pick({ due: true, created: true, completion: true, cancelled: true, ref: true, reopens: true }),
});
export const Commitment = record('commitment', 'c', {
  state: TaskState,
  text,
  fields: InlineFields.pick({ owe: true, wait: true, due: true, completion: true, project: true })
    .refine((f) => f.owe !== undefined || f.wait !== undefined, 'a commitment names whom the user owes or waits for'),
});
export const Decision = record('decision', 'd', {
  // Decision lines of existing vaults have no leading date.
  date: IsoDate.optional(),
  text,
  fields: InlineFields.pick({ supersedes: true, ref: true }).extend({ status: DecisionStatus }),
});
export const Log = record('log', 'l', {
  date: IsoDate,
  text,
  fields: InlineFields.pick({ project: true }),
});
export const Achievement = record('achievement', 'a', {
  date: IsoDate,
  text,
  fields: InlineFields.pick({
    type: true, kind: true, effect: true, part: true, seen: true, criterion: true, goal: true, project: true,
  }).required({ kind: true }),
});
// A claim line holds no text beside its fields.
export const Claim = record('claim', 'k', {
  fields: InlineFields.pick({ claim: true, confidence: true, src: true })
    .extend({ status: ClaimStatus })
    .required({ claim: true }),
});
// A `### HH:MM title` block under `## Meetings` in the daily note of its date. Its source stands on the outcome lines.
export const Meeting = record('meeting', 'm', {
  date: IsoDate,
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  title: text,
});

export const LineRecord = z.discriminatedUnion('kind', [Task, Commitment, Decision, Log, Achievement, Claim, Meeting]);
export type LineRecord = z.infer<typeof LineRecord>;

// Front matter. Keys beyond these stay: the user and Obsidian plugins add their own.
const link = z.string().regex(/^\[\[.+\]\]$/);
const NoteFront = z.looseObject({
  date: IsoDate,
  people: z.array(Person),
  project: text,
  source: Source,
}).partial();

export const ProjectFront = NoteFront.extend({
  status: z.enum(['active', 'paused', 'done']),
  aliases: z.array(text),
  repos: z.array(text),
  keywords: z.array(text),
  refs: z.array(text),
  merged_into: link,
  org: text,
  goals: z.array(GoalId),
}).partial();
export const PersonFront = NoteFront.extend({
  aliases: z.array(text),
  org: text,
  role: text,
  relation: z.enum(['manager', 'report', 'peer', 'stakeholder', 'external']),
  merged_into: link,
  // The date the crm consent covered this person.
  consent: IsoDate,
}).partial();
export const OrganizationFront = NoteFront.extend({
  aliases: z.array(text),
  kind: z.enum(['employer', 'customer', 'vendor', 'community']),
}).partial();
export const ResearchFront = NoteFront.extend({
  sources: z.array(z.strictObject({ id: text, url: z.url(), title: text, published: IsoDate.optional(), retrieved: IsoDate })),
  status: z.enum(['draft', 'current', 'outdated']),
}).partial();
export const DailyFront = NoteFront;

// $SECOND_BRAIN_HOME/config.json, with the keys scripts/vault.mjs reads. A path is absolute or starts with ~/; where it may
// lie is checked where it is used.
const path = z.string().regex(/^(\/|~\/|~$)/);
export const Config = z.looseObject({
  vault: path,
  thresholds: z.record(z.string(), z.number().nonnegative()).optional(),
  templates: z.array(z.string()).optional(),
  offline: z.boolean().optional(),
  people: z.enum(['names', 'roles']).optional(),
  dashboard: z.enum(['on', 'off']).optional(),
  sessions: z.union([z.literal('off'), z.strictObject({ allow: z.array(path) })]).optional(),
  exports: path.optional(),
});
export type Config = z.infer<typeof Config>;

// The JSON Schema of what a schema accepts. It leaves out the owe-or-wait check of Commitment, which zod alone makes.
export const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input' });

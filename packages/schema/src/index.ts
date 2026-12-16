// The shapes of the vault's notes, line records, inline fields and config, matching templates/core.md.
import { z } from 'zod';

export const IsoDate = z.iso.date();
// A value of one line without surrounding blanks: a line break would write further lines or headings into a note.
// A pattern, not a trim, so the JSON Schema refuses what zod refuses.
const text = z.string().regex(/^\S(?:[^\r\n]*\S)?$/);
// A person as a note writes them: a name or a [[link]].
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
// What an achievement line records: a win, praise the user got, or something the user was asked to do.
const AchievementType = z.enum(['win', 'praise', 'ask']);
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
  // Who owns a decision, by name.
  owner: Person,
  project: text,
  reopens: blockId('t'),
  supersedes: blockId('d'),
  type: AchievementType,
  kind: z.enum(['delivery', 'collaboration', 'docs', 'company', 'learned']),
  effect: text,
  part: text,
  // What the praise said, on a praise line.
  said: text,
  // What the user was asked, and their answer, on an ask line.
  asked: text,
  answer: text,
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
  fields: InlineFields.pick({ supersedes: true, ref: true, owner: true }).extend({ status: DecisionStatus }),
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
    kind: true, effect: true, part: true, said: true, asked: true, answer: true, seen: true, criterion: true, goal: true,
    project: true,
  }).required({ kind: true }).extend({ type: AchievementType.default('win') }),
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

// goals.md, by its sections. A goal line under `## Goals`, such as `- Launch the web shop [due:: 2027-03-31] ^g-cust`.
const Goal = z.strictObject({ id: GoalId.optional(), text, due: IsoDate.optional() });
export const Goals = z.strictObject({
  goals: z.array(Goal),
  // The lines under `## Audience`: who reads the user's results and what they care about.
  audience: z.array(text),
  reviewCriteria: z.strictObject({
    // `### Levels`: the user's current and target level, such as `Current: Engineer II`.
    levels: z.strictObject({ current: text, target: text }).partial(),
    // `### Review dates`: one date per line, `2027-03-15`, or with a label, `- 2026-06-15: mid-year review`.
    reviewDates: z.array(z.strictObject({ date: IsoDate, text: text.optional() })),
    // `### Scale`: the rating steps from lowest to highest, such as `Below, Meets, Exceeds`.
    scale: z.array(text),
    // `### Criteria`, one line per criterion, such as `- Mentoring: at Senior Engineer: <expectation>; at Staff Engineer:
    // <expectation> (source: Engineering career ladder, Leadership)`. Its name, one line without a colon, is the value a
    // `[criterion:: …]` takes; current and target hold the expectation at each level.
    criteria: z.array(z.strictObject({
      name: z.string().regex(/^[^\s:](?:[^:\r\n]*[^\s:])?$/),
      current: text.optional(),
      target: text.optional(),
      source: Source.optional(),
    })),
    // `### Sources`: the documents the scale, review dates and criteria come from.
    sources: z.array(text),
  }),
});
export type Goals = z.infer<typeof Goals>;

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

// $SECOND_BRAIN_HOME/config.json, with the keys cvault reads. A path is absolute or starts with ~/; where it may
// lie is checked where it is used.
const path = z.string().regex(/^(\/|~\/|~$)/);
// Who uses the vault: one person, a few people on one vault, or a team with review. A missing key means personal.
// Setup writes it; a shared vault's batches, and a team vault's on a review branch, pull and push (packages/core
// git.ts), and cvault check reads it for the checks of a team vault.
export const Profile = z.enum(['personal', 'shared', 'team']);
export const Config = z.looseObject({
  vault: path,
  profile: Profile.optional(),
  sessions: z.union([z.literal('off'), z.strictObject({ allow: z.array(path) })]).optional(),
});
export type Config = z.infer<typeof Config>;

// <vault>/schema.json: the record kinds, views, list fields and folder rules of the vault, which the core compiles into
// the schema of its writes (packages/core schema.ts). Each regex is a string, compiled without flags. A kind takes a
// line form or, for the meeting kind, a meeting; a folder is one name of the vault's top level.
const regex = z.string();
export const VaultSchema = z.strictObject({
  type: z.string(),
  version: z.literal(1),
  kinds: z.record(z.string(), z.union([
    z.strictObject({ prefix: z.string(), heading: z.string(), form: z.enum(['checkbox', 'dated', 'optionally dated', 'fields']) }),
    z.strictObject({
      prefix: z.string(), heading: z.string(),
      meeting: z.strictObject({ level: z.int(), folder: z.string(), title: regex, form: z.string(), read: regex }),
    }),
  ])),
  views: z.record(z.string(), z.strictObject({
    notes: z.strictObject({ path: regex, date: z.boolean().optional(), label: z.string() }),
    line: regex,
    place: z.union([
      z.strictObject({ at: z.literal('end') }),
      z.strictObject({
        under: z.array(z.string()), empty: z.string().optional(),
        max: z.strictObject({ lines: z.int().positive(), why: z.string() }).optional(),
      }),
    ]),
  })),
  fields: z.array(z.string()),
  folders: z.record(z.string().regex(/^(?!\.\.?$)[^/\\\0-\x1f\x7f]+$/), z.strictObject({
    refuse: z.boolean().optional(), forgettable: z.boolean().optional(), noSymlink: z.boolean().optional(),
  })),
  // The profiles in which the vault keeps no personal data about people: no note in the forgettable folder and no line
  // with a contact detail. A name in a role, such as an owner or assignee field, stays allowed.
  noPersonalData: z.array(Profile).optional(),
});
export type VaultSchema = z.infer<typeof VaultSchema>;

// A schema issue as one text: what failed, the path of the failing part and the message.
export function issueText(what: string, issue: { path: PropertyKey[]; message: string }) {
  const where = [what, issue.path.map(String).join('.')].filter(Boolean).join(' ');
  return where === '' ? issue.message : `${where}: ${issue.message}`;
}

// The JSON Schema of what a schema accepts. It leaves out the owe-or-wait check of Commitment, which zod alone makes.
export const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input' });

export {
  type Added, type Addition, append, ConflictError, createSchema, LockError, type Options, read, RuleError,
  type Snapshot, startRepository, type VaultEvent,
} from './gateway.ts';
export { GIT_TIMEOUT_MS, gitStatus, type Uncommitted, uncommitted } from './git.ts';
export { readConfig } from './config.ts';
export { applyPlan, duplicates, transcripts } from './daily.ts';
export { check, type Finding, type Report, summary } from './health.ts';
export { forgetPerson, type ForgetPreview, previewForget } from './forget.ts';
export { localDate, msgText, saveInbox } from './inbox.ts';
export { type Line, parseLine, serializeLine } from './line.ts';
export { openVault, prepareVault } from './obsidian.ts';
export { type FrontMatter, type Note, type Section, parse, serialize } from './note.ts';
export {
  type AchievementInput, addAchievement, type DecisionInput, findItem, type Found, previewSupersede,
  type Result, ShapeError, type SupersedePreview, supersedeDecision, type SupersedeResult,
} from './ops.ts';
export { noteKind, notePaths } from './paths.ts';
export { checkSchema, keepsNoPersonalData, loadSchema, parseSchema, type Schema, type VaultRules } from './schema.ts';
export { audit, screenInbox } from './rules.ts';
export { type Item, normalized, outsideFields, records, type Shape, unfenced } from './records.ts';
export { coreFields, type Field } from './templates.ts';
export {
  checkVaultPath, createStarter, ensureVault, expandHome, isHost, isSessionId, privacyWarning, realPath, type Session,
  starters, vaultFiles, vaultFolders, writePointer,
} from './vault.ts';

# ADR-002: One write gateway owns every agent batch

Status: accepted, 2026-12-11.

## Context

Agents write vault files directly by a 16 KB prose contract in `templates/core.md`. The rules screen runs on inbox files only, no line has a stable id, nothing records who wrote what, and nothing coordinates the headless daily run, coding sessions and Obsidian. The model enforces formats, so evals test formatting instead of judgement.

## Decision

- A typed TypeScript core library owns every read and write of the vault that an agent batch makes. The CLI calls the core functions.
- The rule: agent batches go through cvault; checks run where data leaves the user: at commit for personal, at push and review for shared and team. Edits outside the core, in Obsidian, a shell or a session, are not stopped where they are made; they meet the checks at those boundaries. `cvault session commit` and a batch's commit of the user's own edits screen each note's new lines by `rules.md` before they commit them, and a team's CI that runs `cvault check --ci` checks its review pull request with the schema check and the rules audit. A commit or push the user makes with git directly meets no check of cvault.
- Each write through the core runs these steps: parse, validate against the schema, screen the new text by `rules.md`, write additively under a lock, assign a block id to each new line record and require its `(source: ...)`, and commit the batch to the vault's git repository, with a subject that names its client and op.
- Writes are additive. The only in-place edits through the core are supersede and forget, each after a `preview` and `--yes`, and `cvault note rewrite` of a `## ` section's lines or a front matter property, or its removal of a `## ` section another note holds line for line, after the same preview and only in a team vault on its review branch, where the pull request review guards the edit. The product core contract (`templates/core.md`) also lets a session, by its own edit outside the core, add a new alias to a person note's `aliases` and tick an agent's commitment line that has a block id. Edits a human must approve run only with `--yes`, after a `preview` the human saw; the edit computes its change again under the vault lock and writes only that change.
- No tool deletes or overwrites a user line. `cvault forget` is the only deletion: it deletes only the person note and needs a preview and `--yes`. In a vault of the shared profile, or of the team profile on its review branch, a batch merges the collaborators' commits from its upstream (`src/core/git.ts` pull): what those commits change or delete is theirs, and the merge overwrites no uncommitted or ignored file.
- The core never calls a language model. Mechanical rules (formats, ids, dedup, screening) move into code; judgement (what a mail means, which project it belongs to) stays in skill prose.
- A `PreToolUse` guard hook that would deny the hosts' file-edit tools on vault paths was planned and is dropped (CedarLoom/second-brain#305 item 9, accepted 2026-12-15): it is no security boundary, as a shell command bypasses it, so skills steer agents to the tools instead.

## Consequences

- Formats, additive writes, sources and rule screening become guarantees for writes through the core, not hopes in a prompt.
- A write that does not go through the core, such as an agent's file edit or a shell command, gets no format check, block id or batch commit. Its lines are screened when the session-edits commit or a batch's commit of the user's edits takes them, and by `cvault check --ci` where a team's CI runs it on the review pull request; a note with a line that breaks a rule stays uncommitted, all its edits with it. A host that must not write into the vault gets no shell access to it.
- A write through the core lands in its batch's git commit, whose subject records it and which gives undo through `git revert`. A daily run's archive moves of inbox files get one empty commit and its Health step's moves a second, each with a subject that gives their count and names no file: a record only, which `git revert` cannot undo. Writes in a vault without a repository leave no record.
- `scripts/*.mjs` are ported into `src/core` and deleted; scheduler lines change to `cvault` subcommands.

## Block ids under Obsidian Tasks 8.7.0

Users tick agent lines in Obsidian, where the Tasks plugin rewrites the line. Tasks 8.7.0 (tag `8.7.0`, commit `5fd7cbd948913e5a20c026ea27dc9b414cecfed2`) treats a trailing ` ^id` that matches `[a-zA-Z0-9-]+` as the task's block link ([TaskRegularExpressions.ts#L56](https://github.com/obsidian-tasks-group/obsidian-tasks/blob/5fd7cbd948913e5a20c026ea27dc9b414cecfed2/src/Task/TaskRegularExpressions.ts#L56)). The gateway's ids (` ^t1a2`, prefix and base36) match it.

Result: kept. The ticked task copies every field of the old one, the block link included ([Task.ts#L406-L411](https://github.com/obsidian-tasks-group/obsidian-tasks/blob/5fd7cbd948913e5a20c026ea27dc9b414cecfed2/src/Task/Task.ts#L406-L411)), and the serializer writes the block link last ([TaskLayoutOptions.ts#L20-L21](https://github.com/obsidian-tasks-group/obsidian-tasks/blob/5fd7cbd948913e5a20c026ea27dc9b414cecfed2/src/Layout/TaskLayoutOptions.ts#L20-L21)).

Recurring: not copied. The new occurrence gets an empty block link ([Task.ts#L479-L481](https://github.com/obsidian-tasks-group/obsidian-tasks/blob/5fd7cbd948913e5a20c026ea27dc9b414cecfed2/src/Task/Task.ts#L479-L481)); the ticked line keeps the id.

- Under the default settings, a tick inserts the done date between `(source: ...)` and the block id. A parser must not expect the source directly before the id.
- The new line of a recurring task has no block id, so the index gives it a provisional `h:` id until the core assigns a block id.
- A task whose on-completion field says `delete` loses its ticked line, and with it the id ([OnCompletion.ts#L52-L53](https://github.com/obsidian-tasks-group/obsidian-tasks/blob/5fd7cbd948913e5a20c026ea27dc9b414cecfed2/src/Task/OnCompletion.ts#L52-L53)). The core writes no such field.

## Rejected options

- **Agents keep writing files by prose contract** (option A): the screen stays at the inbox, no audit, no ids, and the model stays the format enforcer.
- **A database as the write target** (options B and C): moves the truth out of the vault; rejected in ADR-001 (in CedarLoom/second-brain).
- **Language-model extraction on every write**: makes the record non-deterministic.
- **Rules enforced per host**: each host would need its own copy of the rules; one core keeps one owner.

# ADR-002: One write gateway owns every vault write

Status: accepted, 2026-12-11.

## Context

Agents write vault files directly by a 16 KB prose contract in `templates/core.md`. The rules screen runs on inbox files only, no line has a stable id, no audit log records who wrote what, and nothing coordinates the headless daily run, coding sessions and Obsidian. The model enforces formats, so evals test formatting instead of judgement ([target-architecture.md §2.4](../architecture/target-architecture.md)).

## Decision

- A typed TypeScript core library owns every read and write of the vault. The CLI, the MCP server and the HTTP API call the same core functions.
- Each write through the core runs these steps: parse, validate against the schema, screen the new text by `rules.md`, check people consent, write additively under a lock, assign a block id, require `(source: ...)`, append an entry to `audit.jsonl` and commit the batch to the vault's git repository.
- Writes are additive. The only in-place edits are the ones `core.md` already allows (tick, supersede, alias add, forget, health fix). Edits a human must approve need a `confirmation_token` from a preceding `preview` call.
- No tool deletes or overwrites a user line. `forget_person` is the only deletion and needs a preview and a token.
- The core never calls a language model. Mechanical rules (formats, ids, dedup, screening) move into code; judgement (what a mail means, which project it belongs to) stays in skill prose.
- A `PreToolUse` guard hook denies the hosts' file-edit tools on vault paths and points the agent to the tools.

## Consequences

- Formats, additive writes, sources, rule screening and consent become guarantees for writes through the core, not hopes in a prompt.
- The guard steers agents; it is not a security boundary. A shell command bypasses it and with it the screen, consent check and audit. A host that must not write into the vault gets no shell access to it.
- Every write through the core yields exactly one audit entry and lands in its batch's git commit, which gives undo through `git revert`.
- `scripts/*.mjs` are ported into `packages/core` and deleted; scheduler lines change to `sb` subcommands ([migration-plan.md §5](../architecture/migration-plan.md)).

## Rejected options

- **Agents keep writing files by prose contract** (option A): the screen stays at the inbox, no audit, no ids, and the model stays the format enforcer.
- **A database as the write target** (options B and C): moves the truth out of the vault; rejected in [ADR-001](001-vault-canonical.md).
- **Language-model extraction on every write** (Graphiti, Mem0): makes the record non-deterministic ([research-and-comparison.md §2](../architecture/research-and-comparison.md)).
- **Rules enforced per host**: each host would need its own copy of the rules; one core keeps one owner.

## Sources

- [target-architecture.md](../architecture/target-architecture.md) §1, §5.2, §5.6, §5.8
- [data-model.md](../architecture/data-model.md) §2, §4, §5
- [implementation-roadmap.md](../architecture/implementation-roadmap.md) P2

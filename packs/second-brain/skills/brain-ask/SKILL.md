---
name: brain-ask
description: Answer questions from the personal vault with citations, produce a morning brief, and optionally save answers to research/.
---

# brain-ask

Answer questions using only notes in the personal vault, citing exact sources.

## Steps

1. Read `$CVAULT_HOME/config.json` (default `~/.config/cvault/config.json`) to locate `<vault>` and confirm `mode` is `"personal"`. If missing or invalid, tell the user to run `/brain-setup` and stop.
2. Start with `<vault>/Home.md` and search tracked notes with `rg` (or `git grep`) across `topics/`, `hubs/`, `decisions/`, `research/`, and `daily/`.
3. Read only the relevant matching notes. Do not invent facts outside the vault; if the vault does not cover a question, say so directly.
4. Write a concise answer grounded in the notes. Cite each claim with its relative path and heading or `^<id>` anchor when present (for example, `topics/api-rate-limits.md#log` or `^a1b2c3d`).

## Morning Brief

When the user asks for a morning brief (or during the `brain-morning` cron job):

1. Read the two most recent files in `daily/` if present.
2. Search for open tasks (`- [ ]`) across `topics/`, `hubs/`, `decisions/`, `research/`, and `daily/`.
3. Check active notes in `topics/` with recent `updated` dates and any note with `status: contested`.
4. Check if `daily/` has unaddressed items under `## Review`.
5. Return a short brief with sections: `Recent updates`, `Open tasks`, `Needs review`. Cite file paths for every item.

## Optional Save

Only when the user explicitly asks to save the answer:

1. Draft a prose note for `research/<YYYY-MM-DD>-<slug>.md` (avoid collisions with `-2`, `-3`) containing valid front matter (`title`, `status: active`, `created`, `updated`, `confidence`) and a `## Sources` section.
2. Write the draft to `inbox/.draft.md`, run `cvault note add research/<YYYY-MM-DD>-<slug>.md --from inbox/.draft.md --json`, and remove `inbox/.draft.md` with `rm`.

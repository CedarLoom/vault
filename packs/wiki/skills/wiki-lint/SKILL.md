---
name: wiki-lint
description: Run a weekly semantic sweep of the team wiki for contradictions, red-link gaps, duplicates, stale pages, research to review, and automatic log.md compaction on the review branch.
---

# wiki-lint

Run the weekly semantic sweep of the team wiki (`team` mode only) on the review branch. Do **not** run a full-vault unlinked-mention scan.

Headless Hermes commits directly on the review branch via `cvault`; do **not** wait for interactive confirmation. The pull request and `wiki-checks` CI job are the human gate.

## Guardrails

- Read `templates/contract.md` (in the installed pack), `index.md`, `log.md`, and `rules.md` before making edits.
- Confirm the current branch is a review branch (`git branch --show-current` is not `main`, `master`, or detached `HEAD`).
- Run all `git` commands inside the vault root without `-C`. Never pass `--no-verify` or `core.hooksPath`.
- Under `cedarloom-guard`, avoid pipes (`|`), redirection (`>`, `<`), `;`, `$(...)`, backticks, and background `&`. Chain sequential checks only with `&&`.
- Write temporary files only inside `inbox/` (for example `inbox/.wiki-plan.json`), pass them to `cvault --from`, and remove each afterward with a single-file `rm -- inbox/<tmp>` (no flags).

## Step 1: Run Automated Checks

```sh
cvault check --json
```

Review findings grouped by code: `broken-wikilink`, `note-orphan`, `note-stale`, `front-matter-invalid`, `screen-*`, and `source-*`.

## Step 2: Semantic Sweep

Inspect `topics/`, `hubs/`, `decisions/`, `research/`, and `views/` starting from `index.md` and recent `log.md` entries:

1. **Contradictions:** compare claims across related active notes. When two claims conflict without a superseding decision, do not silently overwrite either:
   - Append a note under `## Open questions` on the affected page summarizing both claims with their `(source: ...)` citations, and mark the contested line `[status:: contested]` (via `cvault note append` / `cvault note rewrite --yes`).
   - If the entire page's thesis is disputed, set front matter `status` to `contested` via `cvault note rewrite --yes`.
2. **Red-link gaps:** from the `broken-wikilink` findings, count each missing target referenced **2 or more times** and record it as a gap to write.
3. **Duplicate topics:** compare page titles, `aliases`, and `index.md` entries for near-duplicates. Report candidate merges in the lint summary; do not delete pages.
4. **Stale pages:** list `note-stale` findings (front matter `updated` older than 90 days) and flag active pages missing `updated`.
5. **Research to review:** list `research/` pages with `status: draft` or `status: active` that appear ready to promote into `topics/` or `decisions/` or to archive.

## Step 3: Compact `log.md`

Keep the current month and the immediately preceding month in `log.md`. For every older `## YYYY-MM` heading:

1. **Copy verbatim into the archive first** (`views/log-archive-<YYYY-MM-DD>.md`). Keep the **exact same** `## YYYY-MM` heading and every non-blank line verbatim in the same order (`cvault` verifies `keptIn` using an ordered subsequence check under the same heading).
   - If `views/log-archive-<YYYY-MM-DD>.md` does not exist, write it to `inbox/.wiki-archive.md` (with valid front matter: `title`, `status: archived`, `created`, `updated`) and run:

```sh
cvault note add "views/log-archive-<YYYY-MM-DD>.md" --from inbox/.wiki-archive.md && rm -- inbox/.wiki-archive.md
```

   - Otherwise append the heading lines with `cvault note append`.
   - Link the new archive from `index.md` under `## Views` using `cvault note append`.
2. **Remove the archived heading from `log.md` in a separate `note rewrite` plan** (`keptIn` cannot be edited in the same plan). Write `inbox/.wiki-compact.json`:

```json
{
  "edits": [
    {
      "path": "log.md",
      "heading": "## 2026-09",
      "remove": true,
      "keptIn": "views/log-archive-2026-12-17.md"
    }
  ]
}
```

   Then run:

```sh
cvault note rewrite --from inbox/.wiki-compact.json --yes && rm -- inbox/.wiki-compact.json
```

   If `cvault` exits `1` because a line is missing from `keptIn`, fix the archive file first and retry.

## Step 4: Record Summary, Check, Push, and Open or Update PR

1. Append a short weekly lint summary bullet under the current `## YYYY-MM` heading in `log.md` using `cvault note append`.
2. Run `cvault check` to verify the vault passes.
3. Push the review branch:

```sh
git push -u origin <branch>
```

4. Check for an open pull request and create one if needed:

```sh
gh pr list --head <branch> --state open
```

   If none is open, run `gh pr create --title "docs(wiki): weekly lint <YYYY-MM-DD>" --body "<short summary>"`.

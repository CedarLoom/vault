---
name: wiki-ingest
description: Compile unprocessed files from inbox/ into the team wiki vault via cvault on the review branch and open or update a pull request.
---

# wiki-ingest

Compile unprocessed items from `inbox/` into the team wiki (`team` mode only). Headless Hermes commits directly on the review branch via `cvault`; do **not** wait for interactive confirmation. The pull request and `wiki-checks` CI job are the human gate.

`git` is the only sync tool.

## Guardrails

- Read `templates/contract.md` (in the installed pack) and `<vault>/rules.md` before writing anything.
- Run all `git` commands inside the vault directory without `-C`. Never pass `--no-verify` or `core.hooksPath`.
- Under `cedarloom-guard`, avoid shell pipes (`|`), redirection (`>`, `<`), `;`, `$(...)`, backticks, and background `&`. Chain sequential checks only with `&&`.
- Write temporary draft notes and JSON plan files only inside `inbox/` (prefixed with `.wiki-`, for example `inbox/.wiki-draft.md` and `inbox/.wiki-plan.json`), pass them to `cvault --from`, and remove each temporary file afterward with a single-file `rm -- inbox/<tmp>` (no flags).
- Single citation syntax only: `(source: [[sources/<file>]])` or `(source: <url-or-doc-id>)`. Do not add unmaintained `sources` or `open_questions` front matter counters.
- Respect `noPersonalData: true`: never write emails, phone numbers, secrets, or `people/` dossiers. Use plain names only under `## Contacts` or `[owner:: <name>]`.

## Step 1: Verify Branch and Sync

Run inside the vault root:

```sh
git branch --show-current
git status --short
```

Confirm the current branch is a review branch, not `main`, not `master`, and not detached `HEAD`. If on a default branch, stop and report the error.

## Step 2: Inspect `inbox/`

List files inside `inbox/` (skipping dotfiles such as `.wiki-*` scratch files):

```sh
ls -la inbox
```

If `inbox/` has no files to process, report that nothing is queued and stop cleanly.

## Step 3: Archive or Reject Each Source

For each file `inbox/<file>`:

1. **Check size and format:** `sources/` accepts **UTF-8 `.md` files of 262,144 bytes (256 KB) or less only** (no NUL bytes, no symlinks).
   - If the file is binary (PDF, image, DOCX, archive), non-UTF-8, not `.md`, or larger than 262,144 bytes: **do not** run `cvault source add` and **do not** delete the file. Leave it in `inbox/`, record its filename and reason in the run summary, and tell the user to cite an external URL or document ID instead.
2. **Add valid Markdown source:**

```sh
cvault source add "inbox/<file>" --to "sources/<YYYY-MM-DD>-<slug>.md"
```

   - Exit `0`: archived and committed.
   - Exit `1`: refused by `rules.md`, secret/contact screening, size, or UTF-8 guard. Leave the file in `inbox/` and note the refusal reason without quoting sensitive values.
   - Exit `3`: destination already exists. Pick a distinct slug or check whether it is already tracked.

## Step 4: Compile Into Wiki Notes

Read `index.md` first, then search existing notes with `rg` or `git grep` (excluding `inbox/` and `archive/`) to decide whether to create a new page or update an existing one.

Follow `templates/contract.md` for folder placement (`topics/`, `hubs/`, `decisions/`, `research/`, `views/`), allowed front matter (`title`, `category`, `status`, `created`, `updated`, `confidence`, `tags`, `aliases`), and `## TL;DR` / `## Sources` structure.

- **New page:** write Markdown to `inbox/.wiki-draft.md` using `write_file`, then run:

```sh
cvault note add "<folder>/<slug>.md" --from inbox/.wiki-draft.md && rm -- inbox/.wiki-draft.md
```

- **Append to an existing page:** write a JSON plan to `inbox/.wiki-plan.json`:

```json
{
  "edits": [
    {
      "path": "topics/example.md",
      "heading": "## Key Facts",
      "lines": [
        "- Example claim (source: [[sources/2026-12-17-example.md]])"
      ]
    }
  ]
}
```

  Then run:

```sh
cvault note append --from inbox/.wiki-plan.json && rm -- inbox/.wiki-plan.json
```

- **Rewrite `## TL;DR`, `updated`, and `index.md`:** `cvault note rewrite` edits existing sections and front matter properties in place on the review branch. Write `inbox/.wiki-rewrite.json`:

```json
{
  "edits": [
    {
      "path": "topics/example.md",
      "property": "updated",
      "value": "2026-12-17"
    },
    {
      "path": "topics/example.md",
      "heading": "## TL;DR",
      "lines": [
        "Updated concise summary reflecting the new source."
      ]
    },
    {
      "path": "index.md",
      "heading": "## Topics",
      "lines": [
        "- [[topics/example]] - Short description."
      ]
    }
  ]
}
```

  Pass `--yes` directly (never pause for interactive approval; the PR is the gate):

```sh
cvault note rewrite --from inbox/.wiki-rewrite.json --yes && rm -- inbox/.wiki-rewrite.json
```

  Note: `replace` requires the heading to exist already; use `cvault note append` when adding a new heading. If two sources conflict, do not pick a winner silently: mark the claim `[status:: contested]` and add both citations under `## Open questions`.

- **Update `log.md`:** append one concise bullet under `## YYYY-MM` summarizing the ingested source and touched pages using `cvault note append`.

## Step 5: Remove Verified Inbox Source

Remove the processed `inbox/<file>` **only** after verifying byte equality with `cmp -s` and git tracking with `git ls-files`:

```sh
cmp -s -- "inbox/<file>" "sources/<YYYY-MM-DD>-<slug>.md" && git ls-files --error-unmatch -- "sources/<YYYY-MM-DD>-<slug>.md" && rm -- "inbox/<file>"
```

If either check fails, leave `inbox/<file>` untouched and report the failure.

## Step 6: Check, Push, and Open or Update PR

1. Run `cvault check` and resolve any errors introduced by this run.
2. Push the review branch:

```sh
git push -u origin <branch>
```

3. Open a pull request if none is open for `<branch>`, or confirm the existing PR is updated:

```sh
gh pr list --head <branch> --state open
```

   If none is open, create one with `gh pr create --title "docs(wiki): ingest <YYYY-MM-DD>" --body "<short summary>"`.

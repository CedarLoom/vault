---
name: wiki-ask
description: Answer questions strictly from the team wiki with inline source citations, using index.md and rg or git grep, with optional Markdown write-back to topics/.
---

# wiki-ask

Answer questions strictly from the team wiki repository (`team` mode). Do not use outside knowledge or invent unsupported claims.

## Step 1: Locate Relevant Pages

1. Read `index.md` first to identify candidate hubs, topics, decisions, and research pages.
2. Narrow with `rg` or `git grep` from the vault root (excluding `inbox/` and `archive/`):

```sh
rg --glob '!inbox/**' --glob '!archive/**' -n "<pattern>"
```

   Or:

```sh
git grep -n "<pattern>"
```

3. Read only the matching wiki pages and, when a claim needs verification, the linked `sources/` Markdown file.

## Step 2: Answer With Citations

- State the answer directly from the wiki text.
- Cite every factual claim inline using its wiki citation `(source: [[sources/...]])` or `(source: <url-or-doc-id>)`, plus the page link `[[<folder>/<slug>]]` where helpful.
- If a relevant claim is marked `[status:: contested]` or listed under `## Open questions`, say so explicitly and present both positions with their citations.
- If the wiki does not contain the answer, say so plainly and name the missing topic or question.

## Step 3: Optional Write-Back to `topics/`

Only write to the wiki when the user explicitly asks to save the answer.

1. Confirm you are on a review branch (not `main`, not `master`, not detached `HEAD`).
2. Follow `templates/contract.md` (allowed front matter, `## TL;DR`, single `(source: ...)` syntax, `noPersonalData: true`).
3. Write the Markdown draft to `inbox/.wiki-draft.md` and save via `cvault note add`:

```sh
cvault note add "topics/<slug>.md" --from inbox/.wiki-draft.md && rm -- inbox/.wiki-draft.md
```

4. Add the page to `index.md` under `## Topics` using `cvault note append`, run `cvault check`, push the review branch (`git push -u origin <branch>`), and open or update the pull request with `gh pr`.

# AGENTS.md

This repository is a team Markdown wiki managed with `cvault` in `team` mode. `git` is the only sync tool.

## Working Rules

1. **Review branch only.** Never write or commit on the default branch (`main` or `master`). All changes go through a pull request and the `wiki-checks` status check.
2. **Write through `cvault`.** Use `cvault source add`, `cvault note add`, `cvault note append`, and `cvault note rewrite` so screening, lock checks, front matter validation, and `.git/hooks/pre-commit` run on every write. Never bypass hooks with `--no-verify` or `core.hooksPath`.
3. **Read `index.md` first.** Start lookups and filing from `index.md`, then narrow with `rg` or `git grep`.
4. **Keep `sources/` small and text-only.** Add only UTF-8 `.md` files of 256 KB (262,144 bytes) or less via `cvault source add`. Reject binaries and oversized files; cite external URLs or document IDs instead.
5. **No personal data (`noPersonalData: true`).** Do not add emails, phone numbers, secrets, or `people/` dossiers. Use plain names only under `## Contacts` or `[owner:: <name>]`.
6. **Obey `rules.md`.** `rules.md` is required and fails closed if missing. Entries use `Skip: <topic or phrase>`. Never weaken `rules.md` in a content pull request.
7. **Single citation syntax.** Cite claims as `(source: [[sources/<file>]])` or `(source: <url-or-doc-id>)`.

---
title: Team wiki
sidebar_label: Team wiki
description: "Team-only wiki workflow with review branches, pull requests, four wiki-* skills, screened Markdown sources, and wiki-checks CI."
---

# Team wiki

`cedarloom-wiki` runs in `team` mode only. Every change lands on a review branch, passes GitHub Actions CI (`wiki-checks.yml`), and merges through a pull request. The pack includes zero coding-agent hooks.

## Vault layout

| Path | Tracked in git | Purpose |
| --- | --- | --- |
| `topics/` | Yes | Team topic pages. |
| `hubs/` | Yes | Grouping and overview pages. |
| `decisions/` | Yes | Decision records. |
| `research/` | Yes | Investigation notes ready for promotion or archiving. |
| `views/` | Yes | Compacted logs and generated views (`views/log-archive-<YYYY-MM-DD>.md`). |
| `sources/` | Yes (add-only) | Screened UTF-8 `.md` source files of 256 KB or less, added via `cvault source add`. |
| `Home.md`, `index.md`, `log.md`, `rules.md`, `AGENTS.md` | Yes | Entry views, flat category map, changelog, screening rules, and agent guidance. |
| `inbox/` | No | Unprocessed inputs and temporary `.wiki-*` drafts and plans. |

## Screened `sources/` rule

`sources/` accepts **UTF-8 `.md` files of 262,144 bytes (256 KB) or less** only, added through `cvault source add`.

- Binaries (PDF, images, DOCX, archives), non-`.md` files, invalid UTF-8, files containing NUL bytes, symlinks (`O_NOFOLLOW`), and oversized files are rejected.
- For excluded files, cite an external URL or document ID instead: `(source: <url-or-doc-id>)`.
- For archived sources, use the single citation form: `(source: [[sources/<file>]])`.
- This rule is enforced in three places: `cvault source add`, `.git/hooks/pre-commit` (`cvault check --staged`), and CI (`cvault check --ci`).

## Skills

| Skill | Purpose |
| --- | --- |
| `wiki-setup` | Collects 4 settings in one upfront prompt (default `~/team-wiki`, GitHub repo URL or new private `owner/repo`, distinct `CVAULT_HOME` defaulting to `~/.config/cvault-wiki`, Hermes profile `wiki` and schedules). Runs 4 straight-line steps: prerequisites, `cvault init --mode team` + review branch + starters + `wiki-checks.yml`, Obsidian, and Hermes configuration + `scripts/check.mjs`. |
| `wiki-ingest` | Reads `inbox/`, archives valid Markdown with `cvault source add`, updates notes via `note add`, `note append`, and `note rewrite --yes` on the review branch, removes processed inbox files after verification, pushes the branch, and opens or updates a PR. |
| `wiki-ask` | Answers questions strictly from the wiki using `index.md` and `rg` (or `git grep`), citing every claim inline. Optional write-back to `topics/`. |
| `wiki-lint` | Weekly semantic sweep on the review branch: marks contradictions with `[status:: contested]` and `## Open questions`, counts red-link gaps referenced 2 or more times, flags duplicate topics, lists stale pages and research to review, compacts older `log.md` months into `views/log-archive-<YYYY-MM-DD>.md` using `keptIn`, pushes, and opens or updates a PR. |

## Headless Hermes rewrites

Headless Hermes runs commit directly to the review branch using `cvault note rewrite --yes` without pausing for interactive confirmation. `cvault` refuses `note rewrite` on the default branch (`main` or `master`, or `refs/remotes/origin/HEAD`). The pull request and `wiki-checks` CI job act as the human review gate.

## Default Hermes cron jobs

`wiki-setup` registers three jobs on the configured profile (default `wiki`), all with `--deliver local`:

| Job | Default schedule | Mode | What it runs |
| --- | --- | --- | --- |
| `wiki-check` | `0 18 * * *` | Zero-LLM (`--script vault-check.sh --no-agent`) | Runs `cvault check` without invoking a model. Silent on exit `0`. |
| `wiki-ingest` | `30 18 * * 1-5` | Agent | Compiles `inbox/` onto the review branch and opens or updates the PR. |
| `wiki-lint` | `0 16 * * 5` | Agent | Runs `wiki-lint` onto the review branch and opens or updates the PR. |

## CI workflow (`wiki-checks.yml`)

`wiki-setup` copies `templates/wiki-checks.yml` to `.github/workflows/wiki-checks.yml`. Every GitHub Action is pinned to a full commit SHA with `permissions: { contents: read }`.

On every pull request, the `wiki-checks` job installs `@cedarloom/vault@2` on Node.js 22 and runs:

```sh
cvault check --ci . --base "${{ github.event.pull_request.base.sha }}"
```

`cvault check --ci` reads `rules.md` from the base commit when present so a pull request cannot weaken its own screening rules. It fails closed with exit `2` if `rules.md` is missing in `team` mode, checks `noPersonalData` across all tracked and unignored files, masks sensitive output, and emits GitHub workflow annotations.

Enable branch protection on the default branch to require a pull request and the `wiki-checks` status check before merging.

## Verify setup

```sh
CVAULT_HOME=~/.config/cvault-wiki node <pluginRoot>/skills/wiki-setup/scripts/check.mjs --profile wiki
```

Export `CVAULT_HOME` in your shell whenever you run `cvault` manually against the wiki vault.

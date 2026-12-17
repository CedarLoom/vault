---
title: Commands
sidebar_label: Commands
description: "Every cvault command with what it does and its status."
---

# Commands

Status tags: **Stable** is covered by the test suite and was run end to end on a fresh vault. **Experimental** is covered by the test suite but not yet run in real use; its row says what is untested, and its behaviour may still change.

Every command works on the vault the config folder names, apart from `cvault check --ci <path>`. A bad call prints the command's usage. Exit codes: 0 on success and 2 on a bad call or an error; 1 has one meaning per command, such as a write the core refuses or a search without hits. A missing or unknown command prints top-level usage and exits 1. `cvault daily apply` still exits 0 when the screen leaves out a line or new note, reporting each omission and any non-fatal warning to stderr.

| Command | What it does | Status |
| --- | --- | --- |
| `cvault init --vault <path> [--schema <file>] [--git] [--profile personal\|shared\|team]` | Writes the config, creates the vault, its `schema.json`, folders and root files, and starts a git repository with a first commit where none exists. Inside another git repository, `--git` creates the vault repository; without it (or without git or an identity), init creates none and later writes stay uncommitted | Stable |
| `cvault ensure [--schema <file>]` | Creates what is missing of the configured vault and prints its path | Stable |
| `cvault starter --dir <product> [add <id>]` | Lists a product's starters, or creates the missing notes of one in one commit | Stable |
| `cvault note add <path> --from <file\|-> [--json]` | Creates one new note of a kind of `schema.json`, giving each record a block id | Stable |
| `cvault note append --from <plan.json\|-> [--json]` | Adds record or view lines under `## ` headings of existing notes in one commit | Stable |
| `cvault add achievement --note <path> ... [--json]` | Adds one achievement line to an existing note | Stable |
| `cvault decision supersede <id> ... [--yes]` | Previews, then with `--yes` marks a decision superseded and adds its successor | Stable |
| `cvault forget <people note> [--yes]` | Previews, then with `--yes` deletes a person note; the mentions stay for the user | Stable |
| `cvault get [--json] <id>` | Prints the line that holds a block id | Stable |
| `cvault search <query> [--kind <kind>]... [--state <state>]... [--since <date>] [--until <date>] [--limit <n>] [--notes] [--json]` | Searches line records, or with `--notes` note bodies, by a derived SQLite index | Stable |
| `cvault check [--json]` | Checks the vault by its `schema.json` and changes nothing | Stable |
| `cvault check --ci <path> [--json]` | Checks the vault at `<path>` for a review pull request's CI, with no config folder (not yet run in a hosted CI) | Experimental |
| `cvault inbox <project\|general> <file\|folder>...` or `cvault inbox <project\|general> --text` | Copies files, or saves standard input, into `inbox/` | Stable |
| `cvault rules screen` | Moves each inbox file a `Skip:` rule of `rules.md` names to `inbox/skipped/` and logs it | Stable |
| `cvault rules audit` | Prints notes that may break a rule and note lines that may hold a secret | Stable |
| `cvault daily apply <plan.json>` | Files a daily plan's lines, archives its inbox files, runs the Health step and writes the review | Stable |
| `cvault daily duplicates` | Prints inbox files whose content was filed before | Stable |
| `cvault daily transcripts` | Prints session pointers without a transcript path, with the transcript found | Stable |
| `cvault daily msg <file>` | Prints the strings of an Outlook `.msg` file in `inbox/` (tested on synthetic files only) | Experimental |
| `cvault session start --schema <file>` | Creates what is missing of the vault, its `schema.json` included, and prints a session's start context: the vault and the root files `schema.json` names | Stable |
| `cvault session end` | Leaves a pointer to the ended session in `inbox/`; copies nothing from the transcript | Stable |
| `cvault obsidian prepare --dir <product>` | Copies a product's Obsidian presets into the vault where none is | Stable |

The `shared` and `team` profiles are Stable: they ran end to end on two clones of one local remote, including merges of each other's commits, a merge conflict and the `team` refusal on the default branch. They have not yet run against a hosted remote such as GitHub, where `cvault` calls the same git fetch, merge and push. See [Config and profiles](git-and-profiles.md#config-and-profiles).

## cvault obsidian prepare

`cvault obsidian prepare --dir <product>` copies every file under `<product>/obsidian/`, subfolders such as `.obsidian/` included (graph colour groups, app settings, Bases views, Canvas files), to the same path in the vault where none is. Dot entries other than the top `.obsidian/` folder are left out. It never overwrites a file, writes through a link or merges settings into a file. The files it created go into one commit, `cvault: obsidian presets in <paths>`; a team vault off its review branch refuses the run before any copy. A symbolic link in `obsidian/` or on the way in the vault, an unreadable file, or a file that would land in `inbox/`, `archive/` or a folder of `schema.json` (a starter seeds those) refuses the run before any copy.

## cvault note append

`cvault note append --from <plan.json|-> [--json]` adds lines under `## ` headings of existing notes in one batch and one commit, `cvault: lines <ids> in <notes>`. The plan is JSON, such as this one for a wiki vault whose `topics/cache.md` exists:

```json
{ "writes": [{ "note": "topics/cache.md", "heading": "Key claims", "lines": ["- [claim:: Reads hit the cache first] [status:: accepted] (source: design review 2026-12-17)"] }] }
```

- A note of a note kind of `schema.json` takes record lines: `heading` is a record kind's heading, and each line is one record of a kind under it, with its `(source: ...)` and without a block id. The core gives each a block id. The note must exist (`cvault note add` creates one).
- A note of a view placed `{ "at": "heading", "title": ... }`, such as a wiki's `index.md` or `log.md`, takes view lines under `## <heading>`. The heading has the form `title`, each line the view's line form, and neither a block id; the heading is no record kind's heading, and a line is no heading. The note must exist (a starter seeds it).
- A plan holds at most 1000 lines; split a larger one. The screen reads every new line and heading. A line the section holds is skipped, also a view row with trailing blanks or a block id after it, so a rerun adds nothing. A note whose first line ends in CRLF gets CRLF on each line added. A refusal writes nothing: exit 1 for a plan the core refuses by its shape, a rule or a conflict, 2 for a bad call or another error.

## cvault search

`cvault search <query>` finds the line records whose text holds every word of the query, best match first, by a derived SQLite index in the config folder that it syncs first; `--kind`, `--state`, `--since` and `--until` narrow the hits. `cvault search <query> --notes [--limit <n>] [--json]` searches the body of each note, without front matter, outside `inbox/` and `archive/`, and prints each hit's path and a snippet, best match first by BM25 ([SQLite FTS5](https://www.sqlite.org/fts5.html)). Both fold case and diacritics.

## cvault check

`cvault check [--json]` checks the configured vault by its `schema.json` and changes nothing. It prints each finding as `<path> <check> <detail>`, then a summary, then `Uncommitted: <n> (<paths>)` when the vault's git tree has uncommitted changes. `--json` prints `{findings, unreadable, notChecked, uncommitted}`. Exit 1 with a finding, 0 without, 2 on a bad call or an error.

`cvault check --ci <path> [--json]` checks the vault at `<path>`, such as a repository's checkout in CI, and reads no config folder; it is the one check that takes a vault by its path. It runs the check by the vault's `schema.json` and the rules audit over every file of `<path>` but those of `.git`, and splits their findings. A failure prints as `<path> <check> <detail>`: `front-matter-broken`, `front-matter-missing`, `front-matter-value`, `record`, `link-broken` (also a page that cites a file of `sources/` left out of the commit), `conflict-copy`, `person-note`, `contact-detail`, `rule` (a file whose name or text holds a `Skip:` term of `rules.md`, with the rule's heading), `secret` (a line or the path of a file that may hold a secret, with the line number or `name`, and the kind) and `unreadable` (an entry not read, or a symbolic link, with the reason). Every other finding, such as `note-stale` or `note-orphan`, prints as `warning: <path> <check> <detail>`. Then `Not checked: <reasons>` when a check left something out, and the counts. `--json` prints `{failures, warnings, notChecked}`, each finding as `{check, path, detail}`. A likely secret, and in a vault that keeps no personal data a contact detail, prints as `?` in every finding, as CI logs outlive the pull request, and a line a GitHub runner would read as a workflow command, one that starts with `::` or holds `##[`, prints with `./` before it or `##?`, and `--json` writes `##[` as `##\u005b`. Exit 1 with a failure, 0 with warnings only, 2 on a bad call or an error, such as a vault without `rules.md`. A team vault's review pull request can run it as a CI step, with Node.js 26 or later. Check out the full history, such as `fetch-depth: 0` of `actions/checkout`, as `note-stale` reads commit dates. Restore `schema.json` and `rules.md` from the pull request's base commit, `$BASE_SHA`, such as `github.event.pull_request.base.sha` on GitHub, so the pull request cannot loosen the checks it runs under. Pin the version, so a release changes no gate unseen:

```sh
git checkout "$BASE_SHA" -- schema.json rules.md
npm install --global @cedarloom/vault@1.1.0
cvault check --ci .
```

`link-broken` names each wikilink or embed target outside fenced and inline code and comments (also over several lines), text values of front matter included, that no file of the vault resolves as Obsidian does: by its path from the vault's top or from the note's folder, else by its file name or the end of its path, with `.md` implied and case ignored ([Obsidian internal links](https://obsidian.md/help/links)). `link-broken` skips a target holding a template variable, such as `{{date}}` ([Templates](https://obsidian.md/help/plugins/templates)), that no file resolves.

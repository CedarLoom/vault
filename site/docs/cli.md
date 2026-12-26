---
title: CLI reference
sidebar_label: CLI reference
description: "All 7 cvault commands, exact flags, exit codes, typed presets, and optional gitleaks integration."
---

# CLI reference

`@cedarloom/vault` provides the `cvault` CLI. It requires Node.js 22 LTS or later and uses `yaml` as its sole runtime dependency.

## Configuration and locking

- **Config file:** `$CVAULT_HOME/config.json` (default `~/.config/cvault/config.json`) stores `{ "vault": "<abs path>", "mode": "personal" | "team" }`. One config folder names one vault.
- **Lock file:** `$CVAULT_HOME/vault.lock` is a local PID lock held only around local write and commit operations, never across `git fetch` or `git push`.
- **Git requirement:** every vault must be a git repository. `cvault` fails closed (exit `2`) when `.git` is missing or a merge/rebase is in progress, scrubs `GIT_*` environment variables on child calls, and never disables git hooks.

## Global options

```text
--version    Print version and exit
-h, --help   Print help and exit
```

## Commands

### `cvault init`

```sh
cvault init --vault <path> --mode personal|team [--obsidian <dir>] [--json]
```

Idempotently initializes a vault without overwriting existing notes or `rules.md`.

- Refuses `$HOME` or any ancestor of `$HOME`. Prints a warning on stderr on macOS for `~/Desktop` and `~/Documents`.
- Creates the preset's writable folders.
- Merges required `.gitignore` entries: `/inbox/`, `/archive/`, `/skipped.log`, `/.obsidian/workspace*.json`.
- Runs `git init` when `.git` is missing.
- Installs an executable `.git/hooks/pre-commit` (`exec cvault check --staged`). Refuses to overwrite an existing custom hook without the `# managed-by: cvault` marker, and a `core.hooksPath` that makes git run other hooks without this check (both exit `2`).
- Copies missing files from `--obsidian <dir>` when given.
- Writes `$CVAULT_HOME/config.json`.

### `cvault note add`

```sh
cvault note add <relpath> --from <file|-> [--json]
```

Adds a new `.md` note inside a writable preset folder (refuses `sources/`).

- Validates UTF-8, rejects symlink traversal (`O_NOFOLLOW`), and checks flat YAML front matter against the active preset.
- Screens the path and content against `rules.md`, built-in secret patterns, and (in `team` mode) contacts.
- Exits `3` if `<relpath>` already exists.
- Stamps a short `^<id>` anchor onto newly filed bullet lines carrying `(source: ...)`, writes atomically, and commits through normal git hooks.

### `cvault note append`

```sh
cvault note append --from <plan.json|-> [--json]
```

Appends sourced lines under target headings, deduplicating exact normalized lines, stamping missing `^<id>` anchors, screening content, writing atomically under lock, and committing.

Plan JSON shape:

```json
{
  "edits": [
    {
      "path": "topics/example.md",
      "heading": "## Log",
      "lines": ["- 2026-12-17: Added rate-limit summary (source: [[sources/2026-12-17-rfc.md]])."]
    }
  ]
}
```

### `cvault note rewrite`

```sh
cvault note rewrite --from <plan.json|-> [--yes] [--json]
```

Available in `team` mode on a non-default branch only (checked against `refs/remotes/origin/HEAD`, falling back to `main`/`master`; exits `1` on the default branch or in `personal` mode).

Without `--yes`, prints a preview summary and diff and exits `0` without writing. With `--yes`, re-verifies under lock, screens, writes atomically, and commits.

Supported edit entries inside `"edits"`:

- **Replace a section:** `{ "path": "topics/example.md", "heading": "## TL;DR", "lines": ["..."] }`
- **Update a front matter property:** `{ "path": "topics/example.md", "property": "updated", "value": "2026-12-17" }`
- **Remove a section verified as preserved elsewhere:** `{ "path": "log.md", "heading": "## 2026-09", "remove": true, "keptIn": "views/log-archive-2026-12-17.md" }` (`keptIn` is verified as an ordered subsequence of non-blank lines under the same heading and cannot be edited in the same plan).

### `cvault source add`

```sh
cvault source add <file|-> --to <sources/...> [--json]
```

Add-only import into `sources/`.

- Requires a `.md` extension and opens `<file>` with `O_NOFOLLOW` (no symlinks).
- Enforces a 262,144-byte (256 KB) size cap (exit `1` if exceeded).
- Decodes strictly as UTF-8 and rejects NUL bytes (exit `1` if binary or invalid UTF-8).
- Screens path and content for `Skip:` rules, secrets, and (in `team` mode) contacts.
- Exits `3` if the destination already exists. Writes atomically and commits.

### `cvault check`

```sh
cvault check [<path>] [--ci] [--base <sha>] [--staged] [--mode personal|team] [--json]
```

Three modes:

- **Default:** checks the configured vault (or `<path>`): front matter validation, broken wikilinks, `note-orphan` (excluding inbound links from `index.md` and `log.md`), `note-stale` (over 90 days using front matter `updated`, `reviewed`, or `date`), `noPersonalData` in `team` mode (all tracked and unignored files), `Skip:` rules on notes only, built-in secret patterns on all tracked and unignored files, and `sources/` rules.
- **`--staged`:** reads staged git blobs (`git show :0:<path>`) so there is no TOCTOU gap between screening and commit. Runs secret screening, `Skip:` (notes only), `noPersonalData` (`team`), and `sources/` checks.
- **`--ci`:** runs without `$CVAULT_HOME`. Auto-detects `mode` unless `--mode` is passed. Reads `rules.md` from `--base <sha>` or `origin/<default>` when present, fails closed (exit `2`) if `rules.md` is missing in `team` mode, masks sensitive text in output, and formats GitHub workflow annotations with escaped workflow commands.

#### Optional `gitleaks`

During `cvault check --staged`, if `gitleaks` is on `PATH` and `CVAULT_NO_GITLEAKS` is unset, `cvault` also runs:

```sh
gitleaks protect --staged --no-banner --redact
```

If `gitleaks` is absent, it is skipped silently and the built-in secret patterns still run. Set `CVAULT_NO_GITLEAKS=1` to skip `gitleaks` explicitly.

### `cvault commit`

```sh
cvault commit [-m, --message <msg>] [--push] [--json]
```

Stages changed tracked and unignored `.md` files (excluding `inbox/`, `archive/`, and dot-folders) and runs `git commit` synchronously under lock (triggering `.git/hooks/pre-commit`). Default commit message is `cvault: commit notes`. A staged rename into an excluded path stays staged as a whole: neither side is committed.

In `team` mode, `--push` pushes after the lock is released; a failed push exits `2`.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success (including `check` with zero error findings, and `note rewrite` preview without `--yes`). |
| `1` | Rule refusal, check finding, or policy refusal (`Skip:` match, secret, personal data, binary/oversized source, `note rewrite` in `personal` mode or on the default branch). |
| `2` | Usage, config, I/O, symlink, lock, missing `rules.md` in `team` mode, git, or push error. |
| `3` | Destination file already exists (`note add`, `source add`). |

## Typed presets

Presets are compiled directly in `cli/src/presets.ts`.

| Property | `personal` | `team` |
| --- | --- | --- |
| Writable note folders | `topics`, `hubs`, `decisions`, `research`, `daily` | `topics`, `hubs`, `decisions`, `research`, `views` |
| Refused folders (use `source add`) | none | `sources` |
| Root views | `Home.md`, `Brain.base` | `Home.md`, `index.md`, `log.md` |
| `noPersonalData` | `false` | `true` |
| Missing `rules.md` | Allowed (warning in `check`) | Fail closed (exit `2`) |
| Allowed front matter fields | `title`, `status`, `created`, `updated`, `reviewed`, `confidence`, `tags`, `aliases`, `source`, `repos`, `refs` | `title`, `category`, `status`, `created`, `updated`, `confidence`, `tags`, `aliases` |
| Allowed `status` values | `active`, `paused`, `done`, `accepted`, `superseded`, `contested` | `active`, `draft`, `contested`, `archived` |
| Allowed `confidence` values | `high`, `medium`, `low` | `high`, `medium`, `low` |

Dates (`created`, `updated`, `reviewed`, `date`) must use `YYYY-MM-DD`. List fields (`tags`, `aliases`, `repos`, `refs`) must be arrays of strings.

---
title: Second brain
sidebar_label: Second brain
description: "Personal prose-note vault layout, five brain-* skills, four default Hermes cron jobs, and the SessionStart capture hook."
---

# Second brain

`cedarloom-second-brain` manages a personal prose-note vault using the `personal` preset. Raw captures stay in `inbox/` and `archive/` outside git until the daily run files them into tracked notes via `cvault`.

## Vault layout

| Path | Tracked in git | Purpose |
| --- | --- | --- |
| `topics/` | Yes | Ongoing topic notes. |
| `hubs/` | Yes | Index and grouping notes. |
| `decisions/` | Yes | Standalone decision records. |
| `research/` | Yes | Deeper notes and saved `brain-ask` answers. |
| `daily/` | Yes | Daily run summaries (`daily/<YYYY-MM-DD>.md`). |
| `Home.md`, `Brain.base`, `rules.md` | Yes | Obsidian entry views and screening rules. |
| `inbox/` | No | Raw captures and temporary draft/plan files. |
| `archive/` | No | Processed inbox files moved after filing. |

`cvault init` also adds `/skipped.log` and `/.obsidian/workspace*.json` to `.gitignore`.

## Note model

- Notes are plain prose Markdown with flat YAML front matter (`title`, `status`, `created`, `updated`, `reviewed`, `confidence`, `tags`, `aliases`, `source`, `repos`, `refs`).
- Record provenance in a `## Sources` section and set front matter `confidence` to `high`, `medium`, or `low`.
- List plain names only under `## Contacts` (no email addresses or phone numbers).
- Keep decision records as standalone notes under `decisions/`.
- Appended bullet lines carrying `(source: ...)` receive a short `^<id>` block anchor from `cvault`.

## Skills

| Skill | Purpose |
| --- | --- |
| `brain-setup` | Collects 4 settings in one upfront prompt (default `~/second-brain`, optional remote, `08:30-17:30`, `Mon-Fri`), initializes the vault, configures Hermes, registers all 4 cron jobs, and runs `scripts/check.mjs`. |
| `brain-ingest` | Captures pasted text or excerpts into `inbox/<YYYY-MM-DD>-<slug>.md` after checking `rules.md` and obvious secrets. Never overwrites an existing file or edits tracked notes directly. |
| `brain-daily` | Loads only `templates/filing.md`. Compiles `inbox/` into tracked notes via `cvault note add` and `cvault note append`, archives processed files under `archive/<YYYY-MM-DD>/`, writes `daily/<YYYY-MM-DD>.md`, and runs `cvault check --json`. |
| `brain-weekly` | Read-only weekly sweep combining `cvault check --json` with stale notes, orphans, broken links, near-duplicate titles, and potential contradictions. |
| `brain-ask` | Answers questions from the vault with file and anchor citations using `Home.md` and `rg` (or `git grep`). Also produces the morning brief and optionally saves answers to `research/`. |

## Default Hermes cron jobs

`brain-setup` creates four jobs on profile `second-brain`, all delivering locally (`--deliver local`):

| Job | Default schedule | Mode | What it runs |
| --- | --- | --- | --- |
| `brain-check` | `0 18 * * *` | Zero-LLM (`--script vault-check.sh --no-agent`) | Runs `cvault check` without invoking a model. Silent on exit `0`. |
| `brain-daily` | `30 17 * * 1-5` | Agent | Runs `brain-daily` to file `inbox/` notes. |
| `brain-morning` | `30 8 * * 1-5` | Agent | Runs `brain-ask` to produce a morning brief. |
| `brain-weekly` | `0 18 * * 5` | Agent | Runs `brain-weekly` for a read-only sweep. |

Schedules adjust to the workday start, end, and workdays entered during `brain-setup`.

## `SessionStart` capture hook

`packs/second-brain/hooks/hook.mjs` runs only on `SessionStart` (no end-of-session or per-turn hooks). It spawns zero subprocesses and writes no files.

1. Reads `$CVAULT_HOME/config.json` (default `~/.config/cvault/config.json`).
2. If the config is missing or not in `personal` mode, returns a short hint asking you to run `/brain-setup`.
3. Otherwise injects the vault path, `inbox/` path, `rules.md` path, and `templates/session.md` so the session captures new items into `inbox/<YYYY-MM-DD>-<slug>.md` without editing tracked notes.

Host hook files are generated for all four hosts: `hooks/hooks.json` (Claude Code), `hooks/codex.json` (Codex), `hooks.json` at pack root (Antigravity), and `hooks/copilot.json` (Copilot CLI).

## Verify setup

Run the strict setup checker from the installed pack root:

```sh
node <pluginRoot>/skills/brain-setup/scripts/check.mjs
```

It exits `1` if `cvault`, `config.json`, git identity, `.git/hooks/pre-commit`, `hermes`, `cedarloom-guard`, `vault-check.sh`, required cron jobs, the gateway, or `hook.mjs` output fails validation.

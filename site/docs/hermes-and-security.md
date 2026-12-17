---
title: Hermes and security
sidebar_label: Hermes and security
description: "Single shared multiplexed Hermes gateway rule, cedarloom-guard Python plugin, zero-LLM cron, and pre-commit checks."
---

# Hermes and security

Both `cedarloom-second-brain` and `cedarloom-wiki` use Hermes Agent for local scheduled runs only (`--deliver local`), with no messaging gateways and no Docker isolation.

## Single shared multiplexed gateway

One host-wide multiplexed gateway serves the default profile and every named profile under `~/.hermes/profiles/<name>`.

- **Never** pass `-p` to `hermes gateway install`, `start`, `restart`, or `run`. Hermes refuses those commands with exit code `78`.
- Always install and start the gateway from the default profile:

```sh
hermes gateway install && hermes gateway start
```

- Check a named profile with:

```sh
hermes -p <name> gateway status
hermes -p <name> cron status
```

## Profile setup (`configure.mjs`)

Each pack bundles a synced copy of `hermes/configure.mjs` (Node.js 22+, zero npm dependencies):

```sh
node <pluginRoot>/hermes/configure.mjs \
  --profile <name> \
  --vault <path-to-vault> \
  --cvault-home <path-to-cvault-home> \
  --skills-dir <path-to-pack-skills> \
  --pack second-brain
```

Use `--pack wiki` for a team wiki. Optional flags: `--hermes-root <path>`, `--json`. The script is idempotent and performs five steps:

1. Creates `~/.hermes/profiles/<name>` (`0700`), `plugins/cedarloom-guard/`, and `scripts/`.
2. Writes or updates `.env` (`0600`) with `CVAULT_HOME=<abs-path>` while preserving existing entries.
3. Copies `guard/plugin.yaml` and `guard/__init__.py` into `plugins/cedarloom-guard/` as real files (no symlinks).
4. Merges required keys into `config.yaml` without removing unrelated user keys:
   - `skills.external_dirs`: adds the pack's `skills/` directory.
   - `skills.write_approval`: `true`.
   - `plugins.enabled`: adds `cedarloom-guard`.
   - `plugins.hook_callback_timeout`: `5`.
   - `terminal.env_passthrough`: adds `CVAULT_HOME`.
5. Writes an executable `scripts/vault-check.sh` (`0755`) that runs `cvault check`, stays silent on exit `0`, and prints output on failure.

## Zero-LLM cron check

Run deterministic vault checks without invoking a model or spending tokens using `--script vault-check.sh --no-agent`:

```sh
hermes -p <name> cron create \
  --name vault-check \
  --schedule "0 18 * * *" \
  --script vault-check.sh \
  --no-agent \
  --deliver local
```

Empty stdout stays silent. Non-zero output from `cvault check` is delivered verbatim to the local log.

## `cedarloom-guard` Python plugin

`cedarloom-guard` lives at `~/.hermes/profiles/<name>/plugins/cedarloom-guard/` and uses only the Python 3 standard library. It registers two hooks:

### `pre_tool_call`

Wrapped in `try/except BaseException` so any unexpected error returns a `block` directive with a non-empty message (Hermes ignores a `block` without a message).

- **Default-deny tool allowlist:** allows only `read_file`, `search_files`, `terminal` (filtered), and `write_file`/`patch`. Tools such as `skill_manage`, `execute_code`, `delegate_task`, `web_search`, `web_extract`, `send_message`, `browser_*`, and `connectors__*` are blocked.
- **Write scope:** `write_file` and `patch` are restricted to gitignored `<vault>/inbox/` and `<vault>/archive/` after resolving symlinks and `..`.
- **Protected paths:** blocks writes to `<HERMES_HOME>/plugins/`, `config.yaml`, `scripts/`, `.env`, any `skills/` directory, and `<vault>/.git/hooks/`. Blocks reads of `<HERMES_HOME>/.env`.
- **Terminal filter:** allows `cvault`, read/branch/sync `git` subcommands (blocking `-c`, `--no-verify`, `commit`, `config`, `remote`, and destructive commands), `gh pr` in `team` mode only, read utilities (`rg`, `grep`, `find`, `ls`, `cat`, `cmp`, `shasum`, `sha256sum`), `mv` within `inbox/` and `archive/`, and single-file `rm` inside `inbox/`. Blocks shell chaining (`;`, `|`), redirections (`>`, `<`), command substitution, backticks, backgrounding (`&`), newlines, and disallowed executables (`curl`, `wget`, `nc`, `ssh`, `python`, `node`, `bash`, `sh`, and similar).
- **Missing config:** fails closed when `CVAULT_HOME/config.json` is missing or invalid.

### `pre_llm_call`

Also wrapped in `try/except BaseException` returning a non-empty `block` message, because Hermes does not automatically fail closed on unhandled `pre_llm_call` exceptions.

- Allows only `""`, `cli`, `cron`, and `local` platforms.
- Screens prompts against built-in secret patterns and blocks before inference without quoting the matched value.
- Optionally enforces `CVAULT_ALLOWED_MODELS` (comma-separated) when set in the profile's `.env`.

:::warning Plugin import limit
If a Python plugin fails to import, Hermes skips it without registering hooks. Always run the pack's `scripts/check.mjs` after setup or edits to verify that the profile, `cedarloom-guard`, `vault-check.sh`, gateway, and cron jobs are active.
:::

## Pre-commit hook and defense in depth

`cvault init` installs an executable `.git/hooks/pre-commit`:

```sh
#!/bin/sh
# managed-by: cvault
exec cvault check --staged
```

Because `cvault check --staged` reads staged git blobs (`git show :0:<path>`), it screens the exact bytes being committed and catches direct `git commit` calls as well as `cvault` writes. In `team` mode, `.github/workflows/wiki-checks.yml` adds a pull request gate using `rules.md` from the base commit.

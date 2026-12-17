# Hermes Agent Setup and Guard Guide

Both `cedarloom-second-brain` and `cedarloom-wiki` use Hermes Agent for local scheduled runs only. No messaging gateways are enabled, and no Docker isolation setup is required. All cron jobs deliver output locally (`--deliver local`).

## Shared Multiplexed Gateway Rule

One host-wide multiplexed gateway serves the default profile and every named profile under `~/.hermes/profiles/<name>`.

- **Never** pass `-p` to `hermes gateway install`, `start`, `restart`, or `run`. Hermes refuses those commands with exit code 78.
- Always install and start the gateway from the default profile:

```sh
hermes gateway install && hermes gateway start
```

- Verify a named profile with:

```sh
hermes -p <name> gateway status
hermes -p <name> cron status
```

## What `configure.mjs` Sets Up

Run the bundled, zero-dependency script from the installed pack's `hermes/` folder:

```sh
node configure.mjs \
  --profile <name> \
  --vault <path-to-vault> \
  --cvault-home <path-to-cvault-home> \
  --skills-dir <path-to-pack-skills> \
  --pack second-brain
```

Pass `--pack wiki` for the team wiki pack, or `--json` for machine-readable output. The script is idempotent and applies five steps:

1. Creates `~/.hermes/profiles/<name>` (`0700`), `plugins/cedarloom-guard/`, and `scripts/`.
2. Writes or updates `.env` (`0600`) with `CVAULT_HOME=<abs-path>` while keeping existing entries.
3. Copies `guard/plugin.yaml` and `guard/__init__.py` into `plugins/cedarloom-guard/` as real files (no symlinks).
4. Merges required keys into `config.yaml` without removing unrelated user keys:
   - `skills.external_dirs`: adds `<abs-skills-dir>`
   - `skills.write_approval`: `true`
   - `plugins.enabled`: adds `cedarloom-guard`
   - `plugins.hook_callback_timeout`: `5`
   - `terminal.env_passthrough`: adds `CVAULT_HOME`
5. Writes an executable `scripts/vault-check.sh` (`0755`) that runs `cvault check`, stays silent on exit 0, and prints output on failure.

## Model Setup

Before running scheduled agent jobs, select and authenticate a model for the profile:

```sh
hermes -p <name> model
```

You can optionally restrict the profile to specific models by setting a comma-separated `CVAULT_ALLOWED_MODELS` value in the profile's `.env`.

## Zero-LLM Vault Check Cron

Deterministic vault checks run without invoking an LLM or spending tokens. Schedule `vault-check.sh` with `--no-agent`:

```sh
hermes -p <name> cron create \
  --name vault-check \
  --schedule "0 18 * * *" \
  --script vault-check.sh \
  --no-agent \
  --deliver local
```

Empty stdout stays silent. Any non-zero output from `cvault check` is delivered verbatim to the local log.

## What `cedarloom-guard` Enforces

The Python plugin in `plugins/cedarloom-guard/` uses only the Python 3 standard library and registers two hooks:

- **`pre_tool_call`** (default-deny):
  - Allows only `read_file`, `search_files`, `terminal` (filtered), and `write_file`/`patch`.
  - Restricts `write_file` and `patch` to gitignored `<vault>/inbox/` and `<vault>/archive/` after resolving symlinks and `..`.
  - Blocks writes to `<HERMES_HOME>/plugins/`, `config.yaml`, `scripts/`, `.env`, any path under `skills/`, and `<vault>/.git/hooks/`. Blocks reads of `<HERMES_HOME>/.env`.
  - Filters `terminal` to `cvault`, read/branch/sync `git` subcommands (blocking `-c`, `--no-verify`, `commit`, `config`, `remote`, and destructive subcommands), `gh pr` in `team` mode only, safe read utilities (`rg`, `grep`, `find`, `ls`, `cat`, `cmp`, `shasum`, `sha256sum`), `mv` within `inbox/` and `archive/`, and single-file `rm` inside `inbox/`.
  - Blocks shell chaining (`;`, `|`), redirections (`>`, `<`), command substitution, backticks, backgrounding (`&`), newlines, and disallowed executables (`curl`, `wget`, `nc`, `ssh`, `python`, `node`, `bash`, `sh`, and similar).
  - Fails closed when `CVAULT_HOME/config.json` is missing or invalid.
- **`pre_llm_call`**:
  - Allows only `""`, `cli`, `cron`, and `local` platforms (blocks messaging platforms).
  - Blocks prompts containing likely secrets without quoting the matched value.
  - Enforces `CVAULT_ALLOWED_MODELS` when configured.

### Honest Limits

- If a plugin fails to import, Hermes skips it without registering hooks.
- Hermes fails closed on `pre_tool_call` exceptions and timeouts, but does not fail closed on `pre_llm_call` exceptions; `cedarloom-guard` wraps both hooks in `try/except BaseException` to compensate.
- Vault integrity still relies on `cvault`, `.git/hooks/pre-commit`, and PR CI checks in `team` mode.
- Always run the pack's `scripts/check.mjs` after setup or edits to confirm the profile, plugin, script, gateway, and cron jobs are active.

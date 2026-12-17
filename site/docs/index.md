---
slug: /
title: CedarLoom Vault
sidebar_label: Overview
description: "Unified monorepo for @cedarloom/vault (cvault), cedarloom-second-brain, and cedarloom-wiki on Hermes Agent, Obsidian, and git."
---

# CedarLoom Vault

`CedarLoom/vault` is a single monorepo for Markdown knowledge vaults backed by **Hermes Agent**, **Obsidian**, and **git** on Linux and macOS (Windows is untested).

Version `2.0.0` is the greenfield reset that ships the CLI and both plugin packs together in lockstep.

## What is in the repository

| Component | Path | Role |
| --- | --- | --- |
| `@cedarloom/vault` (`cvault`) | `cli/` | Slim write gateway CLI with 7 commands, typed presets, screening, and git hooks. |
| `cedarloom-second-brain` | `packs/second-brain/` | Personal prose-note vault pack with a `SessionStart` capture hook, 5 skills, and 4 scheduled jobs. |
| `cedarloom-wiki` | `packs/wiki/` | Team-only wiki pack with review branches, PR CI checks, 4 skills, and 3 scheduled jobs. |
| Hermes guard and guide | `hermes/` | Canonical Python guard plugin (`cedarloom-guard`), `configure.mjs`, and shared guide synced into both packs. |

## Fixed stack

- **Hermes Agent** runs scheduled local jobs (`--deliver local`) behind a single multiplexed host gateway.
- **Obsidian** provides reading, search, bookmarks, and table views over plain Markdown files.
- **git** stores history, runs `.git/hooks/pre-commit`, and handles sync and pull request review.

## Feature status

| Feature | Status | Notes |
| --- | --- | --- |
| `cvault` CLI (7 commands, `personal` and `team` presets) | Stable | Tested against scratch vaults on Node.js 22 and 26. |
| `.git/hooks/pre-commit` (`cvault check --staged`) | Stable | Installed by `cvault init`; optional `gitleaks` when on `PATH`. |
| `wiki-checks.yml` PR CI (`cvault check --ci`) | Stable | Reads `rules.md` from the base commit and fails closed when missing. |
| `cedarloom-second-brain` and `cedarloom-wiki` packs | Stable | Manifests, hooks, and scratch-vault flows verified in CI. |
| `cedarloom-guard` Python plugin (unit logic) | Stable | Verified with Python `unittest` (allowlist, protected paths, fail-closed hooks). |
| Hermes Agent live execution | Experimental | Contract verified against upstream source; live `hermes` CLI execution is not tested in CI. |
| Copilot CLI live plugin install | Experimental | Catalog and manifest follow the host contract; live `copilot` CLI install is not tested locally. |
| Windows support | Experimental | Linux and macOS are targeted; Windows is untested. |

## Next steps

- [Get started](get-started.md): install prerequisites, add the plugin packs, and run setup.
- [Second brain](second-brain.md): personal vault layout, skills, capture hook, and schedules.
- [Team wiki](wiki.md): `team` mode workflow, `sources/` rules, CI, and lint.
- [CLI reference](cli.md): all 7 `cvault` commands, flags, exit codes, and presets.
- [Hermes and security](hermes-and-security.md): multiplexed gateway rule, `cedarloom-guard`, and pre-commit checks.
- [Obsidian](obsidian.md): `Home.md`, `Brain.base`, bookmarks, `app.json`, and search.
